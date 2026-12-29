import { test, expect, TEST_USER, signupTenant, pickProduct, createBundle } from './fixtures';
import type { APIRequestContext } from '@playwright/test';

const WARNING = 'Are you sure you want to delete this bundle? Deleting will remove the bundle from any historical reporting data. To maintain this bundle in historical reporting choose archive instead.';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const products = [];
  for (const name of ['Ethiopia', 'Colombia', 'Kenya']) {
    const group = await (await api.post('/api/groups', { data: { label: name, batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
    products.push(await (await api.post('/api/products', { data: { name: `${name} 100g`, group_id: group.id, lbs: 100 / 453.59237, packaging_mode: 'untracked' } })).json());
  }
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Bundles CSV', config: { productNameColumn: 'Name', quantityColumn: 'Qty', aggregate: true } } })).json();
  const calendar = await (await api.get('/api/bundles')).json();
  return { products, format, calendar };
}

async function importBundle(api: APIRequestContext, name: string, date: string, formatId: string) {
  const input = { csvText: `Name,Qty\n${name},2`, productionDate: date, formatId };
  const preview = await (await api.post('/api/orders/import', { data: input })).json();
  const done = await api.post('/api/orders/import', { data: { ...input, confirm: true, bundlePreviewToken: preview.bundlePreviewToken } });
  expect(done.ok(), await done.text()).toBe(true);
}

test('delete is allowed only for bundles that were never imported', async ({ page, baseURL }) => {
  const api = page.request;
  const { products: p, format, calendar } = await setup(api);
  const used = await (await api.post('/api/bundles', { data: { name: 'Used sub', contents_mode: 'rotating', quantity_mode: 'bags' } })).json();
  await api.put('/api/bundles', { data: { id: used.id, cycle_start: calendar.current, base_revision_id: null, components: p.map((x) => ({ product_id: x.id, quantity: 1 })) } });
  await importBundle(api, 'Used sub', calendar.current, format.id);
  const blocked = await api.delete(`/api/bundles?id=${used.id}`);
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).imported_lines).toBe(1);

  const fresh = await (await api.post('/api/bundles', { data: { name: 'Never used', contents_mode: 'fixed', quantity_mode: 'packs' } })).json();
  await api.put('/api/bundles', { data: { id: fresh.id, cycle_start: null, base_revision_id: null, components: [{ product_id: p[0].id, quantity: 1 }] } });
  const other = await signupTenant(baseURL!, 'otherdelete');
  expect((await other.delete(`/api/bundles?id=${fresh.id}`)).status()).toBe(404);
  await other.dispose();
  expect((await api.delete(`/api/bundles?id=${fresh.id}`)).ok()).toBe(true);
  const names = (await (await api.get('/api/bundles')).json()).bundles.map((b: { name: string }) => b.name);
  expect(names).toEqual(['Used sub']);
});

test('archived bundles move to their own folder and the delete popup explains itself', async ({ page }, info) => {
  const { products: p, format, calendar } = await setup(page.request);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: 'Bundles', exact: true }).click();

  // A new bundle with nothing imported: the warning offers delete.
  await createBundle(page, { name: 'Holiday Sampler', fixed: true, packs: true });
  await page.getByRole('button', { name: 'Delete bundle', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete bundle?' });
  await expect(confirm).toContainText(WARNING);
  await expect(confirm).toContainText('Never imported onto a roast day');
  await page.screenshot({ path: info.outputPath('bundle-delete-confirm.png') });
  await confirm.getByRole('button', { name: 'Delete bundle', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Holiday Sampler deleted');
  await expect(page.getByRole('button', { name: /Holiday Sampler/ })).toHaveCount(0);

  // An imported bundle: delete is blocked, archive is offered.
  await createBundle(page, { name: 'Origin sub', start: calendar.current });
  for (let i = 0; i < 3; i++) await pickProduct(page, `Slot ${i + 1}`, p[i]);
  await page.getByRole('button', { name: 'Save contents', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Contents saved');
  // The lineup above is for the cycle that contains today, which on a two-week
  // schedule can start after calendar.current, so import for today.
  await importBundle(page.request, 'Origin sub', calendar.today, format.id);
  await page.getByRole('button', { name: 'Delete bundle', exact: true }).click();
  const blocked = page.getByRole('alertdialog', { name: "Can't delete this bundle" });
  await expect(blocked).toContainText('1 imported order line');
  await expect(blocked.getByRole('button', { name: 'Delete bundle', exact: true })).toHaveCount(0);
  await blocked.getByRole('button', { name: 'Archive bundle', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Origin sub archived');

  // Gone from Active, waiting under Archived.
  await expect(page.locator('.bundle-card', { hasText: 'Origin sub' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Archived (1)', exact: true }).click();
  await expect(page.locator('.bundle-card', { hasText: 'Origin sub' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Restore bundle', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('bundle-archived-folder.png') });

  // Its order lines are flagged on the roast day.
  const orders = await (await page.request.get(`/api/orders?date=${calendar.today}`)).json();
  expect(orders.every((o: { bundle_archived: boolean }) => o.bundle_archived === true)).toBe(true);
  await page.goto(`/planner?date=${calendar.today}`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.archived-flag')).toContainText('came from Origin sub, which is archived');
  await expect(page.locator('.flag-tag.outline').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('archived-bundle-flag.png'), fullPage: true });

  // Restoring clears the flag.
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: 'Bundles', exact: true }).click();
  await page.getByRole('button', { name: 'Archived (1)', exact: true }).click();
  await page.getByRole('button', { name: 'Restore bundle', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('restored to Active');
  const after = await (await page.request.get(`/api/orders?date=${calendar.today}`)).json();
  expect(after.every((o: { bundle_archived: boolean }) => o.bundle_archived === false)).toBe(true);
});
