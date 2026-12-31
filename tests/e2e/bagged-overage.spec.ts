import { Client } from 'pg';
import { test, expect, TEST_DATABASE_URL, TEST_USER } from './fixtures';
import type { APIRequestContext, Page } from '@playwright/test';

const DAY = '2026-12-28';
const NEXT = '2026-12-29';
const AFTER = '2026-12-30';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Sure Thing', batch_type: 'standard', type: 'blend', roast_loss_pct: 15 } })).json();
  const product = (name: string, lbs: number) =>
    api.post('/api/products', { data: { name, group_id: group.id, lbs, packaging_mode: 'untracked' } }).then(r => r.json());
  const twelve = await product('Sure Thing - 12oz', 0.75);
  const twoLb = await product('Sure Thing - 2lb', 2);
  await api.post('/api/orders', { data: { product_id: twelve.id, qty: 4, production_date: DAY } });
  await api.post('/api/production-days', { data: { production_date: DAY, status: 'active' } });
  return { group, twelve, twoLb };
}

/** Manual orders are Whole Bean; set a grind the way an import would. */
async function order(api: APIRequestContext, productId: string, qty: number, date: string, grind: string | null = null) {
  const created = await (await api.post('/api/orders', { data: { product_id: productId, qty, production_date: date } })).json();
  if (grind) {
    const db = new Client({ connectionString: TEST_DATABASE_URL });
    await db.connect();
    await db.query('UPDATE orders SET grind = $1 WHERE id = $2', [grind, created.id]);
    await db.end();
  }
}

async function openPlan(page: Page, date: string) {
  await page.goto(`/planner?date=${date}`);
  await page.waitForLoadState('networkidle');
  return page.getByRole('region', { name: 'Roast plan' });
}

