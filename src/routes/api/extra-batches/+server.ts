import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { query, withTransaction } from '$lib/db';
import { lockProductionDay } from '$lib/server/packaging';
import { handle, readBody, requireDate, requireId, requireNumber, optionalId, paramDate } from '$lib/server/validate';
import { isPostRoast } from '$lib/blends';
import type { RoastGroup } from '$lib/types';

export type ExtraBatchRow = { group_id: string; component_id: string; extra: number };

/** GET /api/extra-batches?date=  extra batches planned for that roast day */
export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('List extra batches', async () => {
    const date = paramDate(url.searchParams.get('date'), 'date');
    const result = await query<ExtraBatchRow>(
      'SELECT group_id, component_id, extra FROM extra_batches WHERE tenant_id = $1 AND production_date = $2',
      [tenantId, date]
    );
    return json(result.rows);
  });
};

/**
 * PUT /api/extra-batches  { production_date, group_id, component_id?, extra }
 * Sets how many extra batches to roast. 0 removes them. A completed day is
 * locked. Post-roast blends take extras on a component, every other coffee
 * on the group itself.
 */
export const PUT: RequestHandler = async ({ locals, request }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Set extra batches', async () => {
    const body = await readBody(request);
    const date = requireDate(body, 'production_date');
    const groupId = requireId(body, 'group_id');
    const componentId = optionalId(body, 'component_id') ?? '';
    const extra = requireNumber(body, 'extra', { integer: true, min: 0, max: 50 });

    // Serialize edits with completion and deletion until the change commits.
    return withTransaction(async (client) => {
      const day = await lockProductionDay(client, tenantId, date);
      if (!day) return json({ error: 'Roast day not found' }, { status: 404 });
      if (day.status === 'completed') return json({ error: 'This roast day is finished.' }, { status: 409 });

      const group = await client.query<RoastGroup>('SELECT * FROM roast_groups WHERE id = $1 AND tenant_id = $2 FOR SHARE', [groupId, tenantId]);
      const g = group.rows[0];
      if (!g) return json({ error: 'Group not found' }, { status: 404 });
      if (!g.active) return json({ error: 'This coffee is archived.' }, { status: 409 });
      const post = isPostRoast(g);
      if (post && !componentId) return json({ error: 'Add extra batches to a component of a post-roast blend.' }, { status: 400 });
      if (!post && componentId) return json({ error: 'Only post-roast blends take extra batches per component.' }, { status: 400 });
      if (post && !(g.components ?? []).some((c) => c.id === componentId)) return json({ error: 'Component not found' }, { status: 404 });

      if (extra === 0) {
        await client.query('DELETE FROM extra_batches WHERE tenant_id = $1 AND production_date = $2 AND group_id = $3 AND component_id = $4',
          [tenantId, date, groupId, componentId]);
      } else {
        await client.query(`INSERT INTO extra_batches (tenant_id, production_date, group_id, component_id, extra) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (tenant_id, production_date, group_id, component_id) DO UPDATE SET extra = EXCLUDED.extra, updated_at = CURRENT_TIMESTAMP`,
          [tenantId, date, groupId, componentId, extra]);
      }
      return json({ group_id: groupId, component_id: componentId, extra });
    });
  });
};
