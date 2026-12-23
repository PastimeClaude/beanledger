import { test, expect, TEST_USER, createBundle } from './fixtures';
import type { APIRequestContext } from '@playwright/test';

async function login(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
}

async function origin(api: APIRequestContext, label: string) {
  const group = await (await api.post('/api/groups', { data: { label, batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const product = await (await api.post('/api/products', { data: { name: `${label} 12oz`, group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  return { group, product };
}

async function openBundles(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: 'Bundles', exact: true }).click();
}

test('a new bags bundle starts with the bag count picked, 1 by default, and holds at most 5', async ({ page }) => {
  await login(page.request);
  await openBundles(page);
  await page.getByRole('button', { name: '+ New bundle', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New bundle' });
  await expect(dialog.getByRole('group', { name: 'Bags per order' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '1 bag', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Close' }).click();

  await createBundle(page, { name: 'One bag club', slots: 1 });
  await expect(page.locator('.slot')).toHaveCount(1);

  await createBundle(page, { name: 'Four bag club', slots: 4 });
  await expect(page.locator('.slot')).toHaveCount(4);
  await page.getByRole('button', { name: '+ Add slot' }).click();
  await expect(page.locator('.slot')).toHaveCount(5);
  await expect(page.getByRole('button', { name: '+ Add slot' })).toBeDisabled();

  const saved = (await (await page.request.get('/api/bundles')).json()).bundles;
  expect(saved.find((b: { name: string }) => b.name === 'Four bag club').slot_count).toBe(4);
  // The API holds the same line: no more than 5 slots, in the setting or a lineup.
  const four = saved.find((b: { name: string }) => b.name === 'Four bag club');
  expect((await page.request.put('/api/bundles', { data: { id: four.id, slot_count: 6 } })).status()).toBe(400);

  // Packs bundles get the picker too, labelled for packs.
  await page.getByRole('button', { name: '+ New bundle', exact: true }).first().click();
  await dialog.getByRole('button', { name: 'Packs', exact: true }).click();
  await expect(dialog.getByRole('group', { name: 'Coffees per pack' })).toBeVisible();
});

test('the bundle name is separate from the order line name imports match on', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const kenya = await origin(api, 'Kenya');
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } })).json();
  const bundle = await (await api.post('/api/bundles', { data: { name: 'Pastime Subscription', order_line_name: 'Coffee Subscription - 2 Week', contents_mode: 'fixed', quantity_mode: 'bags', slot_count: 1 } })).json();
  expect(bundle.slot_count).toBe(1);
  expect((await api.put('/api/bundles', { data: { id: bundle.id, components: [{ product_id: kenya.product.id, quantity: 1 }] } })).status()).toBe(200);

  // Taken names are refused on each field.
  expect((await api.post('/api/bundles', { data: { name: 'pastime subscription ', order_line_name: 'Other', contents_mode: 'fixed', quantity_mode: 'bags' } })).status()).toBe(409);
  expect((await api.post('/api/bundles', { data: { name: 'Other', order_line_name: ' coffee subscription - 2 week', contents_mode: 'fixed', quantity_mode: 'bags' } })).status()).toBe(409);

  const date = '2026-12-22';
  const input = { csvText: 'Name,Qty\nCoffee Subscription - 2 Week,1\nPastime Subscription,1', productionDate: date, formatId: format.id };
  const preview = await (await api.post('/api/orders/import', { data: input })).json();
  expect(preview.bundleLines).toHaveLength(1);
  expect(preview.bundleLines[0]).toMatchObject({ name: 'Pastime Subscription', source_name: 'Coffee Subscription - 2 Week' });
  // The display name alone no longer matches.
  expect(preview.unmatched).toBe(1);
  expect(preview.matches.find((m: { productName: string; matchedProduct?: unknown }) => m.productName === 'Pastime Subscription').matchedProduct).toBeFalsy();

  await openBundles(page);
  await page.getByRole('button', { name: /^Pastime Subscription/ }).click();
  await expect(page.getByText('matches order line “Coffee Subscription - 2 Week”')).toBeVisible();
  await page.getByRole('button', { name: 'Edit bundle', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit bundle' });
  await expect(dialog.getByLabel('Bundle name')).toHaveValue('Pastime Subscription');
  await dialog.getByLabel('Order line name').fill('Coffee Subscription');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('matches order line “Coffee Subscription”')).toBeVisible();

  // The only bundle in the original preview no longer matches the CSV.
  const stale = await api.post('/api/orders/import', {
    data: { ...input, confirm: true, bundlePreviewToken: preview.bundlePreviewToken }
  });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error).toContain('Preview again');
  expect((await (await api.get(`/api/imports?date=${date}`)).json()).imports).toEqual([]);
  expect(await (await api.get(`/api/orders?date=${date}`)).json()).toEqual([]);
});

test('archiving a group archives its products, restoring brings them back, and the roast plan drops it', async ({ page }) => {
  const api = page.request;
  await login(api);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const danche = await origin(api, 'Habtamu Danche');
  const kiamugumo = await origin(api, 'Kiamugumo AA');
  const kenya = await origin(api, 'Kenya Kahawa Tamu');
  // A product archived on its own stays archived when the group comes back.
  const extra = await (await api.post('/api/products', { data: { name: 'Habtamu Danche 5lb', group_id: danche.group.id, lbs: 5, packaging_mode: 'untracked' } })).json();
  expect((await api.delete(`/api/products?id=${extra.id}`)).ok()).toBe(true);

  const date = '2026-12-22';
  await api.post('/api/orders', { data: { product_id: kenya.product.id, qty: 2, production_date: date } });
  await api.post('/api/orders', { data: { product_id: kiamugumo.product.id, qty: 1, production_date: date } });
  await api.post('/api/leftovers', { data: { group_id: danche.group.id, lbs: 12 } });

  // Archive through the edit path (PUT) and through the archive button (DELETE).
  expect((await api.put('/api/groups', { data: { ...danche.group, active: false } })).ok()).toBe(true);
  expect((await api.delete(`/api/groups?id=${kiamugumo.group.id}`)).ok()).toBe(true);
  const products = await (await api.get('/api/products')).json();
  const byId = (id: string) => products.find((p: { id: string }) => p.id === id);
  expect(byId(danche.product.id).active).toBe(false);
  expect(byId(kiamugumo.product.id).active).toBe(false);

  // An archived group cannot acquire active products via restore, reassignment or creation.
  const restore = await api.put('/api/products', { data: { ...byId(danche.product.id), active: true } });
  expect(restore.status()).toBe(409);
  expect((await restore.json()).error).toContain('Restore the roast group');
  const move = await api.put('/api/products', { data: { ...kenya.product, group_id: danche.group.id } });
  expect(move.status()).toBe(409);
  const create = await api.post('/api/products', { data: { name: 'New bag', group_id: danche.group.id, lbs: 1, packaging_mode: 'untracked' } });
  expect(create.status()).toBe(409);

  await api.post('/api/production-days', { data: { production_date: date, status: 'active' } });
  await page.goto(`/planner?date=${date}`);
  await page.waitForLoadState('networkidle');
  const plan = page.getByRole('region', { name: 'Roast plan' });
  await expect(plan.getByRole('rowheader', { name: /Kenya Kahawa Tamu/ })).toBeVisible();
  // Archived with 12 lb leftover: gone.
  await expect(plan.getByRole('rowheader', { name: /Habtamu Danche/ })).toHaveCount(0);
  // Archived but an order on this day still points at it: shown and flagged.
  await expect(plan.getByRole('rowheader', { name: /Kiamugumo AA/ })).toContainText('Archived group');

  expect((await api.put('/api/groups', { data: { ...danche.group, active: true } })).ok()).toBe(true);
  const after = await (await api.get('/api/products')).json();
  expect(after.find((p: { id: string }) => p.id === danche.product.id).active).toBe(true);
  expect(after.find((p: { id: string }) => p.id === extra.id).active).toBe(false);
});

test('packaging stays in size then name order, whatever the counts', async ({ page }) => {
  const api = page.request;
  await login(api);
  const made: Record<string, string> = {};
  for (const [label, size, count] of [['Zebra kraft', 12, 5], ['Apple white', 12, 900], ['Mango tin', 5, 40], ['banana black', 12, 1]] as const) {
    const res = await api.post('/api/packaging', { data: { label, size_value: size, size_unit: 'oz', on_hand_count: count } });
    made[label] = (await res.json()).id;
  }
  const order = async () => ((await (await api.get('/api/packaging')).json()).packaging as { label: string }[]).map(p => p.label);
  const expected = ['Mango tin', 'Apple white', 'banana black', 'Zebra kraft'];
  expect(await order()).toEqual(expected);
  for (const [label, count] of [['Zebra kraft', 3000], ['Apple white', 0], ['banana black', 50]] as const) {
    await api.put('/api/packaging', { data: { id: made[label], label, on_hand_count: count } });
    expect(await order()).toEqual(expected);
  }
});
