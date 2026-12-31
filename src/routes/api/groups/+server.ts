import { json } from '@sveltejs/kit';
import { blockedReason, deleteImpact, lockForDelete, STALE_DELETE } from '$lib/server/catalog-delete';
import type { RequestHandler } from './$types';
import { query, withTransaction } from '$lib/db';
import { newId, today } from '$lib/server/ids';
import {
  handle, readBody, requireString, requireNumber, requireEnum, optionalId, requireId,
  optionalBoolean, optionalDate, paramId, ValidationError
} from '$lib/server/validate';
import type { BlendMethod, RoastGroup } from '$lib/types';
import { BlendError, normalizeComponents } from '$lib/blends';

const GROUP_TYPES = ['blend', 'single_origin'] as const;
const BLEND_METHODS = ['pre', 'post'] as const;

/** Blend method and components for a group body. Single origins carry
 *  neither; an absent blend_method keeps older clients on pre-roast. */
function blendFields(body: Record<string, unknown>, type: (typeof GROUP_TYPES)[number]): [BlendMethod, string] {
  if (type !== 'blend') return ['pre', '[]'];
  const method = body.blend_method === undefined || body.blend_method === null
    ? 'pre'
    : requireEnum(body, 'blend_method', BLEND_METHODS);
  try {
    return [method, JSON.stringify(normalizeComponents(body.components, method, () => newId('comp')))];
  } catch (err) {
    if (err instanceof BlendError) throw new ValidationError(err.message);
    throw err;
  }
}

export const GET: RequestHandler = async ({ locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const result = await query<RoastGroup>(
    'SELECT * FROM roast_groups WHERE tenant_id = $1 ORDER BY created_at DESC',
    [locals.tenant.id]
  );
  return json(result.rows);
};

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  return handle('Create group', async () => {
    const body = await readBody(request);
    // A client-chosen id makes a retry safe: labels aren't unique, so without
    // it a retry after a lost answer would make a second group.
    // It only counts as the same save when the settings match: a retry with
    // edits must not quietly carry on with the first version.
    const clientId = optionalId(body);
    if (clientId) {
      const saved = await query<RoastGroup>('SELECT * FROM roast_groups WHERE id = $1 AND tenant_id = $2', [clientId, locals.tenant!.id]);
      if (saved.rows[0]) {
        const row = saved.rows[0];
        const same = row.label === requireString(body, 'label')
          && row.batch_type === requireString(body, 'batch_type', 64)
          && Math.abs(Number(row.roast_loss_pct) - requireNumber(body, 'roast_loss_pct', { min: 0, max: 50 })) < 1e-9
          && row.type === requireEnum(body, 'type', GROUP_TYPES);
        if (!same) return json({ error: 'This group was already saved with different settings.', code: 'saved_differs', saved: row }, { status: 409 });
        return json({ ...row, already_created: true }, { status: 200 });
      }
    }
    const id = clientId ?? newId('group');
    const type = requireEnum(body, 'type', GROUP_TYPES);
    const [method, components] = blendFields(body, type);
    const result = await query(
      `INSERT INTO roast_groups (id, label, batch_type, roast_loss_pct, type, components, active, created_at, tenant_id, blend_method)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        id,
        requireString(body, 'label'),
        requireString(body, 'batch_type', 64),
        requireNumber(body, 'roast_loss_pct', { min: 0, max: 50 }),
        type,
        components,
        optionalBoolean(body, 'active', true),
        optionalDate(body, 'created_at') ?? today(),
        locals.tenant!.id,
        method
      ]
    );
    return json(result.rows[0], { status: 201 });
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  return handle('Update group', async () => {
    const body = await readBody(request);
    const type = requireEnum(body, 'type', GROUP_TYPES);
    const [method, components] = blendFields(body, type);
    const id = requireId(body);
    const active = optionalBoolean(body, 'active', true);
    return withTransaction(async (client) => {
    const before = await client.query('SELECT active FROM roast_groups WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [id, locals.tenant!.id]);
    if (!before.rows[0]) return json({ error: 'Group not found' }, { status: 404 });
    if (before.rows[0].active && !active) await archiveProducts(client, id, locals.tenant!.id);
    if (!before.rows[0].active && active) await restoreProducts(client, id, locals.tenant!.id);
    const result = await client.query(
      `UPDATE roast_groups
       SET label = $2, batch_type = $3, roast_loss_pct = $4,
           type = $5, components = $6, active = $7, blend_method = $9, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND tenant_id = $8
       RETURNING *`,
      [
        id,
        requireString(body, 'label'),
        requireString(body, 'batch_type', 64),
        requireNumber(body, 'roast_loss_pct', { min: 0, max: 50 }),
        type,
        components,
        active,
        locals.tenant!.id,
        method
      ]
    );
    return json(result.rows[0]);
    });
  });
};

type Client = { query: (sql: string, params: unknown[]) => Promise<unknown> };

/** Archive a group's active products, marked so a restore brings back only these. */
async function archiveProducts(client: Client, groupId: string, tenantId: string) {
  await client.query(`UPDATE products SET active = false, archived_with_group = true, updated_at = CURRENT_TIMESTAMP
    WHERE group_id = $1 AND tenant_id = $2 AND active`, [groupId, tenantId]);
}

/** Bring back the products that were archived along with the group. */
async function restoreProducts(client: Client, groupId: string, tenantId: string) {
  await client.query(`UPDATE products SET active = true, archived_with_group = false, updated_at = CURRENT_TIMESTAMP
    WHERE group_id = $1 AND tenant_id = $2 AND archived_with_group`, [groupId, tenantId]);
}

export const DELETE: RequestHandler = async ({ url, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Archive group', async () => {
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
        const target = { group: id };
        if (!(await lockForDelete(client, tenantId, target))) return { status: 404, body: { error: 'Group not found' } };
        const impact = await deleteImpact(client, tenantId, target, { lockDays: true });
        const blocked = blockedReason(impact);
        if (blocked) return { status: 409, body: { error: blocked, code: 'blocked', impact: { ...impact, blocked } } };
        if (impact.fingerprint !== expected) return { status: 409, body: { error: STALE_DELETE, code: 'stale', impact: { ...impact, blocked: null } } };
        await client.query('DELETE FROM roast_groups WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
        return { status: 200, body: { success: true, deleted: impact } };
      });
      return json(outcome.body, { status: outcome.status });
    }
    const outcome = await withTransaction(async (client) => {
      const exists = await client.query(
        'SELECT 1 FROM roast_groups WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [id, tenantId]
      );
      if (exists.rows.length === 0) return 'not-found' as const;

      await archiveProducts(client, id, tenantId);
      await client.query('UPDATE roast_groups SET active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
      return 'archived' as const;
    });

    if (outcome === 'not-found') return json({ error: 'Group not found' }, { status: 404 });
    return json({ success: true });
  });
};
