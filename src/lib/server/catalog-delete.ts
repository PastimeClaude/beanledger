import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

/** What deleting a product or roast group takes with it. */
export type DeleteImpact = {
  /** Order lines removed, and the roast days they sat on. */
  orders: number;
  roast_days: number;
  /** For a group: the products deleted along with it. */
  products: number;
  /** Bundles whose current lineups use one of the products. These block the delete. */
  bundles: string[];
  /** Identifies exactly which products and orders the numbers above cover.
   *  A delete must send it back, so nothing that arrived after the dialog
   *  opened is removed without being shown. */
  fingerprint: string;
};

type Client = Pick<PoolClient, 'query'>;
export type DeleteTarget = { product: string } | { group: string };

/** Products a delete would remove: the product itself, or every product of a group. */
async function productIds(client: Client, tenantId: string, target: DeleteTarget, lock: boolean): Promise<string[]> {
  const forUpdate = lock ? ' ORDER BY id FOR UPDATE' : ' ORDER BY id';
  const rows = 'product' in target
    ? await client.query<{ id: string }>(`SELECT id FROM products WHERE tenant_id = $1 AND id = $2${forUpdate}`, [tenantId, target.product])
    : await client.query<{ id: string }>(`SELECT id FROM products WHERE tenant_id = $1 AND group_id = $2${forUpdate}`, [tenantId, target.group]);
  return rows.rows.map((r) => r.id);
}

/**
 * Lock what a delete would touch, so nothing new can join it before the
 * cascade. Locking the group row holds back new products in it. Locking its
 * product rows holds back new orders, since an order insert needs a share
 * lock on its product. Returns false if the target no longer exists.
 */
export async function lockForDelete(client: Client, tenantId: string, target: DeleteTarget): Promise<boolean> {
  if ('group' in target) {
    const group = await client.query('SELECT 1 FROM roast_groups WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [target.group, tenantId]);
    if (!group.rows.length) return false;
    await productIds(client, tenantId, target, true);
    return true;
  }
  return (await productIds(client, tenantId, target, true)).length > 0;
}

export async function deleteImpact(client: Client, tenantId: string, target: DeleteTarget): Promise<DeleteImpact> {
  const ids = await productIds(client, tenantId, target, false);
  const orders = ids.length
    ? (await client.query<{ id: string; production_date: string }>(
        `SELECT id, production_date::text AS production_date FROM orders
         WHERE tenant_id = $1 AND product_id = ANY($2::text[]) ORDER BY id`,
        [tenantId, ids]
      )).rows
    : [];
  // Only the lineup in force matters: the newest revision of each bundle and
  // cycle, the same one revisionFor() reads. An older revision that a newer
  // one replaced never blocks. Past imports keep their own snapshot of names
  // and amounts, so they don't need the product to stay.
  const bundles = ids.length
    ? (await client.query<{ name: string }>(
        `WITH current AS (
           SELECT DISTINCT ON (r.bundle_id, r.cycle_start) r.bundle_id, r.components
           FROM bundle_revisions r WHERE r.tenant_id = $1
           ORDER BY r.bundle_id, r.cycle_start, r.created_at DESC, r.id DESC
         )
         SELECT DISTINCT b.name FROM current c
         JOIN bundles b ON b.id = c.bundle_id AND b.tenant_id = $1
         CROSS JOIN LATERAL jsonb_array_elements(c.components) AS slot
         WHERE slot->>'product_id' = ANY($2::text[])
         ORDER BY b.name`,
        [tenantId, ids]
      )).rows.map((r) => r.name)
    : [];
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ products: ids, orders: orders.map((o) => o.id) }))
    .digest('hex')
    .slice(0, 32);
  return {
    orders: orders.length,
    roast_days: new Set(orders.map((o) => o.production_date)).size,
    products: 'group' in target ? ids.length : 0,
    bundles,
    fingerprint
  };
}

/** Plain-words reason a delete is blocked, or null when it can go ahead. */
export function blockedReason(impact: DeleteImpact): string | null {
  if (!impact.bundles.length) return null;
  const names = impact.bundles.map((n) => `“${n}”`).join(', ');
  return `Used in the bundle ${impact.bundles.length === 1 ? 'lineup' : 'lineups'} for ${names}. Take it out of ${impact.bundles.length === 1 ? 'that lineup' : 'those lineups'} first.`;
}

export const STALE_DELETE = 'Something changed since this opened. Check what goes with it and confirm again.';
