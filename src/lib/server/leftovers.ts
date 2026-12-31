import type pg from 'pg';
import type { Leftover } from '$lib/types';
import { leftoverKey, splitLeftoverKey } from '$lib/blends';

type Queryable = Pick<pg.PoolClient, 'query'>;

interface CompletedDay {
  production_date: string;
  completed_at: string;
}

/**
 * The leftovers in effect at the start of `productionDate` for a tenant.
 *
 * Precedence: the most recent completed day before the date provides the
 * baseline from its snapshot; manual rows updated after that completion
 * override it per group (and per post-roast component, keyed as in
 * `leftoverKey`). With no completed day yet, the manual rows are
 * the whole answer. Rows at zero are included so a deliberate "nothing
 * left" survives; callers that only want positive amounts filter.
 *
 * A finished day is frozen: it returns the carryover it started with, saved
 * in its snapshot as `opening`. Days finished before that was saved count
 * only manual rows entered before they were finished, so a later day's edit
 * never shows up on an earlier day.
 */
export async function effectiveLeftovers(
  db: Queryable,
  tenantId: string,
  productionDate: string
): Promise<Leftover[]> {
  const self = await db.query<{ completed_at: string; summary: { opening?: Record<string, unknown> } | null }>(
    `SELECT d.completed_at, s.summary FROM production_days d
     LEFT JOIN production_summaries s ON s.tenant_id = d.tenant_id AND s.production_date = d.production_date
     WHERE d.tenant_id = $1 AND d.production_date = $2 AND d.status = 'completed'`,
    [tenantId, productionDate]
  );
  const finished = self.rows[0];
  const opening = finished?.summary?.opening;
  if (opening && typeof opening === 'object') {
    return toRows(new Map(Object.entries(opening).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]))), tenantId);
  }
  // Manual rows count up to the finish of a finished day, or until now.
  const until = finished?.completed_at ?? null;

  const previous = await db.query<CompletedDay>(
    `SELECT production_date::text, completed_at
     FROM production_days
     WHERE tenant_id = $1 AND production_date < $2 AND status = 'completed'
     ORDER BY production_date DESC
     LIMIT 1`,
    [tenantId, productionDate]
  );

  if (previous.rows.length === 0) {
    const manual = await db.query<Leftover>(
      'SELECT group_id, component_id, lbs, tenant_id FROM leftovers WHERE tenant_id = $1 AND ($2::timestamp IS NULL OR updated_at <= $2)',
      [tenantId, until]
    );
    return manual.rows.map(({ component_id, ...row }) => ({
      ...row,
      ...(component_id ? { component_id } : {}),
      lbs: Number(row.lbs)
    }));
  }

  const baseline = new Map<string, number>();
  const snapshot = await db.query<{ summary: { leftovers?: Record<string, unknown> } }>(
    'SELECT summary FROM production_summaries WHERE tenant_id = $1 AND production_date = $2',
    [tenantId, previous.rows[0].production_date]
  );
  const stored = snapshot.rows[0]?.summary?.leftovers;
  if (stored && typeof stored === 'object') {
    for (const [key, lbs] of Object.entries(stored)) {
      if (typeof lbs === 'number' && Number.isFinite(lbs)) baseline.set(key, lbs);
    }
  }

  const overrides = await db.query<Leftover>(
    `SELECT group_id, component_id, lbs, tenant_id FROM leftovers
     WHERE tenant_id = $1 AND updated_at > $2 AND ($3::timestamp IS NULL OR updated_at <= $3)`,
    [tenantId, previous.rows[0].completed_at, until]
  );
  for (const row of overrides.rows) {
    baseline.set(leftoverKey(row.group_id, row.component_id), Number(row.lbs));
  }

  return toRows(baseline, tenantId);
}

// component_id only appears on post-roast component rows, so group rows keep
// the shape older clients expect.
function toRows(baseline: Map<string, number>, tenantId: string): Leftover[] {
  return Array.from(baseline, ([key, lbs]) => {
    const { group_id, component_id } = splitLeftoverKey(key);
    return component_id
      ? { group_id, component_id, lbs, tenant_id: tenantId }
      : { group_id, lbs, tenant_id: tenantId };
  });
}
