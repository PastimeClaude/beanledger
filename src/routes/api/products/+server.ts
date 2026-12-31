import type { PoolClient } from 'pg';
import { matchingProductNames } from '$lib/server/catalog-duplicates';
import { json } from '@sveltejs/kit';
import { blockedReason, deleteImpact, lockForDelete, STALE_DELETE } from '$lib/server/catalog-delete';
import type { RequestHandler } from './$types';
import { packagingChoice } from '$lib/server/product-packaging';
import { query, withTransaction } from '$lib/db';
import { newId, today } from '$lib/server/ids';
import {
  handle, readBody, requireString, requireNumber, optionalId, requireId, optionalBoolean,
  optionalDate, paramId
} from '$lib/server/validate';
import type { Product } from '$lib/types';

async function productWrite(action: string, operation: () => Promise<Response>) {
  return handle(action, async () => {
    try { return await operation(); }
    catch (error) {
      const dbError = error as {code?:string;constraint?:string};
      if (dbError.code === '23505' && dbError.constraint === 'products_name_tenant_idx') {
        return json({error:'A product with this name already exists. Find it in Catalog, including Archived, and use or restore it.'}, {status:409});
      }
      throw error;
    }
  });
}

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const result = await query<Product>(
    `SELECT p.*, pt.label AS packaging_label, pt.active AS packaging_active FROM products p LEFT JOIN packaging_types pt ON pt.id = p.packaging_type_id AND pt.tenant_id = p.tenant_id WHERE p.tenant_id = $1 ORDER BY p.created_at DESC`,
    [locals.tenant.id]
  );
  return json(result.rows);
};

