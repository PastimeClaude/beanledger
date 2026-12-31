import type pg from 'pg';
import { batchSizeMap, calcGroup } from '$lib/calc';
import type { BatchOverride, Order, Product, RoastGroup } from '$lib/types';
import { effectiveLeftovers } from './leftovers';
import { componentLeftovers, leftoverKey } from '$lib/blends';
import { newId } from './ids';
import { effectiveShelf } from './shelf';
import { applyShelf, sealedDefaults, shelfMap } from '$lib/shelf';

/**
 * Record what a completed roast day looked like, computed from the database
 * rather than from whatever the browser had in memory. Stored once per day
 * and never rewritten by the planner; the next day's leftovers read from it.
 */
export async function writeCompletionSnapshot(
  client: pg.PoolClient,
  tenantId: string,
  productionDate: string,
  /** Leftovers confirmed on the finish dialog. These win for every row they
   *  name; rows the dialog didn't show keep the rules below. */
  closing?: Record<string, number>,
  /** Bagged overage confirmed on the finish dialog, keyed by shelfKey. */
  bagged?: Record<string, number>
): Promise<Record<string, number>> {
  const [groups, products, orders, overrides, leftovers, extraRows, shelfItems] = await Promise.all([
    client.query<RoastGroup>('SELECT * FROM roast_groups WHERE tenant_id = $1', [tenantId]),
    client.query<Product>('SELECT * FROM products WHERE tenant_id = $1', [tenantId]),
    client.query<Order>(
      'SELECT * FROM orders WHERE tenant_id = $1 AND production_date = $2',
      [tenantId, productionDate]
    ),
    client.query<BatchOverride>(
      `SELECT b.*, t.batch_round_lbs AS round_lbs FROM batch_overrides b JOIN tenants t ON t.id = b.tenant_id WHERE b.tenant_id = $1`,
      [tenantId]
    ),
    effectiveLeftovers(client, tenantId, productionDate),
    client.query<{ group_id: string; component_id: string; extra: number }>(
      'SELECT group_id, component_id, extra FROM extra_batches WHERE tenant_id = $1 AND production_date = $2',
      [tenantId, productionDate]
    ),
    effectiveShelf(client, tenantId, productionDate)
  ]);
  // Shelf bags from the day before fill orders first, so they aren't roasted.
  const shelf = applyShelf(orders.rows, shelfMap(shelfItems));

  const overrideMap = batchSizeMap(overrides.rows);
  const leftoverIn: Record<string, number> = {};
  for (const row of leftovers) leftoverIn[leftoverKey(row.group_id, row.component_id)] = row.lbs;

  // Without a confirmed closing amount, a manual row is the carryover the
  // day was given. For a group with no sealed bags it still stands as the
  // closing amount, as before. For a group with sealed bags it's an opening
  // balance, already counted in the prediction, so the calculated default
  // wins.
  const manual = await client.query<{ group_id: string; component_id: string; lbs: number }>(
    'SELECT group_id, component_id, lbs FROM leftovers WHERE tenant_id = $1',
    [tenantId]
  );
  const manualMap = new Map(manual.rows.map((row) => [leftoverKey(row.group_id, row.component_id), Number(row.lbs)]));

  const calcs = groups.rows.map((group) => ({
    group,
    calc: calcGroup(
      group, shelf.orders, products.rows, leftoverIn[group.id] ?? 0, overrideMap,
      componentLeftovers(group.id, leftoverIn),
      Object.fromEntries(extraRows.rows.filter((x) => x.group_id === group.id).map((x) => [x.component_id || group.id, x.extra]))
    )
  }));
  // Bags sealed today come out of the predicted carryover, the same way the
  // finish dialog shows it. A confirmed or manually entered amount is a
  // measurement and is kept as it is.
  const { defaults, sealedLbs } = sealedDefaults(
    calcs.map(({ group, calc }) => ({ id: group.id, predictedLeftover: calc.predictedLeftover, components: calc.components.map((c) => ({ id: c.id, pct: c.pct, predictedLeftover: c.predictedLeftover })) })),
    products.rows, bagged ?? {}
  );

  const finalLeftovers: Record<string, number> = {};
  for (const { group, calc } of calcs) {
    const keys = [group.id, ...calc.components.map((c) => leftoverKey(group.id, c.id))];
    for (const key of keys) {
      const confirmed = closing?.[key];
      if (confirmed !== undefined) {
        finalLeftovers[key] = confirmed;
        continue;
      }
      if ((sealedLbs[group.id] ?? 0) > 0) {
        finalLeftovers[key] = defaults[key] ?? 0;
        continue;
      }
      const entered = manualMap.get(key);
      if (entered !== undefined) {
        finalLeftovers[key] = entered;
      } else if ((defaults[key] ?? 0) > 0) {
        finalLeftovers[key] = defaults[key];
      }
    }
  }

  const productById = new Map(products.rows.map((p) => [p.id, p]));
  const summary = {
    orders: orders.rows
      .map((o) => {
        const product = productById.get(o.product_id);
        return product ? { product_name: product.name, qty: o.qty } : null;
      })
      .filter(Boolean),
    leftovers: finalLeftovers,
    // Bags filled today for the next roast day, and shelf bags used today.
    bagged: bagged ?? {},
    shelfUsed: shelf.used,
    // The shelf this day started with, frozen while the day stays finished.
    shelfIn: shelfMap(shelfItems),
    groups: groups.rows,
    products: products.rows,
    batchOverrides: overrideMap,
    extraBatches: extraRows.rows,
    computed_at: new Date().toISOString()
  };

  await client.query(
    `INSERT INTO production_summaries (id, production_date, summary, tenant_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (production_date, tenant_id)
     DO UPDATE SET id = EXCLUDED.id, summary = EXCLUDED.summary, saved_at = CURRENT_TIMESTAMP`,
    [newId('snap'), productionDate, JSON.stringify(summary), tenantId]
  );

  return finalLeftovers;
}
