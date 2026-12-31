import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { query, withTransaction } from '$lib/db';
import { newId } from '$lib/server/ids';
import {
  handle, readBody, requireNumber, requireDate, optionalId, requireId, paramDate, paramId, ValidationError
} from '$lib/server/validate';
import { WHOLE_BEAN } from '$lib/csv/grind';
import { assertDayOpen } from '$lib/server/day-lock';

/** A grind name, or null for Whole Bean. */
function readGrind(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ValidationError('grind must be text.');
  const grind = value.trim().replace(/\s+/g, ' ');
  if (!grind || grind.toLowerCase() === WHOLE_BEAN.toLowerCase()) return null;
  if (grind.length > 40) throw new ValidationError('grind must be 40 characters or fewer.');
  return grind;
}
import type { Order } from '$lib/types';

export const GET: RequestHandler = async ({ url, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  return handle('List orders', async () => {
    const date = url.searchParams.get('date');
    const dateFrom = url.searchParams.get('dateFrom');
    const dateTo = url.searchParams.get('dateTo');

    if (date) {
      const result = await query<Order>(
        'SELECT orders.*, orders.production_date::text AS production_date, orders.production_date::text AS production_day, (SELECT filename FROM imports i WHERE i.id=orders.import_batch_id AND i.tenant_id=orders.tenant_id) AS import_filename, (SELECT snapshot FROM bundle_import_lines b WHERE b.id=orders.bundle_line_id AND b.tenant_id=orders.tenant_id) AS bundle_snapshot, (SELECT NOT bu.active FROM bundle_import_lines b JOIN bundles bu ON bu.id=b.bundle_id AND bu.tenant_id=b.tenant_id WHERE b.id=orders.bundle_line_id AND b.tenant_id=orders.tenant_id) AS bundle_archived FROM orders WHERE production_date = $1 AND tenant_id = $2 ORDER BY created_at DESC',
        [paramDate(date, 'date'), locals.tenant!.id]
      );
      return json(result.rows);
    }
    const conditions = ['tenant_id = $1'];
    const params: unknown[] = [locals.tenant!.id];
    if (dateFrom) {
      params.push(paramDate(dateFrom, 'dateFrom'));
      conditions.push(`production_date >= $${params.length}`);
    }
    if (dateTo) {
      params.push(paramDate(dateTo, 'dateTo'));
      conditions.push(`production_date <= $${params.length}`);
    }
    const result = await query<Order>(
      `SELECT orders.*, orders.production_date::text AS production_date, orders.production_date::text AS production_day, (SELECT filename FROM imports i WHERE i.id=orders.import_batch_id AND i.tenant_id=orders.tenant_id) AS import_filename, (SELECT snapshot FROM bundle_import_lines b WHERE b.id=orders.bundle_line_id AND b.tenant_id=orders.tenant_id) AS bundle_snapshot, (SELECT NOT bu.active FROM bundle_import_lines b JOIN bundles bu ON bu.id=b.bundle_id AND bu.tenant_id=b.tenant_id WHERE b.id=orders.bundle_line_id AND b.tenant_id=orders.tenant_id) AS bundle_archived FROM orders WHERE ${conditions.join(' AND ')} ORDER BY orders.production_date DESC, created_at DESC`,
      params
    );
    return json(result.rows);
  });
};

async function productExists(productId: string, tenantId: string, activeOnly = false): Promise<boolean> {
  const result = await query(`SELECT 1 FROM products p JOIN roast_groups g ON g.id = p.group_id AND g.tenant_id = p.tenant_id WHERE p.id = $1 AND p.tenant_id = $2 AND (NOT $3 OR (p.active AND g.active))`, [productId, tenantId, activeOnly]);
  return result.rows.length > 0;
}

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Create order', async () => {
    const body = await readBody(request);
    const productId = requireId(body, 'product_id');
    if (!(await productExists(productId, tenantId, true))) {
      return json({ error: 'product_id does not name one of your products' }, { status: 400 });
    }
    const qty = requireNumber(body, 'qty', { min: 1, max: 100000, integer: true });
    const productionDate = requireDate(body, 'production_date');
    const grind = readGrind(body.grind);
    const id = optionalId(body) ?? newId('ord');

    // merge: a manual add joins the day's manual line for the same product and
    // grind. Imported and bundle lines are never touched, so each import keeps
    // its own line and deleting an import never takes manual bags with it.
    if (body.merge === true) {
      return withTransaction(async (client) => {
        await assertDayOpen(client, tenantId, productionDate);
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`manual-order:${tenantId}:${productId}:${productionDate}:${grind ?? ''}`]);
        const found = await client.query<Order>(
          `SELECT * FROM orders WHERE tenant_id = $1 AND product_id = $2 AND production_date = $3
             AND grind IS NOT DISTINCT FROM $4 AND import_batch_id IS NULL AND bundle_line_id IS NULL
           ORDER BY created_at LIMIT 1 FOR UPDATE`,
          [tenantId, productId, productionDate, grind]
        );
        const line = found.rows[0];
        if (line) {
          if (line.qty + qty > 100000) throw new ValidationError('That would put more than 100000 bags on one line.');
          const updated = await client.query('UPDATE orders SET qty = qty + $1 WHERE id = $2 AND tenant_id = $3 RETURNING *, production_date::text AS production_date, production_date::text AS production_day', [qty, line.id, tenantId]);
          return json({ ...updated.rows[0], merged: true });
        }
        const created = await client.query(
          `INSERT INTO orders (id, product_id, qty, production_date, tenant_id, grind) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *, production_date::text AS production_date, production_date::text AS production_day`,
          [id, productId, qty, productionDate, tenantId, grind]
        );
        return json({ ...created.rows[0], merged: false }, { status: 201 });
      });
    }

    return withTransaction(async (client) => {
      await assertDayOpen(client, tenantId, productionDate);
      const result = await client.query(
        `INSERT INTO orders (id, product_id, qty, production_date, tenant_id, grind)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *, production_date::text AS production_date, production_date::text AS production_day`,
        [id, productId, qty, productionDate, tenantId, grind]
      );
      return json(result.rows[0], { status: 201 });
    });
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Update order', async () => {
    const body = await readBody(request);
    const bundled = await query('SELECT 1 FROM orders WHERE id=$1 AND tenant_id=$2 AND bundle_line_id IS NOT NULL', [requireId(body),tenantId]);
    if (bundled.rows.length) return json({error:'Bundle components cannot be edited individually. Delete the source import and import the corrected bundle.'},{status:409});
    const productId = requireId(body, 'product_id');
    if (!(await productExists(productId, tenantId))) {
      return json({ error: 'product_id does not name one of your products' }, { status: 400 });
    }
    const orderId = requireId(body);
    const qty = requireNumber(body, 'qty', { min: 1, max: 100000, integer: true });
    const productionDate = requireDate(body, 'production_date');
    return withTransaction(async (client) => {
      // Neither the day it's on nor the day it moves to may be finished.
      // Lock the line so a concurrent move or import delete sees one answer.
      const current = await client.query<{ day: string }>('SELECT production_date::text AS day FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [orderId, tenantId]);
      if (!current.rows[0]) return json({ error: 'Order not found' }, { status: 404 });
      for (const day of [...new Set([current.rows[0].day, productionDate])].sort()) await assertDayOpen(client, tenantId, day);
      const result = await client.query(
        `UPDATE orders SET product_id = $2, qty = $3, production_date = $4
         WHERE id = $1 AND tenant_id = $5 RETURNING *, production_date::text AS production_date, production_date::text AS production_day`,
        [orderId, productId, qty, productionDate, tenantId]
      );
      if (!result.rows[0]) return json({ error: 'Order not found' }, { status: 404 });
      return json(result.rows[0]);
    });
  });
};

