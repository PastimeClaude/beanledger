import { test, expect, TEST_USER } from './fixtures';
import type { APIRequestContext, Page } from '@playwright/test';

const DAY = '2026-12-29';

async function login(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
}

async function openCatalog(page: Page, tab: 'Products' | 'Roast Groups') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: new RegExp(`^${tab} \\(`) }).click();
}

test('a product made by accident can be deleted once the box is ticked, with a reporting warning', async ({ page }) => {
  const api = page.request;
  await login(api);
  const group = await (await api.post('/api/groups', { data: { label: 'Kenya Kahawa Tamu', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const oops = await (await api.post('/api/products', { data: { name: 'Kenya Kahawa Tamu 12oz oops', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  await api.post('/api/orders', { data: { product_id: oops.id, qty: 2, production_date: DAY } });

  await openCatalog(page, 'Products');
  await page.getByRole('button', { name: 'Delete Kenya Kahawa Tamu 12oz oops' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete product?' });
  await expect(dialog).toContainText('Deleting will impact reporting.');
  await expect(dialog).toContainText('1 order on 1 roast day');
  const remove = dialog.getByRole('button', { name: 'Delete product' });
  await expect(remove).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await remove.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete Kenya Kahawa Tamu 12oz oops' })).toHaveCount(0);

  const products = await (await api.get('/api/products')).json();
  expect(products.some((p: { id: string }) => p.id === oops.id)).toBe(false);
  expect(await (await api.get(`/api/orders?date=${DAY}`)).json()).toHaveLength(0);
  // Without the permanent flag DELETE still only archives.
  const keep = await (await api.post('/api/products', { data: { name: 'Kenya 5lb', group_id: group.id, lbs: 5, packaging_mode: 'untracked' } })).json();
  expect((await api.delete(`/api/products?id=${keep.id}`)).ok()).toBe(true);
  expect((await (await api.get('/api/products')).json()).find((p: { id: string }) => p.id === keep.id).active).toBe(false);
});

test('a roast group deletes with its products, and a bundle lineup blocks it', async ({ page }) => {
  const api = page.request;
  await login(api);
  const dupe = await (await api.post('/api/groups', { data: { label: 'Brazil Cerrado copy', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  await api.post('/api/products', { data: { name: 'Brazil copy 5lb', group_id: dupe.id, lbs: 5, packaging_mode: 'untracked' } });
  const used = await (await api.post('/api/groups', { data: { label: 'Ethiopia Guji', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const usedProduct = await (await api.post('/api/products', { data: { name: 'Ethiopia Guji 12oz', group_id: used.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  const bundle = await (await api.post('/api/bundles', { data: { name: 'Sampler', contents_mode: 'fixed', quantity_mode: 'packs' } })).json();
  await api.put('/api/bundles', { data: { id: bundle.id, components: [{ product_id: usedProduct.id, quantity: 1 }] } });

  await openCatalog(page, 'Roast Groups');
  await page.getByRole('button', { name: 'Delete Ethiopia Guji' }).click();
  const blocked = page.getByRole('alertdialog', { name: "Can't delete this roast group" });
  await expect(blocked).toContainText('Used in the bundle lineup for “Sampler”');
  await expect(blocked.getByRole('button', { name: 'Delete roast group' })).toHaveCount(0);
  await blocked.getByRole('button', { name: 'Cancel' }).click();
  expect((await api.delete(`/api/groups?id=${used.id}&permanent=true`)).status()).toBe(409);

  await page.getByRole('button', { name: 'Delete Brazil Cerrado copy' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete roast group?' });
  await expect(dialog).toContainText('1 product');
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete roast group' }).click();
  await expect(dialog).toHaveCount(0);
  const groups = await (await api.get('/api/groups')).json();
  expect(groups.some((g: { id: string }) => g.id === dupe.id)).toBe(false);
  expect((await (await api.get('/api/products')).json()).some((p: { name: string }) => p.name === 'Brazil copy 5lb')).toBe(false);

  // "Archive instead" archives without deleting.
  await page.getByRole('button', { name: 'Delete Ethiopia Guji' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive instead' }).click();
  await expect.poll(async () => (await (await api.get('/api/groups')).json()).find((g: { id: string }) => g.id === used.id)?.active).toBe(false);
});

test('adding a new product and group from an import makes one of each, however many times Add is clicked', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  // Slow the saves down to live-site speed so repeat clicks land mid-save.
  await page.route(/\/api\/(groups|products|aliases|orders\/import)/, async (route) => {
    if (route.request().method() !== 'GET') await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  await page.goto(`/planner?date=${DAY}`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Format:', { exact: true }).selectOption({ label: 'Shop' });
  await page.locator('input[type=file]').first().setInputFiles({ name: 'w.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Qty\nKenya Kahawa Tamu 12oz,2\nBrazil Cerrado 5lb,1') });
  await page.getByRole('button', { name: 'Preview Import', exact: true }).click();
  const row = page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' });
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption('__new__');
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption('untracked');
  const add = row.getByRole('button', { name: 'Create Group, Product & Alias' });
  await add.click();
  await expect(row.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await row.getByRole('button', { name: 'Saving…' }).click({ force: true }).catch(() => {});
  await expect(page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' })).toHaveCount(0, { timeout: 10000 });

  const groups = await (await api.get('/api/groups')).json();
  expect(groups.filter((g: { label: string }) => g.label.startsWith('Kenya Kahawa Tamu'))).toHaveLength(1);
  const products = await (await api.get('/api/products')).json();
  expect(products.filter((p: { name: string }) => p.name.startsWith('Kenya Kahawa Tamu'))).toHaveLength(1);
});
