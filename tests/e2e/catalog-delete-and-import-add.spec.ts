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
  const usedImpact = await (await api.get(`/api/catalog/delete-impact?group=${used.id}`)).json();
  expect((await api.delete(`/api/groups?id=${used.id}&permanent=true&expect=${usedImpact.fingerprint}`)).status()).toBe(409);
  // A permanent delete needs the fingerprint from an impact check.
  expect((await api.delete(`/api/groups?id=${used.id}&permanent=true`)).status()).toBe(400);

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
  // The box collapses as soon as Add is clicked, so there's nothing to click twice.
  await expect(row.locator('.add-form')).toHaveCount(0);
  await expect(row.getByRole('status')).toHaveText('Adding “Kenya Kahawa Tamu 12oz”…');
  await expect(row.getByRole('button', { name: /Create Group|Add Product/ })).toHaveCount(0);
  await expect(page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' })).toHaveCount(0, { timeout: 10000 });

  const groups = await (await api.get('/api/groups')).json();
  expect(groups.filter((g: { label: string }) => g.label.startsWith('Kenya Kahawa Tamu'))).toHaveLength(1);
  const products = await (await api.get('/api/products')).json();
  expect(products.filter((p: { name: string }) => p.name.startsWith('Kenya Kahawa Tamu'))).toHaveLength(1);
});

test('a lost alias request on import keeps the new product, and the retry links it without making another', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  let productPosts = 0;
  let aliasAttempts = 0;
  await page.route(/\/api\/products$/, async (route) => {
    if (route.request().method() === 'POST') productPosts++;
    await route.continue();
  });
  await page.route(/\/api\/aliases$/, async (route) => {
    if (route.request().method() === 'POST' && aliasAttempts++ === 0) return route.abort('connectionreset');
    await route.continue();
  });
  await page.goto(`/planner?date=${DAY}`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Format:', { exact: true }).selectOption({ label: 'Shop' });
  await page.locator('input[type=file]').first().setInputFiles({ name: 'w.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Qty\nKenya Kahawa Tamu 12oz,2') });
  await page.getByRole('button', { name: 'Preview Import', exact: true }).click();
  const row = page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' });
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption('__new__');
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption('untracked');
  await row.getByRole('button', { name: 'Create Group, Product & Alias' }).click();

  // The link failed, so the form comes back mapped onto the product just made.
  await expect(row.getByRole('alert')).toContainText('The connection dropped while linking');
  await expect(row.getByRole('button', { name: 'Create Alias' })).toBeVisible();
  await row.getByRole('button', { name: 'Create Alias' }).click();
  await expect(page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' })).toHaveCount(0);
  expect(productPosts).toBe(1);
  const groups = await (await api.get('/api/groups')).json();
  expect(groups.filter((g: { label: string }) => g.label.startsWith('Kenya Kahawa Tamu'))).toHaveLength(1);
});