test('bagged overage fills the next roast day by product and grind, for that day only', async ({ page }) => {
  const api = page.request;
  const { twelve, twoLb } = await setup(api);
  await openPlan(page, DAY);

  await page.getByRole('button', { name: /Finish Roast Day/ }).click();
  const modal = page.locator('.modal');
  await modal.getByRole('tab', { name: /Bagged/ }).click();
  await expect(modal.getByRole('tab', { name: /Bagged/ })).toContainText('0 bags');
  // Today's group starts closed. Open it, then the product's grinds.
  await modal.getByRole('button', { name: /Sure Thing/ }).first().click();
  const more = (label: string) => modal.getByRole('button', { name: `One more ${label}` });
  await more('Sure Thing - 12oz Whole Bean').click();
  await more('Sure Thing - 12oz Whole Bean').click();
  await modal.getByRole('button', { name: /Grinds/ }).click();
  await modal.getByLabel('Add a grind for Sure Thing - 12oz').selectOption('Espresso');
  await more('Sure Thing - 12oz Espresso').click();
  // A product not on today's orders can be added by search.
  await modal.getByLabel('Add another product').fill('2lb');
  await modal.getByRole('button', { name: 'Sure Thing - 2lb' }).click();
  await modal.getByLabel('Bags of Sure Thing - 2lb Whole Bean').fill('1');
  await modal.getByLabel('Bags of Sure Thing - 2lb Whole Bean').blur();
  await expect(modal.getByRole('tab', { name: /Bagged/ })).toContainText('4 bags');
  await expect(modal.getByRole('button', { name: /Sure Thing/ }).first()).toContainText('4 bags');
  // 20 lb at 15% loss is 17 lb; 4 × 12oz orders use 3 lb, so 14 lb is left.
  // 4.25 lb of it is now sealed, so the bulk default drops to 9.75 lb.
  await modal.getByRole('tab', { name: /Bulk/ }).click();
  await expect(modal.getByLabel('Sure Thing leftover (lb)')).toHaveValue('9.75');
  await expect(modal).toContainText('−4.25 lb sealed in bags');
  await modal.getByRole('button', { name: /Finish Roast Day/ }).click();
  await expect.poll(async () => (await (await api.get(`/api/packaging?date=${DAY}`)).json()).day_status).toBe('completed');

  const shelf = await (await api.get(`/api/shelf?date=${NEXT}`)).json();
  expect(shelf.map((s: { product_id: string; grind: string | null; qty: number }) => `${s.product_id === twelve.id ? '12oz' : '2lb'}|${s.grind ?? 'WB'}|${s.qty}`).sort())
    .toEqual(['12oz|Espresso|1', '12oz|WB|2', '2lb|WB|1']);

  // Both balances on the next day account for the 14 lb: 9.75 loose and 4.25 sealed.
  const bulk = ((await (await api.get(`/api/leftovers?date=${NEXT}`)).json()) as { lbs: number }[]).map(r => Number(r.lbs));
  expect(bulk).toEqual([9.75]);
  const sealedLbs = shelf.reduce((sum: number, s: { product_id: string; qty: number }) => sum + s.qty * (s.product_id === twelve.id ? 0.75 : 2), 0);
  expect(sealedLbs).toBeCloseTo(4.25);

  // Next day: 6 Whole Bean and 2 Espresso 12oz. No 2lb orders, so that bag goes unused.
  await order(api, twelve.id, 6, NEXT);
  await order(api, twelve.id, 2, NEXT, 'Espresso');
  await api.post('/api/production-days', { data: { production_date: NEXT, status: 'active' } });
  const plan = await openPlan(page, NEXT);
  const row = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Sure Thing/ }) });
  // 8 bags ordered (6.00 lb), 3 from the shelf (2.25 lb): 3.75 lb to roast.
  await expect(row).toContainText('3.75 lb');
  await expect(row).toContainText('−2.25 lb from shelf');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: /Pick List/ }).click();
  const items = page.locator('.group-section .pick-item');
  await expect(items).toHaveCount(2);
  // Whole Bean lines carry no grind label.
  await expect(items.nth(0).locator('.item-grind')).toHaveCount(0);
  await expect(items.nth(0)).toContainText('Pull 2 from shelf');
  await expect(items.nth(0)).toContainText('×4');
  await expect(items.nth(0)).toContainText('6 ordered');
  await expect(items.nth(1).locator('.item-grind')).toHaveText('Grind: Espresso');
  await expect(items.nth(1)).toContainText('Pull 1 from shelf');
  await expect(items.nth(1)).toContainText('×1');
  await expect(page.locator('.footer-summary')).toContainText('To bag · 5 units');
  await expect(page.locator('.footer-summary')).toContainText('3 from shelf');

  // Finishing the next day without counting bags clears the shelf.
  expect((await api.patch(`/api/production-days/${NEXT}`, { data: { status: 'completed' } })).ok()).toBe(true);
  expect(await (await api.get(`/api/shelf?date=${AFTER}`)).json()).toEqual([]);
});