export const DELETE: RequestHandler = async ({ url, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Delete order', async () => {
    const id = url.searchParams.get('id');
    const date = url.searchParams.get('date');
    if (date) {
      const day = paramDate(date, 'date');
      return withTransaction(async (client) => {
        await assertDayOpen(client, tenantId, day);
        await client.query('DELETE FROM orders WHERE production_date = $1 AND tenant_id = $2', [day, tenantId]);
        return json({ success: true });
      });
    }
    if (id) {
      const bundled = await query('SELECT 1 FROM orders WHERE id=$1 AND tenant_id=$2 AND bundle_line_id IS NOT NULL', [paramId(id,'id'),tenantId]);
      if (bundled.rows.length) return json({error:'Bundle components cannot be removed individually. Delete the source import to remove the bundle.'},{status:409});
      const orderId = paramId(id, 'id');
      return withTransaction(async (client) => {
        const found = await client.query<{ day: string }>('SELECT production_date::text AS day FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [orderId, tenantId]);
        if (!found.rows[0]) return json({ error: 'Order not found' }, { status: 404 });
        await assertDayOpen(client, tenantId, found.rows[0].day);
        await client.query('DELETE FROM orders WHERE id = $1 AND tenant_id = $2', [orderId, tenantId]);
        return json({ success: true });
      });
    }
    return json({ error: 'Missing id or date' }, { status: 400 });
  });
};