async function withProductGroup(
  groupId: string, tenantId: string, active: boolean, write: (client: PoolClient) => Promise<Response>
) {
  return withTransaction(async (client) => {
    // Hold the group until the write commits so a concurrent archive sees the product.
    const group = await client.query(
      'SELECT active FROM roast_groups WHERE id = $1 AND tenant_id = $2 FOR SHARE',
      [groupId, tenantId]
    );
    if (!group.rows.length) {
      return json({ error: 'group_id does not name one of your roast groups' }, { status: 400 });
    }
    if (active && !group.rows[0].active) {
      return json({ error: 'Restore the roast group before activating a product in it.' }, { status: 409 });
    }
    return write(client);
  });
}

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return productWrite('Create product', async () => {
    const body = await readBody(request);
    // A client-chosen id makes a retry safe: if the first POST committed and
    // its answer was lost, the retry gets that product back instead of a
    // duplicate-name refusal.
    // It only counts as the same save when the fields match: a retry with
    // edits must not quietly carry on with the first version.
    const clientId = optionalId(body);
    if (clientId) {
      const saved = await query<Product>('SELECT * FROM products WHERE id = $1 AND tenant_id = $2', [clientId, tenantId]);
      if (saved.rows[0]) {
        const row = saved.rows[0];
        const choice = await packagingChoice(body, tenantId);
        const same = row.name === requireString(body, 'name')
          && Math.abs(Number(row.lbs) - requireNumber(body, 'lbs', { min: 0, max: 1000 })) < 1e-9
          && row.group_id === requireId(body, 'group_id')
          && (choice === null || (row.packaging_mode === choice.mode && (row.packaging_type_id ?? null) === choice.id))
          && row.include_in_pick_list === optionalBoolean(body, 'include_in_pick_list', true);
        if (!same) return json({ error: 'This product was already saved with different details.', code: 'saved_differs', saved: row }, { status: 409 });
        return json({ ...row, already_created: true }, { status: 200 });
      }
    }
    const name = requireString(body, 'name');
    const matches = await matchingProductNames(tenantId, name);
    if (matches.length) return json({error:'A product with this name already exists. Use it, restore it if archived, or choose a distinct name.', matches}, {status:409});
    const choice = await packagingChoice(body, tenantId);
    const groupId = requireId(body, 'group_id');
    const active = optionalBoolean(body, 'active', true);
    return withProductGroup(groupId, tenantId, active, async (client) => {
      const result = await client.query(
        `INSERT INTO products (id, name, lbs, group_id, active, created_at, tenant_id, packaging_mode, packaging_type_id, include_in_pick_list)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          clientId ?? newId('prod'),
          name,
          requireNumber(body, 'lbs', { min: 0, max: 1000 }),
          groupId,
          active,
          optionalDate(body, 'created_at') ?? today(),
          tenantId,
          choice?.mode ?? 'legacy', choice?.id ?? null, optionalBoolean(body,'include_in_pick_list',true)
        ]
      );
      return json(result.rows[0], { status: 201 });
    });
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return productWrite('Update product', async () => {
    const body = await readBody(request);
    const choice = await packagingChoice(body, tenantId);
    const groupId = requireId(body, 'group_id');
    const id = requireId(body);
    const name = requireString(body, 'name');
    const current = await query<{name:string}>('SELECT name FROM products WHERE id=$1 AND tenant_id=$2', [id, tenantId]);
    if (current.rows.length && name !== current.rows[0].name) {
      const matches = await matchingProductNames(tenantId, name, id);
      if (matches.length) return json({error:'A product with this name already exists. Choose a distinct name.', matches}, {status:409});
    }
    const active = optionalBoolean(body, 'active', true);
    return withProductGroup(groupId, tenantId, active, async (client) => {
      if (!current.rows.length) return json({error:'Product not found'}, {status:404});
      const result = await client.query(
        `UPDATE products
         SET include_in_pick_list = COALESCE($9,include_in_pick_list), name = $2, lbs = $3, group_id = $4, active = $5, archived_with_group = (archived_with_group AND group_id = $4 AND NOT $5), packaging_mode = COALESCE($7, packaging_mode),
             packaging_type_id = CASE WHEN $7::text IS NULL THEN packaging_type_id ELSE $8::uuid END, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND tenant_id = $6
         RETURNING *`,
        [
          id,
          name,
          requireNumber(body, 'lbs', { min: 0, max: 1000 }),
          groupId,
          active,
          tenantId, choice?.mode ?? null, choice?.id ?? null, body.include_in_pick_list===undefined ? null : optionalBoolean(body,'include_in_pick_list',true)
        ]
      );
      if (!result.rows[0]) return json({ error: 'Product not found' }, { status: 404 });
      return json(result.rows[0]);
    });
  });
};

export const DELETE: RequestHandler = async ({ url, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Archive product', async () => {
    const id = paramId(url.searchParams.get('id'), 'id');
    // ?permanent=true deletes it for good, with its orders, for something made
    // by accident. It's refused while a bundle lineup still uses it.
    if (url.searchParams.get('permanent') === 'true') {
      // The fingerprint from the dialog's impact check. Under the lock it must
      // still match, so nothing that arrived after the dialog opened is
      // deleted unseen.
      const expected = url.searchParams.get('expect');
      if (!expected) return json({ error: 'Check what this deletes first.' }, { status: 400 });
      const outcome = await withTransaction(async (client) => {
        const target = { product: id };
        if (!(await lockForDelete(client, tenantId, target))) return { status: 404, body: { error: 'Product not found' } };
        const impact = await deleteImpact(client, tenantId, target, { lockDays: true });
        const blocked = blockedReason(impact);
        if (blocked) return { status: 409, body: { error: blocked, code: 'blocked', impact: { ...impact, blocked } } };
        if (impact.fingerprint !== expected) return { status: 409, body: { error: STALE_DELETE, code: 'stale', impact: { ...impact, blocked: null } } };
        await client.query('DELETE FROM products WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
        return { status: 200, body: { success: true, deleted: impact } };
      });
      return json(outcome.body, { status: outcome.status });
    }
    const outcome = await withTransaction(async (client) => {
      const exists = await client.query(
        'SELECT 1 FROM products WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [id, tenantId]
      );
      if (exists.rows.length === 0) return 'not-found' as const;
      await client.query('UPDATE products SET active = false, archived_with_group = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
      return 'archived' as const;
    });
    if (outcome === 'not-found') return json({ error: 'Product not found' }, { status: 404 });
    return json({ success: true });
  });
};
