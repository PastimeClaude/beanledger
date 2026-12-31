import { test, expect, TEST_USER } from './fixtures';
import type { APIRequestContext, Page } from '@playwright/test';

const DAY = '2026-12-28';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Sure Thing', batch_type: 'standard', type: 'blend', roast_loss_pct: 15 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Sure Thing - 12oz', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  // An imported order for the same product.
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } })).json();
  const imported = await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nSure Thing - 12oz,4', productionDate: DAY, formatId: format.id, confirm: true } });
  expect(imported.ok()).toBe(true);
  await api.post('/api/production-days', { data: { production_date: DAY, status: 'active' } });
  return { product };
}

async function addManual(page: Page, qty: number, grind?: string) {
  await page.getByRole('button', { name: '+ Add Manual Product' }).click();
  const modal = page.locator('.manual-add-modal');
  await modal.getByRole('spinbutton').fill(String(qty));
  await modal.getByRole('combobox').first().fill('Sure Thing - 12oz');
  await page.getByRole('option', { name: /Sure Thing - 12oz/ }).click();
  if (grind) await modal.getByLabel('Grind').selectOption(grind);
  await modal.getByRole('button', { name: 'Add Product' }).click();
  await expect(modal).toHaveCount(0);
}

const lines = async (api: APIRequestContext) => {
  const orders: { qty: number; grind: string | null; import_batch_id: string | null }[] = await (await api.get(`/api/orders?date=${DAY}`)).json();
  return orders.map(o => `${o.import_batch_id ? 'import' : 'manual'}|${o.grind ?? 'WB'}|${o.qty}`).sort();
};

test('manual adds get their own line, add up, can be ground, and share the pick list', async ({ page }) => {
  const api = page.request;
  await setup(api);
  await page.goto(`/planner?date=${DAY}`);
  await page.waitForLoadState('networkidle');

  await addManual(page, 2);
  await addManual(page, 3);
  await addManual(page, 1, 'Espresso');
  // The import keeps its 4. Manual Whole Bean adds up to 5. Espresso is its own line.
  expect(await lines(api)).toEqual(['import|WB|4', 'manual|Espresso|1', 'manual|WB|5']);

  // The counts survive a reload, and the roast requirements show each line.
  await page.reload();
  await page.waitForLoadState('networkidle');
  const plan = page.getByRole('region', { name: 'Roast plan' });
  await plan.locator('.group-toggle', { hasText: 'Sure Thing' }).click();
  const detail = plan.locator('.order-row');
  await expect(detail).toHaveCount(3);
  await expect(detail.filter({ hasText: '×4 · Imported' })).toHaveCount(1);
  await expect(detail.filter({ hasText: '×5 · Manual' })).toHaveCount(1);
  await expect(detail.filter({ hasText: '×1 · Grind: Espresso · Manual' })).toHaveCount(1);
  // 10 bags × 0.75 lb.
  const row = plan.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Sure Thing/ }) }).first();
  await expect(row).toContainText('7.50 lb');

  // The pick list puts imported and manual bags of the same grind together.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: /Pick List/ }).click();
  const items = page.locator('.group-section .pick-item');
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: '×9' })).toHaveCount(1);
  await expect(items.filter({ hasText: 'Espresso' })).toContainText('×1');
});

test('deleting the import leaves manual bags alone', async ({ page }) => {
  const api = page.request;
  const { product } = await setup(api);
  await api.post('/api/orders', { data: { product_id: product.id, qty: 2, production_date: DAY, merge: true } });
  const { imports }: { imports: { id: string }[] } = await (await api.get(`/api/imports?date=${DAY}`)).json();
  expect((await api.delete(`/api/imports?id=${imports[0].id}`)).ok()).toBe(true);
  expect(await lines(api)).toEqual(['manual|WB|2']);
});

test('the manual add API merges only manual lines of the same grind, safely', async ({ page }) => {
  const api = page.request;
  const { product } = await setup(api);
  const add = (data: Record<string, unknown>) => api.post('/api/orders', { data: { product_id: product.id, production_date: DAY, merge: true, ...data } });

  // Five adds at once still land on one line with every bag counted.
  const results = await Promise.all([1, 2, 3, 4, 5].map(qty => add({ qty })));
  expect(results.every(r => r.ok())).toBe(true);
  // "Whole Bean" is stored as no grind; grind names are trimmed.
  expect((await add({ qty: 1, grind: 'Whole Bean' })).ok()).toBe(true);
  expect((await add({ qty: 2, grind: '  French  Press ' })).ok()).toBe(true);
  expect(await lines(api)).toEqual(['import|WB|4', 'manual|French Press|2', 'manual|WB|16']);

  expect((await add({ qty: 1, grind: 'x'.repeat(41) })).status()).toBe(400);
  expect((await add({ qty: 1.5 })).status()).toBe(400);
  expect((await add({ qty: 99990 })).status()).toBe(400);
  expect(await lines(api)).toEqual(['import|WB|4', 'manual|French Press|2', 'manual|WB|16']);
});
