import { test, expect, TEST_USER } from './fixtures';

async function login(page: import('@playwright/test').Page) {
  const res = await page.request.post('/api/auth/login', {
    data: { username: TEST_USER.username, password: TEST_USER.password }
  });
  expect(res.status()).toBe(200);
}

test('groups API validates blend components', async ({ page }) => {
  await login(page);
  const base = { label: 'Bad Blend', batch_type: 'standard', roast_loss_pct: 15, type: 'blend' };

  const short = await page.request.post('/api/groups', {
    data: { ...base, blend_method: 'post', components: [{ name: 'Brazil', pct: 60 }, { name: 'Colombia', pct: 30 }] }
  });
  expect(short.status()).toBe(400);
  expect((await short.json()).error).toMatch(/100%/);

  const empty = await page.request.post('/api/groups', { data: { ...base, blend_method: 'post', components: [] } });
  expect(empty.status()).toBe(400);

  const six = Array.from({ length: 6 }, (_, i) => ({ name: `C${i}`, pct: 100 / 6 }));
  expect((await page.request.post('/api/groups', { data: { ...base, blend_method: 'pre', components: six } })).status()).toBe(400);

  // Older clients that send no blend_method still get a pre-roast blend.
  const legacy = await page.request.post('/api/groups', { data: { ...base, label: 'Legacy Blend', components: [] } });
  expect(legacy.status()).toBe(201);
  expect((await legacy.json()).blend_method).toBe('pre');
});

test('post-roast blend: component leftovers, pick list branches and the day snapshot', async ({ page }) => {
  await login(page);
  const stamp = Date.now();
  const date = '2026-11-10';
  await page.request.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });

  const created = await page.request.post('/api/groups', {
    data: {
      id: `wood_${stamp}`, label: 'Woodlawn Blend', batch_type: 'standard', roast_loss_pct: 15,
      type: 'blend', blend_method: 'post', active: true,
      components: [
        { name: 'Brazil Cerrado', pct: 50 },
        { name: 'Colombia Huila', pct: 30 },
        { name: 'Ethiopia Guji', pct: 20, loss_pct: 14 }
      ]
    }
  });
  expect(created.status()).toBe(201);
  const group = await created.json();
  expect(group.blend_method).toBe('post');
  const [brazil, colombia, ethiopia] = group.components;
  expect(brazil.id).toBeTruthy();

  const product = await (await page.request.post('/api/products', {
    data: { name: `Woodlawn 5 lb ${stamp}`, lbs: 5, group_id: group.id, active: true }
  })).json();
  await page.request.post('/api/orders', { data: { product_id: product.id, qty: 12, production_date: date } });

  // Blended leftover plus two component leftovers.
  expect((await page.request.post('/api/leftovers', { data: { group_id: group.id, lbs: 4 } })).status()).toBe(200);
  expect((await page.request.post('/api/leftovers', { data: { group_id: group.id, component_id: brazil.id, lbs: 3 } })).status()).toBe(200);
  expect((await page.request.post('/api/leftovers', { data: { group_id: group.id, component_id: ethiopia.id, lbs: 1.5 } })).status()).toBe(200);
  // A component id from nowhere is refused.
  expect((await page.request.post('/api/leftovers', { data: { group_id: group.id, component_id: 'nope', lbs: 1 } })).status()).toBe(400);

  const leftovers = await (await page.request.get(`/api/leftovers?date=${date}`)).json();
  expect(leftovers).toEqual(expect.arrayContaining([
    { group_id: group.id, lbs: 4, tenant_id: expect.any(String) },
    { group_id: group.id, component_id: brazil.id, lbs: 3, tenant_id: expect.any(String) }
  ]));

  await page.goto(`/planner?date=${date}`);
  await expect(page.getByRole('rowheader', { name: /Brazil Cerrado/ })).toBeVisible();
  await page.getByRole('button', { name: 'Pick list' }).click();
  const blend = page.locator('.post-blend[data-group="Woodlawn Blend"]');
  await expect(blend).toContainText('56.00 lb to blend');
  await expect(blend.locator('.post-blend-head .batch-amount b')).toHaveText('4');
  await expect(blend.locator('.branch-row:not(.branch-labels)')).toHaveCount(3);
  await expect(blend.locator('.mix-total')).toContainText('56.00 lb');
  await expect(blend.locator('.mix-total')).toContainText('4.50 lb');

  // Finishing the day: a component with no confirmed amount carries its
  // prediction (Colombia: 17.0 roasted − 16.8 used); a confirmed amount wins,
  // the same as for groups.
  await page.request.post('/api/production-days', { data: { production_date: date, status: 'active' } });
  expect((await page.request.patch(`/api/production-days/${date}`, { data: { status: 'completed' } })).status()).toBe(200);
  const next = await (await page.request.get('/api/leftovers?date=2026-11-11')).json();
  const find = (id: string) => next.find((r: { component_id?: string }) => r.component_id === id);
  expect(find(colombia.id).lbs).toBeCloseTo(0.2, 5);
  // 3 lb opening plus 34 roasted minus 28 used.
  expect(find(brazil.id).lbs).toBeCloseTo(9, 5);
});

test('roast group form builds a post-roast blend', async ({ page }) => {
  await login(page);
  await page.goto('/planner?date=2026-11-12');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Catalog/ }).click();
  await page.getByRole('button', { name: /^Roast Groups/ }).click();
  await page.getByRole('button', { name: '+ Add Roast Group', exact: true }).click();
  await page.getByLabel('Roast group name').fill('Form Post Blend');
  await page.getByPlaceholder('e.g., 15', { exact: true }).fill('15');
  await page.getByRole('button', { name: /Post-roast/ }).click();
  const create = page.locator('.form-modal').getByRole('button', { name: 'Create', exact: true });

  await page.getByLabel('Component 1 coffee name').fill('Brazil Cerrado');
  await page.getByLabel('Component 1 blend percent').fill('60');
  await page.getByRole('button', { name: '+ Add component' }).click();
  await page.getByLabel('Component 2 coffee name').fill('Ethiopia Guji');
  await page.getByLabel('Component 2 blend percent').fill('30');
  await expect(page.locator('.component-total')).toContainText('needs 100%');
  await expect(create).toBeDisabled();

  await page.getByLabel('Component 2 blend percent').fill('40');
  await page.getByLabel('Component 2 roast loss percent').fill('14');
  await expect(page.locator('.component-total')).toContainText('100%');
  await create.click();
  await expect(page.getByRole('row').filter({ hasText: 'Form Post Blend' }).filter({ hasText: 'blend · post-roast' })).toBeVisible();
});
