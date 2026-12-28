import { Client } from 'pg';
import { test, expect, TEST_DATABASE_URL, TEST_USER } from './fixtures';
import type { APIRequestContext, Page } from '@playwright/test';

const DAY = '2026-12-28';
const NEXT = '2026-12-29';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const origin = async (label: string, lbs: number, qty: number) => {
    const group = await (await api.post('/api/groups', { data: { label, batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
    const product = await (await api.post('/api/products', { data: { name: `${label} 5lb`, group_id: group.id, lbs, packaging_mode: 'untracked' } })).json();
    if (qty) await api.post('/api/orders', { data: { product_id: product.id, qty, production_date: DAY } });
    return group;
  };
  // 40 lb ordered, 3 lb on hand: 37 roasted = 43.53 green = 3 batches of 20.
  const mexico = await origin('Mexico Gorgonio Lopez', 5, 8);
  await api.post('/api/leftovers', { data: { group_id: mexico.id, lbs: 3 } });
  // 15 lb ordered, 16 lb on hand: roasted from stock, no batches.
  const kenya = await origin('Kenya Kahawa Tamu', 5, 3);
  await api.post('/api/leftovers', { data: { group_id: kenya.id, lbs: 16 } });
  const blend = await (await api.post('/api/groups', { data: { label: 'Woodlawn Blend', batch_type: 'standard', roast_loss_pct: 15, type: 'blend', blend_method: 'post',
    components: [{ name: 'Brazil Cerrado', pct: 50 }, { name: 'Colombia Huila', pct: 50 }] } })).json();
  const bp = await (await api.post('/api/products', { data: { name: 'Woodlawn 5lb', group_id: blend.id, lbs: 5, packaging_mode: 'untracked' } })).json();
  await api.post('/api/orders', { data: { product_id: bp.id, qty: 2, production_date: DAY } });
  await api.post('/api/production-days', { data: { production_date: DAY, status: 'active' } });
  return { mexico, kenya, blend };
}

async function openPlan(page: Page, date = DAY) {
  await page.goto(`/planner?date=${date}`);
  await page.waitForLoadState('networkidle');
  return page.getByRole('region', { name: 'Roast plan' });
}

test('extra batches add to the batch count, the predicted leftover and the pick list, and save with the day', async ({ page }) => {
  const { blend } = await setup(page.request);
  const plan = await openPlan(page);
  const mexico = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Mexico Gorgonio Lopez/ }) });
  const kenya = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Kenya Kahawa Tamu/ }) });

  await expect(mexico.getByRole('group', { name: 'Mexico Gorgonio Lopez batches' })).toContainText('3');
  await expect(mexico.getByRole('button', { name: 'Remove an extra batch of Mexico Gorgonio Lopez' })).toBeDisabled();
  await expect(mexico).toContainText('14.00 lb');

  await mexico.getByRole('button', { name: 'Add an extra batch of Mexico Gorgonio Lopez' }).click();
  await expect(mexico.getByRole('group', { name: 'Mexico Gorgonio Lopez batches' })).toContainText('4');
  await expect(mexico).toContainText('3 planned · +1 extra');
  await expect(mexico).toContainText('31.00 lb');
  await expect(mexico).not.toContainText('from extra');

  // Roasting ahead on a coffee the orders cover from stock.
  await expect(kenya).toContainText('1.00 lb');
  await kenya.getByRole('button', { name: 'Add an extra batch of Kenya Kahawa Tamu' }).click();
  await expect(kenya).toContainText('18.00 lb');

  // Post-roast blends take extras per component.
  const brazil = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Brazil Cerrado/ }) });
  await brazil.getByRole('button', { name: 'Add an extra batch of Woodlawn Blend: Brazil Cerrado' }).click();
  await expect(brazil.getByRole('group', { name: 'Woodlawn Blend: Brazil Cerrado batches' })).toContainText('2');
  await expect(plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /^Woodlawn Blend/ }) })).toContainText('+1 extra on components');

  // The extras save with the day.
  await expect.poll(async () => (await (await page.request.get(`/api/extra-batches?date=${DAY}`)).json()).length).toBe(3);
  await openPlan(page);
  await expect(mexico).toContainText('3 planned · +1 extra');
  await expect(plan.getByRole('row', { name: /Totals/ })).toContainText('+3 extra');

  // The pick list shows the extra batches too.
  await page.getByRole('button', { name: /Pick List/ }).click();
  const pick = page.getByRole('region', { name: 'Batch Pick List' });
  await expect(pick).toContainText('Kenya Kahawa Tamu');
  await expect(pick).toContainText('× 20.00 lb (1 extra)');
  await expect(pick).toContainText('× 20.00 lb extra');
  await page.getByRole('button', { name: 'Close pick list' }).click();

  // Taking one back off, and the API refuses a component on a post-roast blend's group row.
  await mexico.getByRole('button', { name: 'Remove an extra batch of Mexico Gorgonio Lopez' }).click();
  await expect(mexico).toContainText('14.00 lb');
  expect((await page.request.put('/api/extra-batches', { data: { production_date: DAY, group_id: blend.id, extra: 1 } })).status()).toBe(400);
});

