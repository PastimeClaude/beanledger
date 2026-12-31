import { test, expect, TEST_USER } from './fixtures';
import type { APIRequestContext, Page } from '@playwright/test';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  const group = (label: string, loss: number) =>
    api.post('/api/groups', { data: { label, batch_type: 'standard', type: 'single_origin', roast_loss_pct: loss } }).then(r => r.json());
  const kenya = await group('Kenya', 14);
  const brazil = await group('Brazil', 16);
  const colombia = await group('Colombia', 12);
  const product = (name: string, group_id: string, lbs: number) =>
    api.post('/api/products', { data: { name, group_id, lbs, packaging_mode: 'untracked' } }).then(r => r.json());
  const k = await product('Kenya - 12oz', kenya.id, 0.75);
  const b = await product('Brazil - 5lb', brazil.id, 5);
  const c = await product('Colombia - 2lb', colombia.id, 2);
  const alias = (alias_name: string, product_id: string) => api.post('/api/aliases', { data: { alias_name, product_id } }).then(r => r.json());
  await alias('Subscription B', b.id);
  await alias('Subscription A', k.id);
  await alias('Subscription C', c.id);
  return { kenya, brazil, colombia, k, b, c };
}

async function openCatalog(page: Page, tab: RegExp) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: tab }).click();
}

const firstColumn = (page: Page, col: number) =>
  page.locator('.table-container tbody tr').evaluateAll((rows, i) => rows.map(r => (r.children[i] as HTMLElement).innerText.trim()), col);

