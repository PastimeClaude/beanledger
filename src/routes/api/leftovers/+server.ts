import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { query, getDb, withTransaction } from '$lib/db';
import { assertDayOpen } from '$lib/server/day-lock';
import { effectiveLeftovers } from '$lib/server/leftovers';
import { handle, readBody, requireId, requireNumber, paramDate, requireDate } from '$lib/server/validate';
import type { Leftover, RoastGroup } from '$lib/types';
import { isPostRoast } from '$lib/blends';

/**
 * GET /api/leftovers            current manual rows
 * GET /api/leftovers?date=      leftovers in effect at the start of that day
 *                               (previous completed snapshot overlaid with
 *                               manual rows entered since; see
 *                               $lib/server/leftovers)
 */
export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('List leftovers', async () => {
    const date = url.searchParams.get('date');
    if (!date) {
      const result = await query<Leftover>('SELECT * FROM leftovers WHERE tenant_id = $1', [tenantId]);
      return json(result.rows);
    }
    const rows = await effectiveLeftovers(getDb(), tenantId, paramDate(date, 'date'));
    return json(rows.filter((row) => row.lbs > 0));
  });
};

async function upsert(request: Request, tenantId: string): Promise<Response> {
  const body = await readBody(request);
  const groupId = requireId(body, 'group_id');
  const exists = await query<Pick<RoastGroup, 'type' | 'blend_method' | 'components'>>(
    'SELECT type, blend_method, components FROM roast_groups WHERE id = $1 AND tenant_id = $2',
    [groupId, tenantId]
  );
  if (exists.rows.length === 0) {
    return json({ error: 'group_id does not name one of your roast groups' }, { status: 400 });
  }
  // A post-roast component keeps its own roasted leftover. Absent means the
  // group's own leftover, as before.
  let componentId = '';
  if (body.component_id !== undefined && body.component_id !== null && body.component_id !== '') {
    componentId = requireId(body, 'component_id');
    const group = exists.rows[0];
    const known = Array.isArray(group.components) && group.components.some((c) => c.id === componentId);
    if (!isPostRoast(group) || !known) {
      return json({ error: 'component_id does not name a post-roast component of this group' }, { status: 400 });
    }
  }
  const lbs = requireNumber(body, 'lbs', { min: 0, max: 100000 });
  // date: the roast day being edited. A finished day's carryover is frozen.
  const day = body.date === undefined || body.date === null ? null : requireDate(body, 'date');
  return withTransaction(async (client) => {
    if (day) await assertDayOpen(client, tenantId, day);
    const result = await client.query(
      `INSERT INTO leftovers (group_id, component_id, lbs, tenant_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (group_id, component_id, tenant_id) DO UPDATE SET lbs = EXCLUDED.lbs, updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [groupId, componentId, lbs, tenantId]
    );
    return json(result.rows[0]);
  });
}

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Save leftover', () => upsert(request, tenantId));
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Save leftover', () => upsert(request, tenantId));
};