test('finishing the day carries the extra coffee into the next day and locks the extras', async ({ page }) => {
  const { mexico, kenya } = await setup(page.request);
  const plan = await openPlan(page);
  const mexicoRow = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Mexico Gorgonio Lopez/ }) });
  await mexicoRow.getByRole('button', { name: 'Add an extra batch of Mexico Gorgonio Lopez' }).click();
  await expect(mexicoRow).toContainText('31.00 lb');

  await page.getByRole('button', { name: /Finish Roast Day/ }).click();
  const modal = page.locator('.modal');
  // The finish dialog starts from the predicted leftover, extras included.
  await expect(modal.getByLabel('Mexico Gorgonio Lopez leftover (lb)')).toHaveValue('31.00');
  await expect(modal.getByLabel('Kenya Kahawa Tamu leftover (lb)')).toHaveValue('1.00');
  await modal.getByRole('button', { name: /Finish Roast Day/ }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/packaging?date=${DAY}`)).json()).day_status).toBe('completed');

  const next = await (await page.request.get(`/api/leftovers?date=${NEXT}`)).json();
  const lbs = (id: string) => next.find((l: { group_id: string; component_id: string }) => l.group_id === id && !l.component_id)?.lbs;
  expect(lbs(mexico.id)).toBeCloseTo(31, 2);
  expect(lbs(kenya.id)).toBeCloseTo(1, 2);

  // A finished day shows its extras but can't change them.
  const done = await openPlan(page);
  await expect(done.getByRole('button', { name: /extra batch of Mexico/ })).toHaveCount(0);
  await expect(done).toContainText('3 planned · +1 extra');
  expect((await page.request.put('/api/extra-batches', { data: { production_date: DAY, group_id: mexico.id, extra: 2 } })).status()).toBe(409);
});

test('deleting a day clears extras and rejects edits until the date is recreated', async ({ page }) => {
  const api = page.request;
  const { mexico } = await setup(api);
  const data = { production_date: DAY, group_id: mexico.id, extra: 2 };
  expect((await api.put('/api/extra-batches', { data })).ok()).toBe(true);
  expect((await api.delete(`/api/production-days/${DAY}`)).ok()).toBe(true);
  expect((await api.put('/api/extra-batches', { data })).status()).toBe(404);
  expect((await api.post('/api/production-days', { data: { production_date: DAY, status: 'scheduled' } })).ok()).toBe(true);
  expect(await (await api.get(`/api/extra-batches?date=${DAY}`)).json()).toEqual([]);
  expect((await api.put('/api/extra-batches', { data })).ok()).toBe(true);
});

test('completion locks out concurrent batch changes and preserves the snapshot', async ({ page }) => {
  const api = page.request;
  const { mexico } = await setup(api);
  const edit = (extra: number) => api.put('/api/extra-batches', {
    data: { production_date: DAY, group_id: mexico.id, extra }
  });
  expect((await edit(1)).ok()).toBe(true);

  const db = new Client({ connectionString: TEST_DATABASE_URL });
  await db.connect();
  try {
    // Pause completion after it locks the day but before it commits the snapshot.
    await db.query('BEGIN');
    await db.query('LOCK TABLE production_summaries IN ACCESS EXCLUSIVE MODE');
    const finish = api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed' } });
    // Observe the actual blocking chain instead of relying on timing.
    const blockedBy = async (pid: number) => (await db.query(
      'SELECT DISTINCT pid FROM pg_locks WHERE NOT granted AND $1 = ANY(pg_blocking_pids(pid))', [pid]
    )).rows.map(row => row.pid);
    const blocker = (await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await expect.poll(() => blockedBy(blocker)).toHaveLength(1);
    const [finisher] = await blockedBy(blocker);
    const late = edit(2);
    await expect.poll(() => blockedBy(finisher)).toHaveLength(1);
    await db.query('ROLLBACK');

    expect((await finish).status()).toBe(200);
    expect((await late).status()).toBe(409);
    const rows = await (await api.get(`/api/extra-batches?date=${DAY}`)).json();
    expect(rows).toMatchObject([{ group_id: mexico.id, extra: 1 }]);
    const snapshot = await db.query('SELECT summary FROM production_summaries WHERE production_date = $1', [DAY]);
    expect(snapshot.rows[0].summary.extraBatches).toEqual(rows);
  } finally {
    await db.end();
  }
});