test('bagged counts must name your products and be whole bags', async ({ page }) => {
  const api = page.request;
  const { twelve } = await setup(api);
  const bad = await api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed', bagged: { 'prod_nope|': 2 } } });
  expect(bad.status()).toBe(400);
  expect((await bad.json()).error).toContain('not in your catalog');
  const half = await api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed', bagged: { [`${twelve.id}|`]: 1.5 } } });
  expect(half.status()).toBe(400);
  // Neither attempt finished the day.
  expect((await (await api.get(`/api/packaging?date=${DAY}`)).json()).day_status).toBe('active');
  expect((await api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed', bagged: { [`${twelve.id}|`]: 3 } } })).ok()).toBe(true);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual([{ product_id: twelve.id, grind: null, qty: 3 }]);
});

/** Finish DAY with four 12oz Whole Bean bags on the shelf for NEXT. */
async function fourOnShelf(api: APIRequestContext) {
  const ids = await setup(api);
  expect((await api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed', bagged: { [`${ids.twelve.id}|`]: 4 } } })).ok()).toBe(true);
  await order(api, ids.twelve.id, 4, NEXT);
  await api.post('/api/production-days', { data: { production_date: NEXT, status: 'active' } });
  return ids;
}

test('reports use the shelf like the planner, per day, and keep ordered totals gross', async ({ page }) => {
  const api = page.request;
  const { group } = await fourOnShelf(api);
  // No bulk carryover, so the only thing covering an order is the shelf.
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 0 } });
  await openPlan(page, NEXT);
  await page.getByRole('button', { name: /^Reports/ }).click();
  const stats = page.locator('.stats-grid');
  // Four bags ordered, four on the shelf: nothing to roast, 3.00 lb still ordered.
  await expect(stats.locator('.stat-card', { hasText: 'Total Batches' })).toContainText('0');
  await expect(stats.locator('.stat-card', { hasText: 'Total Green Needed' })).toContainText('0.00 lb');
  await expect(stats.locator('.stat-card', { hasText: 'Total Ordered' })).toContainText('3.00 lb');

  // A range: DAY had no shelf, so its 4 bags still need roasting; NEXT's are covered.
  await page.locator('.date-range-filter input[type=date]').first().fill(DAY);
  await page.locator('.date-range-filter input[type=date]').nth(1).fill(NEXT);
  await expect(stats.locator('.stat-card', { hasText: 'Total Ordered' })).toContainText('6.00 lb');
  await expect(page.locator('.section', { hasText: 'Batches by Group' })).toContainText('−3.00 lb from shelf');
  await expect(stats.locator('.stat-card', { hasText: 'Total Batches' })).toContainText('1');
});

test('a finished day keeps its shelf when the day before is reopened', async ({ page }) => {
  const api = page.request;
  const { twelve } = await fourOnShelf(api);
  expect((await api.patch(`/api/production-days/${NEXT}`, { data: { status: 'completed' } })).ok()).toBe(true);
  const want = [{ product_id: twelve.id, grind: null, qty: 4 }];
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual(want);
  // Reopen DAY: its bagged count is no longer final, but NEXT already used those bags.
  expect((await api.patch(`/api/production-days/${DAY}`, { data: { status: 'scheduled' } })).ok()).toBe(true);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual(want);
  // Reopening NEXT itself goes back to the live answer.
  expect((await api.patch(`/api/production-days/${NEXT}`, { data: { status: 'scheduled' } })).ok()).toBe(true);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual([]);
});

test('a failed shelf read is shown, blocks finishing, and a retry picks up the bags', async ({ page }) => {
  const api = page.request;
  await fourOnShelf(api);
  let failures = 1;
  await page.route(/\/api\/shelf\?/, route => failures-- > 0 ? route.abort('connectionreset') : route.continue());
  const plan = await openPlan(page, NEXT);
  const alert = page.getByRole('alert').filter({ hasText: 'Could not read the shelf bags' });
  await expect(alert).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finish Roast Day' })).toBeDisabled();
  // Without the shelf the 4 bags look like they need roasting.
  const row = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Sure Thing/ }) }).first();
  await expect(row).toContainText('3.00 lb');

  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Finish Roast Day' })).toBeEnabled();
  await expect(row).toContainText('−3.00 lb from shelf');
  await expect(row).toContainText('0.00 lb');
});

test('a bulk amount the roaster measured is kept as typed, not reduced by the bags', async ({ page }) => {
  const api = page.request;
  const { twelve } = await setup(api);
  await openPlan(page, DAY);
  await page.getByRole('button', { name: /Finish Roast Day/ }).click();
  const modal = page.locator('.modal');
  // Measured first, then two bags counted.
  await modal.getByLabel('Sure Thing leftover (lb)').fill('12');
  await modal.getByLabel('Sure Thing leftover (lb)').blur();
  await modal.getByRole('tab', { name: /Bagged/ }).click();
  await modal.getByRole('button', { name: /Sure Thing/ }).first().click();
  await modal.getByRole('button', { name: 'One more Sure Thing - 12oz Whole Bean' }).click();
  await modal.getByRole('button', { name: 'One more Sure Thing - 12oz Whole Bean' }).click();
  await modal.getByRole('tab', { name: /Bulk/ }).click();
  await expect(modal.getByLabel('Sure Thing leftover (lb)')).toHaveValue('12.00');
  await expect(modal).not.toContainText('sealed in bags');
  await modal.getByRole('button', { name: /Finish Roast Day/ }).click();
  await expect.poll(async () => (await (await api.get(`/api/packaging?date=${DAY}`)).json()).day_status).toBe('completed');
  expect(((await (await api.get(`/api/leftovers?date=${NEXT}`)).json()) as { lbs: number }[]).map(r => Number(r.lbs))).toEqual([12]);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual([{ product_id: twelve.id, grind: null, qty: 2 }]);
});

