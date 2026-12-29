import { test, expect, TEST_USER } from './fixtures';
import type { APIRequestContext } from '@playwright/test';
import { STARTER_GRINDS } from '../../src/lib/csv/grind';

const DAY = '2026-12-29';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const sure = await (await api.post('/api/groups', { data: { label: 'Sure Thing', batch_type: 'standard', type: 'blend', roast_loss_pct: 15 } })).json();
  const guji = await (await api.post('/api/groups', { data: { label: 'Ethiopia Guji', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const product = (name: string, group: string, lbs: number) =>
    api.post('/api/products', { data: { name, group_id: group, lbs, packaging_mode: 'untracked' } }).then(r => r.json());
  await product('Sure Thing - 12oz', sure.id, 0.75);
  await product('Sure Thing - 2lb', sure.id, 2);
  await product('House Blend - 12oz', sure.id, 0.75);
  await product('Ethiopia Guji - 12oz', guji.id, 0.75);
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Shop', config: {
    productNameColumn: 'Lineitem name', quantityColumn: 'Qty',
    grind: { fromName: true, column: 'Variant', words: STARTER_GRINDS, notGrinds: [] }
  } } })).json();
  return format as { id: string };
}

const CSV = [
  'Lineitem name,Qty,Variant',
  'Sure Thing - 12oz,4,12oz / Whole Bean',
  'Sure Thing - 12oz,2,12oz / Grind: Espresso',
  'Sure Thing - 2lb Espresso,1,',
  'House Blend - 12oz,3,',
  'House Blend - 12oz,1,12oz / Automatic drip',
  'Ethiopia Guji - 12oz - Turkish,1,',
  'Sure Thing - 12oz,2,12oz / Frnch Press',
  'Sure Thing - 2lb - Espresso,1,2lb / Pour over'
].join('\n');