test('products, groups and aliases sort by any column, both ways', async ({ page }) => {
  await setup(page.request);
  await openCatalog(page, /^Products \(/);
  const sortBy = (label: string) => page.getByRole('columnheader', { name: new RegExp(`^${label}`) }).getByRole('button').click();
  const header = (label: string) => page.getByRole('columnheader', { name: new RegExp(`^${label}`) });

  await sortBy('Name');
  await expect(header('Name')).toHaveAttribute('aria-sort', 'ascending');
  expect(await firstColumn(page, 1)).toEqual(['Brazil - 5lb', 'Colombia - 2lb', 'Kenya - 12oz']);
  await sortBy('Name');
  await expect(header('Name')).toHaveAttribute('aria-sort', 'descending');
  expect(await firstColumn(page, 1)).toEqual(['Kenya - 12oz', 'Colombia - 2lb', 'Brazil - 5lb']);
  await sortBy('Coffee weight');
  await expect(header('Name')).toHaveAttribute('aria-sort', 'none');
  expect(await firstColumn(page, 1)).toEqual(['Kenya - 12oz', 'Colombia - 2lb', 'Brazil - 5lb']);
  await sortBy('Roast Group');
  expect(await firstColumn(page, 4)).toEqual(['Brazil', 'Colombia', 'Kenya']);

  await page.getByRole('button', { name: /^Roast Groups \(/ }).click();
  await sortBy('Loss %');
  expect(await firstColumn(page, 5)).toEqual(['12%', '14%', '16%']);
  await sortBy('Loss %');
  expect(await firstColumn(page, 5)).toEqual(['16%', '14%', '12%']);
  await sortBy('Label');
  expect(await firstColumn(page, 2)).toEqual(['Brazil', 'Colombia', 'Kenya']);

  await page.getByRole('button', { name: /^Aliases \(/ }).click();
  await sortBy('CSV Name');
  expect(await firstColumn(page, 1)).toEqual(['Subscription A', 'Subscription B', 'Subscription C']);
  await sortBy('Maps To');
  expect(await firstColumn(page, 2)).toEqual(['Brazil - 5lb', 'Colombia - 2lb', 'Kenya - 12oz']);
});

test('aliases have an archive tab, and restoring needs an active product', async ({ page }) => {
  const api = page.request;
  const { brazil } = await setup(api);
  await openCatalog(page, /^Aliases \(/);
  page.on('dialog', d => d.accept());
  await page.getByLabel('Select alias Subscription B').check();
  await page.getByRole('button', { name: 'Archive selected aliases' }).click();
  await expect(page.locator('.table-container tbody tr')).toHaveCount(2);

  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(page.locator('.table-container tbody tr')).toHaveCount(1);
  await expect(page.locator('.table-container tbody')).toContainText('Subscription B');
  await page.getByLabel('Select alias Subscription B').check();
  await page.getByRole('button', { name: 'Restore selected aliases' }).click();
  await expect(page.locator('.table-container tbody tr')).toHaveCount(0);
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  await expect(page.locator('.table-container tbody tr')).toHaveCount(3);

  // An alias can't come back while its roast group is archived.
  const aliases: { id: string; alias_name: string; product_id: string }[] = await (await api.get('/api/aliases')).json();
  const sub = aliases.find(a => a.alias_name === 'Subscription B')!;
  await api.put('/api/aliases', { data: { ...sub, active: false } });
  await api.put('/api/groups', { data: { ...brazil, active: false } });
  const refused = await api.put('/api/aliases', { data: { ...sub, active: true } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain('archived');
  // Editing an archived alias without restoring it still works.
  expect((await api.put('/api/aliases', { data: { ...sub, alias_name: 'Subscription B (old)', active: false } })).ok()).toBe(true);
});

test('alias search stays inside the current tab, and select-all takes only those rows', async ({ page }) => {
  const api = page.request;
  await setup(api);
  const aliases: { id: string; alias_name: string }[] = await (await api.get('/api/aliases')).json();
  const b = aliases.find(a => a.alias_name === 'Subscription B')!;
  await api.put('/api/aliases', { data: { ...b, active: false } });
  await openCatalog(page, /^Aliases \(/);
  await page.getByPlaceholder('Search aliases...').fill('Subscription');
  const names = () => page.locator('.table-container tbody tr td:nth-child(2)').allInnerTexts();
  await expect(page.locator('.table-container tbody tr')).toHaveCount(2);
  expect((await names()).sort()).toEqual(['Subscription A', 'Subscription C']);

  // Switch tabs with the search still in place.
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(page.getByPlaceholder('Search aliases...')).toHaveValue('Subscription');
  await expect(page.locator('.table-container tbody tr')).toHaveCount(1);
  expect(await names()).toEqual(['Subscription B']);
  await page.getByLabel('Select all visible aliases').check();
  await expect(page.locator('.bulk-bar')).toContainText('1 selected');

  await page.getByRole('button', { name: 'Active', exact: true }).click();
  await expect(page.locator('.bulk-bar')).toHaveCount(0);
  await page.getByLabel('Select all visible aliases').check();
  await expect(page.locator('.bulk-bar')).toContainText('2 selected');
  await expect(page.getByLabel('Select alias Subscription A')).toBeChecked();
  await expect(page.getByLabel('Select alias Subscription C')).toBeChecked();
});

test('a selected alias that moves tabs on its own leaves the selection, so bulk actions never reach it', async ({ page }) => {
  const api = page.request;
  await setup(api);
  await openCatalog(page, /^Aliases \(/);
  page.on('dialog', d => d.accept());
  const row = (name: string) => page.locator('.table-container tbody tr', { hasText: name });

  // Select B, archive it with its own status button: the selection clears.
  await page.getByLabel('Select alias Subscription B').check();
  await expect(page.locator('.bulk-bar')).toContainText('1 selected');
  await row('Subscription B').getByRole('button', { name: 'Active', exact: true }).click();
  await expect(row('Subscription B')).toHaveCount(0);
  await expect(page.locator('.bulk-bar')).toHaveCount(0);

  // Select A and B... B is gone from this tab, so select A and C, delete: B survives.
  await page.getByLabel('Select alias Subscription A').check();
  await page.getByRole('button', { name: 'Delete selected aliases' }).click();
  await expect(row('Subscription A')).toHaveCount(0);
  let stored: { alias_name: string; active: boolean }[] = await (await api.get('/api/aliases')).json();
  expect(stored.map(a => `${a.alias_name}|${a.active}`).sort()).toEqual(['Subscription B|false', 'Subscription C|true']);

  // The other direction: on Archived, select B and restore it on its own.
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(row('Subscription B')).toHaveCount(1);
  await page.getByLabel('Select alias Subscription B').check();
  await expect(page.locator('.bulk-bar')).toContainText('1 selected');
  await row('Subscription B').getByRole('button', { name: 'Inactive', exact: true }).click();
  await expect(row('Subscription B')).toHaveCount(0);
  await expect(page.locator('.bulk-bar')).toHaveCount(0);
  stored = await (await api.get('/api/aliases')).json();
  expect(stored.map(a => `${a.alias_name}|${a.active}`).sort()).toEqual(['Subscription B|true', 'Subscription C|true']);
});
