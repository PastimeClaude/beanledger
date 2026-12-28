import type { PoolClient } from 'pg';

/** What deleting a product or roast group takes with it. */
export type DeleteImpact = {
  /** Order lines removed, and the roast days they sat on. */
  orders: number;
  roast_days: number;
  /** For a group: the products deleted along with it. */
  products: number;
  /** Bundles whose lineups use one of the products. These block the delete. */
  bundles: string[];
};

type Client = Pick<PoolClient, 'query'>;

/** Products a delete would remove: the product itself, or every product of a group. */
async function productIds(client: Client, tenantId: string, target: { product?: string; group?: string }): Promise<string[]> {
  if (target.product) return [target.product];
  const rows = await client.query<{ id: string }>('SELECT id FROM products WHERE tenant_id = $1 AND group_id = $2', [tenantId, target.group]);
  return rows.rows.map((r) => r.id);
}

export async function deleteImpact(client: Client, tenantId: string, target: { product?: string; group?: string }): Promise<DeleteImpact> {
  const ids = await productIds(client, tenantId, target);
  if (!ids.length) return { orders: 0, roast_days: 0, products: 0, bundles: [] };
  const orders = await client.query<{ orders: string; days: string }>(
    `SELECT count(*)::text AS orders, count(DISTINCT production_date)::text AS days
     FROM orders WHERE tenant_id = $1 AND product_id = ANY($2::text[])`,
    [tenantId, ids]
  );
  // A lineup slot pointing at a deleted product would break the bundle, so
  // those must be changed first.
  const bundles = await client.query<{ name: string }>(
    `SELECT DISTINCT b.name FROM bundle_revisions r
     JOIN bundles b ON b.id = r.bundle_id AND b.tenant_id = r.tenant_id
     CROSS JOIN LATERAL jsonb_array_elements(r.components) AS c
     WHERE r.tenant_id = $1 AND c->>'product_id' = ANY($2::text[])
     ORDER BY b.name`,
    [tenantId, ids]
  );
  return {
    orders: Number(orders.rows[0].orders),
    roast_days: Number(orders.rows[0].days),
    products: target.group ? ids.length : 0,
    bundles: bundles.rows.map((r) => r.name)
  };
}

/** Plain-words reason a delete is blocked, or null when it can go ahead. */
export function blockedReason(impact: DeleteImpact): string | null {
  if (!impact.bundles.length) return null;
  const names = impact.bundles.map((n) => `“${n}”`).join(', ');
  return `Used in the bundle ${impact.bundles.length === 1 ? 'lineup' : 'lineups'} for ${names}. Take it out of ${impact.bundles.length === 1 ? 'that lineup' : 'those lineups'} first.`;
}
