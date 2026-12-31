import type pg from 'pg';
import { splitShelfKey, type ShelfItem } from '$lib/shelf';

type Queryable = Pick<pg.PoolClient, 'query'>;

/**
 * Bags on the shelf at the start of `productionDate`: the bagged overage
 * confirmed when the most recent earlier roast day was finished. Like bulk
 * leftover it covers one roast day; finishing the next day replaces it.
 */
export async function effectiveShelf(db: Queryable, tenantId: string, productionDate: string): Promise<ShelfItem[]> {
  // A finished day keeps the shelf it started with, saved in its snapshot as
  // shelfIn, even if the day before it is reopened. Reopening this day itself
  // drops back to the live answer below.
  const self = await db.query<{ summary: { shelfIn?: Record<string, unknown> } | null }>(
    `SELECT s.summary FROM production_days d
     JOIN production_summaries s ON s.tenant_id = d.tenant_id AND s.production_date = d.production_date
     WHERE d.tenant_id = $1 AND d.production_date = $2 AND d.status = 'completed'`,
    [tenantId, productionDate]
  );
  const frozen = self.rows[0]?.summary?.shelfIn;
  if (frozen && typeof frozen === 'object') return toItems(frozen);

  const previous = await db.query<{ summary: { bagged?: Record<string, unknown> } | null }>(
    `SELECT s.summary FROM production_days d
     JOIN production_summaries s ON s.tenant_id = d.tenant_id AND s.production_date = d.production_date
     WHERE d.tenant_id = $1 AND d.production_date < $2 AND d.status = 'completed'
     ORDER BY d.production_date DESC LIMIT 1`,
    [tenantId, productionDate]
  );
  const bagged = previous.rows[0]?.summary?.bagged;
  if (!bagged || typeof bagged !== 'object') return [];
  return toItems(bagged);
}

function toItems(counts: Record<string, unknown>): ShelfItem[] {
  return Object.entries(counts).flatMap(([key, qty]) => {
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty <= 0) return [];
    const { productId, grind } = splitShelfKey(key);
    return [{ product_id: productId, grind, qty }];
  });
}
