import type pg from 'pg';
import { DayFinishedError } from './validate';

type Queryable = Pick<pg.PoolClient, 'query'>;

/**
 * Refuse a change to a finished roast day. Run it inside the transaction that
 * makes the change: FOR SHARE waits for a finish in progress (which holds the
 * row FOR UPDATE), so a change can't slip in after packaging and the snapshot
 * are written. A day with no row yet is open.
 */
export async function assertDayOpen(db: Queryable, tenantId: string, productionDate: string): Promise<void> {
  const day = await db.query<{ status: string }>(
    'SELECT status FROM production_days WHERE tenant_id = $1 AND production_date = $2 FOR SHARE',
    [tenantId, productionDate]
  );
  if (day.rows[0]?.status === 'completed') throw new DayFinishedError();
}