test('ground bags match their product, unsure grinds are asked once, and the pick list splits each grind', async ({ page }) => {
  const api = page.request;
  const format = await setup(api);

  // The server refuses to import while a grind question is open.
  const early = await api.post('/api/orders/import', { data: { csvText: CSV, productionDate: DAY, formatId: format.id, confirm: true } });
  expect(early.status()).toBe(400);
  expect((await early.json()).error).toContain('grind questions');

  await page.goto(`/planner?date=${DAY}`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Format:', { exact: true }).selectOption({ label: 'Shop' });
  await page.locator('input[type=file]').first().setInputFiles({ name: 'shop.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await page.getByRole('button', { name: 'Preview Import', exact: true }).click();

  const questions = page.getByRole('region', { name: 'Grind questions' });
  await expect(questions).toContainText('2 grind questions');
  const importButton = page.getByRole('button', { name: /^Import \d+ Order/ });
  await expect(importButton).toBeDisabled();

  // Matched rows show the grind and where it came from.
  const row = (text: string) => page.locator('.preview-table tr').filter({ hasText: text });
  await expect(row('Sure Thing - 2lb Espresso')).toContainText('matched as Sure Thing - 2lb');
  await expect(row('Sure Thing - 2lb Espresso')).toContainText('from name');
  await expect(row('Sure Thing - 2lb - Espresso')).toContainText('Name says Espresso, column says Pour Over. Using the column.');

  const fuzzy = page.getByRole('group', { name: 'Grind question: Frnch Press' });
  await expect(fuzzy).toContainText('looks like French Press');
  await fuzzy.getByRole('button', { name: 'Yes, French Press' }).click();
  await expect(fuzzy).toHaveCount(0);

  const unknown = page.getByRole('group', { name: 'Grind question: Turkish' });
  await expect(unknown).toContainText('Is it a grind?');
  await unknown.getByRole('button', { name: 'Yes, new grind “Turkish”' }).click();
  await expect(questions).toHaveCount(0);
  await importButton.click();
  await expect(page.getByRole('button', { name: /Pick List/ })).toBeVisible();

  // Orders keep the product and record the grind. Whole Bean is NULL.
  const orders: { product_id: string; qty: number; grind: string | null }[] = await (await api.get(`/api/orders?date=${DAY}`)).json();
  const products: { id: string; name: string }[] = await (await api.get('/api/products')).json();
  const named = orders.map(o => `${products.find(p => p.id === o.product_id)!.name}|${o.grind ?? 'WB'}|${o.qty}`).sort();
  expect(named).toEqual([
    'Ethiopia Guji - 12oz|Turkish|1',
    'House Blend - 12oz|Drip|1',
    'House Blend - 12oz|WB|3',
    'Sure Thing - 12oz|Espresso|2',
    'Sure Thing - 12oz|French Press|2',
    'Sure Thing - 12oz|WB|4',
    'Sure Thing - 2lb|Espresso|1',
    'Sure Thing - 2lb|Pour Over|1'
  ]);

  // The format learned both answers.
  const saved = (await (await api.get('/api/csv-formats')).json()).find((f: { id: string }) => f.id === format.id);
  expect(saved.config.grind.words['French Press']).toContain('frnch press');
  expect(saved.config.grind.words.Turkish).toEqual(['turkish']);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: /Pick List/ }).click();
  const sure = page.locator('.group-section[data-group="Sure Thing"] .pick-item');
  await expect(sure).toHaveCount(7);
  await expect(sure.nth(0)).toContainText('Sure Thing - 2lb');
  await expect(sure.nth(0)).toContainText('Espresso');
  await expect(sure.filter({ hasText: 'Sure Thing - 12oz' }).first()).toContainText('Whole Bean');
  await expect(sure.filter({ hasText: 'Sure Thing - 12oz' }).first()).toContainText('×4');
  await expect(sure.filter({ hasText: 'House Blend - 12oz' })).toHaveText([/Whole Bean\s*×3/, /Drip\s*×1/]);
});

test('a word marked "not a grind" stops being asked, and a plain format is untouched', async ({ page }) => {
  const api = page.request;
  const format = await setup(api);
  const csvText = 'Lineitem name,Qty,Variant\nEthiopia Guji - 12oz - Gift,1,';
  const preview = async () => (await api.post('/api/orders/import', { data: { csvText, productionDate: DAY, formatId: format.id } })).json();
  expect((await preview()).grindQuestions).toHaveLength(1);
  expect((await api.post('/api/csv-formats/grind-words', { data: { formatId: format.id, spelling: 'Gift', notGrind: true } })).ok()).toBe(true);
  const after = await preview();
  expect(after.grindQuestions).toHaveLength(0);
  expect(after.matches[0]).toMatchObject({ productName: 'Ethiopia Guji - 12oz - Gift', matchedProduct: null });

  // A format without grind settings behaves as before, and refuses grind words.
  const plain = await (await api.post('/api/csv-formats', { data: { name: 'Plain', config: { productNameColumn: 'Lineitem name', quantityColumn: 'Qty' } } })).json();
  const res = await (await api.post('/api/orders/import', { data: { csvText: 'Lineitem name,Qty\nSure Thing - 2lb Espresso,1', productionDate: DAY, formatId: plain.id } })).json();
  expect(res.matches[0]).toMatchObject({ productName: 'Sure Thing - 2lb Espresso', matchedProduct: null, grind: null });
  expect((await api.post('/api/csv-formats/grind-words', { data: { formatId: plain.id, spelling: 'x', grind: 'X' } })).status()).toBe(409);
});

test('grind settings are edited on the CSV format', async ({ page }) => {
  const api = page.request;
  const format = await setup(api);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: /^CSV Formats/ }).click();
  await page.getByRole('row', { name: /^Shop / }).getByRole('button', { name: 'Edit' }).click();
  const words = page.getByRole('table', { name: 'Grind words' });
  await expect(words).toContainText('French Press');
  await page.getByLabel('New grind name').fill('Turkish');
  await page.getByRole('button', { name: 'Add grind' }).click();
  await page.getByLabel('Add a spelling for Turkish').fill('Extra Fine');
  await page.getByLabel('Add a spelling for Turkish').press('Enter');
  await page.getByRole('button', { name: 'Remove grind' }).filter({ hasText: 'Remove grind' }).last().click();
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(words).toHaveCount(0);
  const saved = (await (await api.get('/api/csv-formats')).json()).find((f: { id: string }) => f.id === format.id);
  expect(saved.config.grind.column).toBe('Variant');
  expect(Object.keys(saved.config.grind.words)).not.toContain('Turkish');
  expect(saved.config.grind.words['Cold Brew']).toBeDefined();
});
