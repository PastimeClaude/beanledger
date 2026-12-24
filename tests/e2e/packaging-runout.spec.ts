import { test, expect, TEST_USER } from './fixtures';

test('packaging shows weeks left and a runout date, red under the low stock warning', async ({ page }, info) => {
  expect((await page.request.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  const api = page.request;
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Kenya', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const bag = await (await api.post('/api/packaging', { data: { label: 'Kraft retail', size_value: 12, size_unit: 'oz', on_hand_count: 100 } })).json();
  const idle = await (await api.post('/api/packaging', { data: { label: 'Sample tin', size_value: 2, size_unit: 'oz', on_hand_count: 300 } })).json();
  const empty = await (await api.post('/api/packaging', { data: { label: 'Empty new bag', size_value: 5, size_unit: 'oz', on_hand_count: 0 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Kenya 12oz', lbs: 0.75, group_id: group.id, packaging_mode: 'tracked', packaging_type_id: bag.id } })).json();

  // Two completed roast days a week apart, 8 bags each.
  for (const date of ['2026-11-17', '2026-11-24']) {
    await api.post('/api/orders', { data: { product_id: product.id, qty: 8, production_date: date } });
    await api.post('/api/production-days', { data: { production_date: date, status: 'active' } });
    expect((await api.patch(`/api/production-days/${date}`, { data: { status: 'completed' } })).status()).toBe(200);
  }
  // An open day still to roast comes off first.
  await api.post('/api/orders', { data: { product_id: product.id, qty: 4, production_date: '2026-12-01' } });

  const report = await (await api.get('/api/packaging?date=2026-12-01&today=2026-11-30')).json();
  expect(report.packaging, JSON.stringify(report)).toBeTruthy();
  const kraft = report.packaging.find((p: { id: string }) => p.id === bag.id);
  // 16 bags over 2 weeks of history = 8 a week. 84 on hand − 4 ordered = 80 → 10 weeks.
  expect([kraft.weekly_use, kraft.weeks_left, kraft.runout_date]).toEqual([8, 10, '2027-02-08']);
  const tin = report.packaging.find((p: { id: string }) => p.id === idle.id);
  expect([tin.weeks_left, tin.runout_date]).toEqual([null, null]);
  const emptyForecast = report.packaging.find((p: { id: string }) => p.id === empty.id);
  expect([emptyForecast.weekly_use, emptyForecast.weeks_left, emptyForecast.runout_date]).toEqual([null, 0, '2026-11-30']);
  expect(report.low_stock_weeks).toBe(2);

  expect((await api.patch('/api/packaging', { data: { low_stock_weeks: 60 } })).status()).toBe(400);

  // Match the API forecast date in the browser's local time, including Reports.
  await page.clock.setFixedTime(new Date(2026, 10, 30, 12));
  await page.goto('/planner?date=2026-12-01');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /^Packaging/ }).click();
  const warning = page.getByLabel('Low stock warning');
  await expect(warning).toHaveValue('2');
  await expect(page.locator('tr', { hasText: 'Empty new bag' }).locator('td.weeks-left')).toHaveClass(/short/);
  await expect(page.locator('.low-stock-note')).toContainText('Empty new bag');
  const row = page.locator('tr', { hasText: 'Kraft retail' });
  await expect(row.locator('td.weeks-left')).not.toHaveClass(/short/);
  await expect(page.locator('tr', { hasText: 'Sample tin' })).toContainText('No use yet');
  // The projected supply is 10 weeks.
  await warning.fill('11');
  await warning.press('Tab');
  await expect(row.locator('td.weeks-left')).toHaveClass(/short/);
  await expect(page.locator('.low-stock-note')).toContainText('Kraft retail');
  await page.screenshot({ path: info.outputPath('packaging-runout.png'), fullPage: true });
  expect((await (await api.get('/api/packaging')).json()).low_stock_weeks).toBe(11);

  // Reports uses the same warning.
  await page.goto('/planner?date=2026-12-01');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /^Reports/ }).click();
  const reportRow = page.locator('tr', { hasText: 'Kraft retail' });
  await expect(reportRow.locator('td.weeks-left')).toHaveClass(/shortage/);
  await expect(page.locator('th.weeks-left')).toHaveText('Weeks left');
  await page.screenshot({ path: info.outputPath('reports-runout.png'), fullPage: true });
});

test('edit changes only the count on hand, on open and finished roast days', async ({ page }, info) => {
  expect((await page.request.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  const api = page.request;
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Guji', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const bag = await (await api.post('/api/packaging', { data: { label: 'Black retail', size_value: 10, size_unit: 'oz', on_hand_count: 40 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Guji 10oz', lbs: 0.625, group_id: group.id, packaging_mode: 'tracked', packaging_type_id: bag.id } })).json();
  const done = '2026-12-02';
  await api.post('/api/orders', { data: { product_id: product.id, qty: 6, production_date: done } });
  await api.post('/api/production-days', { data: { production_date: done, status: 'active' } });
  expect((await api.patch(`/api/production-days/${done}`, { data: { status: 'completed' } })).status()).toBe(200);
  const open = '2026-12-09';
  await api.post('/api/orders', { data: { product_id: product.id, qty: 4, production_date: open } });

  // Open day: the preview shows projected stock after the order sheet.
  await page.goto(`/planner?date=${open}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /^Packaging/ }).click();
  const row = page.locator('tr', { hasText: 'Black retail' }).first();
  await expect(row.getByRole('spinbutton')).toHaveCount(0);
  await expect(row).toContainText('34');
  await row.getByRole('button', { name: /Edit count for Black retail/ }).click();
  const count = page.getByLabel('Count on hand', { exact: true });
  await expect(count).toHaveValue('34');
  const save = page.getByRole('button', { name: 'Save count' });
  for (const invalid of ['', '-1', '1.5']) {
    await count.fill(invalid);
    await expect(save).toBeDisabled();
    await expect(page.locator('.edit-preview')).toContainText('34 → 34 on hand');
  }
  await count.fill('240');
  await expect(page.locator('.edit-preview')).toContainText('34 → 240 on hand · projected 236');
  await page.screenshot({ path: info.outputPath('edit-count-open.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save count' }).click();
  await expect(page.locator('.saved-note')).toContainText('Black retail 10 oz updated. On hand is now 240.');
  await expect(page.getByLabel('Count on hand', { exact: true })).toHaveCount(0);
  const after = (await (await api.get('/api/packaging')).json()).packaging.find((p: { id: string }) => p.id === bag.id);
  expect([after.on_hand_count, after.label, after.size_grams]).toEqual([240, 'Black retail', bag.size_grams]);

  // Finished day: edit is still there and its history stays put.
  await page.goto(`/planner?date=${done}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /^Packaging/ }).click();
  const doneRow = page.locator('tr', { hasText: 'Black retail' }).first();
  await expect(doneRow).toContainText('40');
  await doneRow.getByRole('button', { name: /Edit count for Black retail/ }).click();
  await count.fill('0');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator('.saved-note')).toContainText('On hand is now 0.');
  const history = (await (await api.get(`/api/packaging?date=${done}`)).json()).packaging.find((p: { id: string }) => p.id === bag.id);
  expect([history.starting_count, history.filled_count, history.ending_count, history.on_hand_count]).toEqual([40, 6, 34, 0]);
});