test('finishing through the API takes sealed bags off the bulk carryover too', async ({ page }) => {
  const api = page.request;
  const { twelve } = await fourOnShelf(api);
  // 17 lb roasted, 3 lb ordered: 14 lb left, 3 lb of it sealed in four bags.
  expect(((await (await api.get(`/api/leftovers?date=${NEXT}`)).json()) as { lbs: number }[]).map(r => Number(r.lbs))).toEqual([11]);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual([{ product_id: twelve.id, grind: null, qty: 4 }]);
});

async function postRoastBlend(api: APIRequestContext, a: number, b: number) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: {
    label: 'House', batch_type: 'standard', roast_loss_pct: 15, type: 'blend', blend_method: 'post', active: true,
    components: [{ name: 'Alpha', pct: 80 }, { name: 'Bravo', pct: 20 }]
  } })).json();
  const [alpha, bravo] = group.components;
  const bag = await (await api.post('/api/products', { data: { name: 'House - 2lb', group_id: group.id, lbs: 2, packaging_mode: 'untracked' } })).json();
  await api.post('/api/leftovers', { data: { group_id: group.id, component_id: alpha.id, lbs: a } });
  await api.post('/api/leftovers', { data: { group_id: group.id, component_id: bravo.id, lbs: b } });
  await api.post('/api/production-days', { data: { production_date: DAY, status: 'active' } });
  return { group, alpha, bravo, bag };
}

async function sealFiveTwoPounds(page: Page) {
  await openPlan(page, DAY);
  await page.getByRole('button', { name: /Finish Roast Day/ }).click();
  const modal = page.locator('.modal');
  await modal.getByRole('tab', { name: /Bagged/ }).click();
  await modal.getByLabel('Add another product').fill('House');
  await modal.getByRole('button', { name: 'House - 2lb' }).click();
  await modal.getByLabel('Bags of House - 2lb Whole Bean').fill('5');
  await modal.getByLabel('Bags of House - 2lb Whole Bean').blur();
  await modal.getByRole('tab', { name: /Bulk/ }).click();
  return modal;
}

test('a post-roast blend\'s bags come off each component by recipe', async ({ page }) => {
  const api = page.request;
  const { group, alpha, bravo } = await postRoastBlend(api, 14.6, 16.4);
  const modal = await sealFiveTwoPounds(page);
  // 10 lb sealed, none blended: 8 lb of Alpha (80%), 2 lb of Bravo (20%).
  await expect(modal.getByLabel('House: Alpha leftover (lb)')).toHaveValue('6.60');
  await expect(modal.getByLabel('House: Bravo leftover (lb)')).toHaveValue('14.40');
  await expect(modal.getByRole('alert')).toHaveCount(0);
  await modal.getByRole('button', { name: /Finish Roast Day/ }).click();
  await expect.poll(async () => (await (await api.get(`/api/packaging?date=${DAY}`)).json()).day_status).toBe('completed');
  const next: { component_id?: string; lbs: number }[] = await (await api.get(`/api/leftovers?date=${NEXT}`)).json();
  expect(Number(next.find(r => r.component_id === alpha.id)!.lbs)).toBeCloseTo(6.6);
  expect(Number(next.find(r => r.component_id === bravo.id)!.lbs)).toBeCloseTo(14.4);
  expect(next.find(r => !r.component_id && r.lbs > 0)).toBeUndefined();
  void group;
});

