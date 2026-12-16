import { test, expect, TEST_USER } from './fixtures';

test('a product can weigh 0, and it adds nothing to the roast', async ({ page }) => {
  expect((await page.request.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  const api = page.request;
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Kenya', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  expect((await api.post('/api/products', { data: { name: 'Bad', lbs: -1, group_id: group.id, packaging_mode: 'untracked' } })).status()).toBe(400);

  await page.goto('/planner?date=2026-12-10');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: '+ Add Product', exact: true }).click();
  const form = page.locator('.form-modal');
  await form.getByPlaceholder('e.g., Woodlawn Blend - 10oz').fill('Gift card');
  const create = form.getByRole('button', { name: 'Create', exact: true });
  await form.getByLabel('Packaging', { exact: true }).selectOption('untracked');
  await form.locator('select').last().selectOption(group.id);
  // An empty weight still blocks saving; 0 does not.
  await expect(create).toBeDisabled();
  await form.getByPlaceholder('e.g., 0.625').fill('0');
  await expect(create).toBeEnabled();
  await create.click();
  await expect(form).toHaveCount(0);
  const product = (await (await api.get('/api/products')).json()).find((p: { name: string }) => p.name === 'Gift card');
  expect(product.lbs).toBe(0);

  // Editing keeps 0 and saves it again.
  expect((await api.put('/api/products', { data: { ...product, lbs: 0 } })).status()).toBe(200);
  await api.post('/api/orders', { data: { product_id: product.id, qty: 5, production_date: '2026-12-10' } });
  const orders = await (await api.get('/api/orders?date=2026-12-10')).json();
  expect(orders).toHaveLength(1);
});