test('a product swapped out of a lineup can be deleted; only current lineups block', async ({ page }) => {
  const api = page.request;
  await login(api);
  const group = await (await api.post('/api/groups', { data: { label: 'Colombia Huila', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const oops = await (await api.post('/api/products', { data: { name: 'Colombia Huila 12oz oops', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  const right = await (await api.post('/api/products', { data: { name: 'Colombia Huila 12oz', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  const bundle = await (await api.post('/api/bundles', { data: { name: 'Sampler', contents_mode: 'fixed', quantity_mode: 'packs' } })).json();
  expect((await api.put('/api/bundles', { data: { id: bundle.id, components: [{ product_id: oops.id, quantity: 1 }] } })).ok()).toBe(true);
  expect((await (await api.get(`/api/catalog/delete-impact?product=${oops.id}`)).json()).blocked).toContain('Sampler');
  // Replace it in the lineup before it was ever imported.
  const saved = (await (await api.get('/api/bundles')).json()).bundles.find((b: { id: string }) => b.id === bundle.id);
  expect((await api.put('/api/bundles', { data: { id: bundle.id, base_revision_id: saved.revisions[0].id, components: [{ product_id: right.id, quantity: 1 }] } })).ok()).toBe(true);

  await openCatalog(page, 'Products');
  await page.getByRole('button', { name: 'Delete Colombia Huila 12oz oops' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete product?' });
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete product' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await (await api.get('/api/products')).json()).some((p: { id: string }) => p.id === oops.id)).toBe(false);
  // The product still in the lineup stays protected.
  expect((await (await api.get(`/api/catalog/delete-impact?product=${right.id}`)).json()).blocked).toContain('Sampler');
});

test('anything added after the dialog opens stops the delete until it is confirmed again', async ({ page }) => {
  const api = page.request;
  await login(api);
  const group = await (await api.post('/api/groups', { data: { label: 'Guatemala copy', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Mexico copy 5lb', group_id: group.id, lbs: 5, packaging_mode: 'untracked' } })).json();

  // A group that looked empty gets a product and an order.
  await openCatalog(page, 'Roast Groups');
  await page.getByRole('button', { name: 'Delete Guatemala copy' }).click();
  let dialog = page.getByRole('alertdialog', { name: 'Delete roast group?' });
  await expect(dialog).toContainText('1 product');
  await expect(dialog).toContainText('No orders');
  const late = await (await api.post('/api/products', { data: { name: 'Guatemala copy 12oz', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  await api.post('/api/orders', { data: { product_id: late.id, qty: 4, production_date: DAY } });
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete roast group' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Something changed since this opened');
  await expect(dialog).toContainText('2 products');
  await expect(dialog).toContainText('1 order on 1 roast day');
  await expect(dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' })).not.toBeChecked();
  expect((await (await api.get('/api/groups')).json()).some((g: { id: string }) => g.id === group.id)).toBe(true);
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete roast group' }).click();
  await expect(dialog).toHaveCount(0);

  // A product that showed no orders gets one from an import before the click.
  const other = await (await api.post('/api/groups', { data: { label: 'Peru Cajamarca', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const peru = await (await api.post('/api/products', { data: { name: 'Peru Cajamarca 5lb', group_id: other.id, lbs: 5, packaging_mode: 'untracked' } })).json();
  await openCatalog(page, 'Products');
  await page.getByRole('button', { name: 'Delete Peru Cajamarca 5lb' }).click();
  dialog = page.getByRole('alertdialog', { name: 'Delete product?' });
  await expect(dialog).toContainText('No orders');
  await api.post('/api/orders', { data: { product_id: peru.id, qty: 1, production_date: DAY } });
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete product' }).click();
  await expect(dialog).toContainText('1 order on 1 roast day');
  await expect(dialog.getByRole('alert')).toContainText('Something changed');
  expect((await (await api.get(`/api/orders?date=${DAY}`)).json()).some((o: { product_id: string }) => o.product_id === peru.id)).toBe(true);
  void product;
});

test('a dropped connection never leaves the delete dialog stuck, and checks whether it went through', async ({ page }) => {
  const api = page.request;
  await login(api);
  const group = await (await api.post('/api/groups', { data: { label: 'Rwanda copy', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  await api.post('/api/products', { data: { name: 'Rwanda copy 5lb', group_id: group.id, lbs: 5, packaging_mode: 'untracked' } });
  await api.post('/api/products', { data: { name: 'Rwanda copy 12oz', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } });
  await openCatalog(page, 'Products');

  // Lost before it reached the server: nothing was deleted.
  await page.route(/\/api\/products\?id=.*permanent=true/, (route) => route.abort('connectionreset'), { times: 1 });
  await page.getByRole('button', { name: 'Delete Rwanda copy 5lb' }).click();
  let dialog = page.getByRole('alertdialog', { name: 'Delete product?' });
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete product' }).click();
  await expect(dialog.getByRole('alert')).toContainText('is still here, so nothing was deleted');
  await expect(dialog.getByRole('button', { name: 'Delete product' })).toHaveText('Delete product');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Deleted, but the answer was lost: the dialog finds it gone and closes.
  await page.route(/\/api\/products\?id=.*permanent=true/, async (route) => { await route.fetch(); await route.abort('connectionreset'); }, { times: 1 });
  await page.getByRole('button', { name: 'Delete Rwanda copy 12oz' }).click();
  dialog = page.getByRole('alertdialog', { name: 'Delete product?' });
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete product' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete Rwanda copy 12oz' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete Rwanda copy 5lb' })).toBeVisible();
});

test('a product imported in a bundle stays protected after it is swapped out of the lineup', async ({ page }) => {
  const api = page.request;
  await login(api);
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Bundle CSV', config: { productNameColumn: 'Name', quantityColumn: 'Qty', aggregate: true } } })).json();
  const group = await (await api.post('/api/groups', { data: { label: 'Burundi', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const mk = async (name: string) => (await api.post('/api/products', { data: { name, group_id: group.id, lbs: 0.25, packaging_mode: 'untracked' } })).json();
  const a = await mk('Burundi A 4oz'), b = await mk('Burundi B 4oz'), c = await mk('Burundi C 4oz');
  const bundle = await (await api.post('/api/bundles', { data: { name: 'Trio', contents_mode: 'fixed', quantity_mode: 'packs' } })).json();
  await api.put('/api/bundles', { data: { id: bundle.id, components: [{ product_id: a.id, quantity: 1 }, { product_id: b.id, quantity: 1 }] } });
  const input = { csvText: 'Name,Qty\nTrio,1', productionDate: DAY, formatId: format.id };
  const preview = await (await api.post('/api/orders/import', { data: input })).json();
  expect((await api.post('/api/orders/import', { data: { ...input, confirm: true, bundlePreviewToken: preview.bundlePreviewToken } })).ok()).toBe(true);
  // Swap A out after the import.
  const saved = (await (await api.get('/api/bundles')).json()).bundles.find((x: { id: string }) => x.id === bundle.id);
  expect((await api.put('/api/bundles', { data: { id: bundle.id, base_revision_id: saved.revisions[0].id, components: [{ product_id: c.id, quantity: 1 }, { product_id: b.id, quantity: 1 }] } })).ok()).toBe(true);

  const impact = await (await api.get(`/api/catalog/delete-impact?product=${a.id}`)).json();
  expect(impact.bundles).toEqual([]);
  expect(impact.blocked).toContain('imported as part of “Trio”');
  expect((await api.delete(`/api/products?id=${a.id}&permanent=true&expect=${impact.fingerprint}`)).status()).toBe(409);
  expect((await api.delete(`/api/groups?id=${group.id}&permanent=true&expect=${(await (await api.get(`/api/catalog/delete-impact?group=${group.id}`)).json()).fingerprint}`)).status()).toBe(409);
  const orders = await (await api.get(`/api/orders?date=${DAY}`)).json();
  expect(orders.filter((o: { product_id: string }) => o.product_id === a.id)).toHaveLength(1);

  await openCatalog(page, 'Products');
  await page.getByRole('button', { name: 'Delete Burundi A 4oz' }).click();
  const dialog = page.getByRole('alertdialog', { name: "Can't delete this product" });
  await expect(dialog).toContainText('Delete those bundle imports from their roast days first, or archive it instead.');
  await expect(dialog.getByRole('button', { name: 'Archive instead' })).toBeVisible();
});

test('moving or resizing an order after the dialog opens needs a fresh confirmation', async ({ page }) => {
  const api = page.request;
  await login(api);
  const group = await (await api.post('/api/groups', { data: { label: 'Honduras copy', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Honduras copy 5lb', group_id: group.id, lbs: 5, packaging_mode: 'untracked' } })).json();
  await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: DAY } });
  const second = await (await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: DAY } })).json();

  await openCatalog(page, 'Products');
  await page.getByRole('button', { name: 'Delete Honduras copy 5lb' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete product?' });
  await expect(dialog).toContainText('2 orders on 1 roast day');
  // Same orders, one moved to another day.
  expect((await api.put('/api/orders', { data: { id: second.id, product_id: product.id, qty: 1, production_date: '2026-12-30' } })).ok()).toBe(true);
  await dialog.getByRole('checkbox', { name: 'Delete, this was created by accident' }).check();
  await dialog.getByRole('button', { name: 'Delete product' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Something changed');
  await expect(dialog).toContainText('2 orders on 2 roast days');

  // A quantity change alone counts too.
  const before = await (await api.get(`/api/catalog/delete-impact?product=${product.id}`)).json();
  expect((await api.put('/api/orders', { data: { id: second.id, product_id: product.id, qty: 5, production_date: '2026-12-30' } })).ok()).toBe(true);
  expect((await api.delete(`/api/products?id=${product.id}&permanent=true&expect=${before.fingerprint}`)).status()).toBe(409);
  expect((await (await api.get('/api/products')).json()).some((p: { id: string }) => p.id === product.id)).toBe(true);
});

async function previewKenya(page: Page) {
  await page.goto(`/planner?date=${DAY}`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Format:', { exact: true }).selectOption({ label: 'Shop' });
  await page.locator('input[type=file]').first().setInputFiles({ name: 'w.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Qty\nKenya Kahawa Tamu 12oz,2') });
  await page.getByRole('button', { name: 'Preview Import', exact: true }).click();
  return page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' });
}

test('a lost answer to the new group request never makes a second group', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  let groupPosts = 0;
  // The first group POST commits, then its answer is dropped.
  await page.route(/\/api\/groups$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (groupPosts++ === 0) { await route.fetch(); return route.abort('connectionreset'); }
    await route.continue();
  });
  const row = await previewKenya(page);
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption('__new__');
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption('untracked');
  await row.getByRole('button', { name: 'Create Group, Product & Alias' }).click();
  await expect(row.getByRole('alert')).toContainText('The connection dropped while saving the group');
  await row.getByRole('button', { name: 'Create Group, Product & Alias' }).click();
  await expect(page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' })).toHaveCount(0);
  expect(groupPosts).toBe(2);
  const groups = await (await api.get('/api/groups')).json();
  expect(groups.filter((g: { label: string }) => g.label.startsWith('Kenya Kahawa Tamu'))).toHaveLength(1);
});

test('a product name that already exists is shown and only used once the roaster picks it', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  const group = await (await api.post('/api/groups', { data: { label: 'Kenya Kahawa Tamu', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  // Same name, different weight: it must not be linked silently.
  const existing = await (await api.post('/api/products', { data: { name: 'Kenya Kahawa Tamu - 12oz', group_id: group.id, lbs: 5, packaging_mode: 'untracked' } })).json();
  const row = await previewKenya(page);
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption(group.id);
  await row.getByLabel('Product Name:').fill('Kenya Kahawa Tamu - 12oz');
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption('untracked');
  await row.getByRole('button', { name: /Create Product/ }).click();

  const conflict = row.getByRole('group', { name: 'Existing product Kenya Kahawa Tamu - 12oz' });
  await expect(conflict).toContainText('5.00 lb');
  await expect(row.getByRole('alert')).toContainText('already exists');
  expect(await (await api.get('/api/aliases')).json()).toHaveLength(0);
  await conflict.getByRole('button', { name: 'Use Kenya Kahawa Tamu - 12oz for “Kenya Kahawa Tamu 12oz”' }).click();
  await row.getByRole('button', { name: 'Create Alias' }).click();
  await expect(page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' })).toHaveCount(0);
  const aliases = await (await api.get('/api/aliases')).json();
  expect(aliases.map((x: { product_id: string }) => x.product_id)).toEqual([existing.id]);
  expect((await (await api.get('/api/products')).json()).filter((p: { name: string }) => p.name.startsWith('Kenya'))).toHaveLength(1);
});

test('a retry with edits after a lost answer shows what was saved and lets the roaster choose', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  let productPosts = 0;
  let groupPosts = 0;
  let groupPuts = 0;
  // Both first saves commit and lose their answers. The first group update
  // never reaches the server.
  await page.route(/\/api\/products$/, async (route) => {
    if (route.request().method() === 'POST' && productPosts++ === 0) { await route.fetch(); return route.abort('connectionreset'); }
    await route.continue();
  });
  await page.route(/\/api\/groups$/, async (route) => {
    if (route.request().method() === 'POST' && groupPosts++ === 0) { await route.fetch(); return route.abort('connectionreset'); }
    if (route.request().method() === 'PUT' && groupPuts++ === 0) return route.abort('connectionreset');
    await route.continue();
  });
  const row = await previewKenya(page);
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption('__new__');
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption('untracked');
  await row.getByRole('button', { name: 'Create Group, Product & Alias' }).click();
  await expect(row.getByRole('alert')).toContainText('saving the group');

  // Edit the roast loss, retry: the saved group differs, so nothing goes on silently.
  await row.getByLabel('Roast Loss %:').fill('18');
  await row.getByRole('button', { name: 'Create Group, Product & Alias' }).click();
  const savedGroup = row.getByRole('group', { name: 'Already saved group' });
  // Only what changed is listed.
  await expect(savedGroup.getByRole('row', { name: 'Roast loss 15% 18%' })).toBeVisible();
  await expect(savedGroup.getByRole('rowheader')).toHaveText(['Roast loss']);
  await savedGroup.getByRole('button', { name: 'Save my changes' }).click();
  // That update was dropped: the line says so and keeps the choice.
  await expect(row.getByRole('alert')).toContainText('The connection dropped while saving your changes to the group');
  await savedGroup.getByRole('button', { name: 'Save my changes' }).click();

  // Then the product save loses its answer. Change the weight and retry.
  await expect(row.getByRole('alert')).toContainText('saving the product');
  await row.getByLabel(/^Weight/).fill('5');
  await row.getByRole('button', { name: /Create Product/ }).click();
  const savedProduct = row.getByRole('group', { name: 'Already saved product' });
  await expect(savedProduct.getByRole('row', { name: 'Weight 0.75 lb 5.00 lb' })).toBeVisible();
  await expect(savedProduct.getByRole('rowheader')).toHaveText(['Weight']);
  await savedProduct.getByRole('button', { name: 'Keep what was saved' }).click();
  await expect(page.locator('.unmatched-product').filter({ hasText: 'Kenya Kahawa Tamu 12oz' })).toHaveCount(0);

  const groups = (await (await api.get('/api/groups')).json()).filter((g: { label: string }) => g.label.startsWith('Kenya Kahawa Tamu'));
  expect(groups).toHaveLength(1);
  expect(Number(groups[0].roast_loss_pct)).toBe(18);
  expect(groupPuts).toBe(2);
  const products = (await (await api.get('/api/products')).json()).filter((p: { name: string }) => p.name.startsWith('Kenya'));
  expect(products).toHaveLength(1);
  expect(Number(products[0].lbs)).toBeCloseTo(0.75, 6);
});

test('an archived product with the same name can be seen but not used, and no alias is made', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  const group = await (await api.post('/api/groups', { data: { label: 'Kenya Kahawa Tamu', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const archived = await (await api.post('/api/products', { data: { name: 'Kenya Kahawa Tamu - 12oz', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  expect((await api.delete(`/api/products?id=${archived.id}`)).ok()).toBe(true);

  const row = await previewKenya(page);
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption(group.id);
  await row.getByLabel('Product Name:').fill('Kenya Kahawa Tamu - 12oz');
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption('untracked');
  await row.getByRole('button', { name: /Create Product/ }).click();
  const conflict = row.getByRole('group', { name: 'Existing product Kenya Kahawa Tamu - 12oz' });
  await expect(conflict).toContainText('Archived');
  await expect(conflict).toContainText('Restore it in Catalog under Archived');
  await expect(conflict.getByRole('button', { name: /^Use / })).toBeDisabled();
  expect(await (await api.get('/api/aliases')).json()).toHaveLength(0);
  // The server refuses it too.
  expect((await api.post('/api/aliases', { data: { alias_name: 'Kenya Kahawa Tamu 12oz', product_id: archived.id } })).status()).toBe(409);
  expect(await (await api.get('/api/aliases')).json()).toHaveLength(0);
});

test('the saved-versus-now comparison names the packaging and the roast group when those are what changed', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  const kenya = await (await api.post('/api/groups', { data: { label: 'Kenya Kahawa Tamu', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  await api.post('/api/groups', { data: { label: 'Kenya Peaberry', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } });
  await api.post('/api/packaging', { data: { label: 'Kraft 12oz', size_value: 12, size_unit: 'oz', on_hand_count: 50 } });
  await api.post('/api/packaging', { data: { label: 'White 12oz', size_value: 12, size_unit: 'oz', on_hand_count: 50 } });
  const otherKenya = await (await api.post('/api/groups', { data: { label: 'Kenya Kahawa Tamu', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 18 } })).json();
  let productPosts = 0;
  await page.route(/\/api\/products$/, async (route) => {
    if (route.request().method() === 'POST' && productPosts++ === 0) { await route.fetch(); return route.abort('connectionreset'); }
    await route.continue();
  });
  const row = await previewKenya(page);
  await row.getByRole('button', { name: 'Add Product' }).click();
  await row.locator('select.group-select').selectOption(kenya.id);
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption({ label: 'Kraft 12oz' });
  await row.getByRole('button', { name: /Create Product/ }).click();
  await expect(row.getByRole('alert')).toContainText('saving the product');
  // A different group with the same label must still show up as a change.
  await row.locator('select.group-select').selectOption(otherKenya.id);
  await row.getByRole('button', { name: /Create Product/ }).click();
  const groupRow = row.getByRole('row', { name: /^Roast group/ });
  await expect(groupRow.getByRole('cell')).toHaveText([
    `Kenya Kahawa Tamu (${kenya.id})`, `Kenya Kahawa Tamu (${otherKenya.id})`
  ]);

  // Same name and weight: only the bag and the group differ.
  await row.getByRole('combobox', { name: 'Packaging' }).selectOption({ label: 'White 12oz' });
  await row.locator('select.group-select').selectOption({ label: 'Kenya Peaberry' });
  await row.getByRole('button', { name: /Create Product/ }).click();
  const saved = row.getByRole('group', { name: 'Already saved product' });
  await expect(saved.getByRole('row', { name: 'Packaging Kraft 12oz White 12oz' })).toBeVisible();
  await expect(saved.getByRole('row', { name: 'Roast group Kenya Kahawa Tamu Kenya Peaberry' })).toBeVisible();
  await expect(saved.getByRole('rowheader')).toHaveText(['Roast group', 'Packaging']);
});