test('a component short for its bags is flagged and needs a confirmation', async ({ page }) => {
  const api = page.request;
  await postRoastBlend(api, 5, 16.4);
  const modal = await sealFiveTwoPounds(page);
  // Alpha needs 8 lb but has 5.
  const alert = modal.getByRole('alert');
  await expect(alert).toContainText('House: Alpha is 3.00 lb short');
  await expect(modal.getByLabel('House: Alpha leftover (lb)')).toHaveValue('0.00');
  const finish = modal.getByRole('button', { name: /Finish Roast Day/ });
  await expect(finish).toBeDisabled();
  // Confirming the counts allows finishing; so does typing what's really there.
  await alert.getByLabel('The bag counts are right').check();
  await expect(finish).toBeEnabled();
  await alert.getByLabel('The bag counts are right').uncheck();
  await expect(finish).toBeDisabled();
  // A confirmation is for the counts it was given. Ten bags makes it 11 lb
  // short, which needs a fresh confirmation.
  await alert.getByLabel('The bag counts are right').check();
  await modal.getByRole('tab', { name: /Bagged/ }).click();
  await modal.getByLabel('Bags of House - 2lb Whole Bean').fill('10');
  await modal.getByLabel('Bags of House - 2lb Whole Bean').blur();
  await modal.getByRole('tab', { name: /Bulk/ }).click();
  await expect(alert).toContainText('House: Alpha is 11.00 lb short');
  await expect(alert.getByLabel('The bag counts are right')).not.toBeChecked();
  await expect(finish).toBeDisabled();
  // Typing a measured amount settles it.
  await modal.getByLabel('House: Alpha leftover (lb)').fill('0.5');
  await modal.getByLabel('House: Alpha leftover (lb)').blur();
  await expect(alert).toHaveCount(0);
  await expect(finish).toBeEnabled();
});

test('a carryover entered for the day is an opening balance, so sealed bags still come off it', async ({ page }) => {
  const api = page.request;
  const { group, twelve } = await setup(api);
  // 10 lb carried in, four 12 oz bags ordered (3 lb), nothing to roast.
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 10 } });

  // The dialog: 7 lb left, 3 lb of it sealed in four more bags, 4 lb bulk.
  await openPlan(page, DAY);
  await page.getByRole('button', { name: /Finish Roast Day/ }).click();
  const modal = page.locator('.modal');
  await modal.getByRole('tab', { name: /Bagged/ }).click();
  await modal.getByRole('button', { name: /Sure Thing/ }).first().click();
  await modal.getByLabel('Bags of Sure Thing - 12oz Whole Bean').fill('4');
  await modal.getByLabel('Bags of Sure Thing - 12oz Whole Bean').blur();
  await modal.getByRole('tab', { name: /Bulk/ }).click();
  await expect(modal.getByLabel('Sure Thing leftover (lb)')).toHaveValue('4.00');

  // The API, with the same counts and no closing amounts, agrees.
  expect((await api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed', bagged: { [`${twelve.id}|`]: 4 } } })).ok()).toBe(true);
  expect(((await (await api.get(`/api/leftovers?date=${NEXT}`)).json()) as { lbs: number }[]).map(r => Number(r.lbs))).toEqual([4]);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual([{ product_id: twelve.id, grind: null, qty: 4 }]);
});

test('a confirmed closing amount of zero is kept even with sealed bags', async ({ page }) => {
  const api = page.request;
  const { group, twelve } = await setup(api);
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 10 } });
  expect((await api.patch(`/api/production-days/${DAY}`, { data: { status: 'completed', leftovers: { [group.id]: 0 }, bagged: { [`${twelve.id}|`]: 4 } } })).ok()).toBe(true);
  // No bulk carried into the next day: nothing listed, or a zero.
  const next = (await (await api.get(`/api/leftovers?date=${NEXT}`)).json()) as { lbs: number }[];
  expect(next.reduce((a, r) => a + Number(r.lbs), 0)).toBe(0);
  expect(await (await api.get(`/api/shelf?date=${NEXT}`)).json()).toEqual([{ product_id: twelve.id, grind: null, qty: 4 }]);
});
