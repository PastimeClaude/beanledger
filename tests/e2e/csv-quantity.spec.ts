import { test, expect, TEST_USER } from './fixtures';

test('bad quantities reject both preview and import before writing orders', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const productionDate = '2026-10-01';
  for (const confirm of [false, true]) {
    const csvText = 'Item - Name,Item - Qty\nHouse,2\nHouse,4bags';
    const response = await api.post('/api/orders/import', { data: { csvText, productionDate, confirm } });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toMatch(/record 3.*4bags/);
  }
  expect(await (await api.get('/api/orders?date=' + productionDate)).json()).toEqual([]);
});

test('a saved aggregate format names the record that overflows a line, in preview and confirmation', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Totals', config: { productNameColumn: 'Name', quantityColumn: 'Qty', aggregate: true } } })).json();
  const productionDate = '2026-10-02';
  for (const confirm of [false, true]) {
    const response = await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nHouse,100000\nHouse,1', productionDate, confirm, formatId: format.id } });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toContain('CSV record 3 adds 1 to 100000');
  }
  expect(await (await api.get('/api/orders?date=' + productionDate)).json()).toEqual([]);
});

test('rows with no quantity block the import until the operator chooses to skip them', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const productionDate = '2026-10-03';
  await api.post('/api/production-days', { data: { production_date: productionDate } });
  const group = await (await api.post('/api/groups', { data: { label: 'House', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  const house = await (await api.post('/api/products', { data: { name: 'House 12oz', lbs: 0.75, group_id: group.id } })).json();
  // A recognized non-order row (DISCOUNT) is still skipped without asking.
  const csvText = 'Item - Name,Item - Qty\nHouse 12oz,2\nKenya 12oz,0\nDecaf 12oz,\nDISCOUNT,';
  const send = (confirm: boolean, skipEmptyQuantities?: boolean) =>
    api.post('/api/orders/import', { data: { csvText, productionDate, confirm, skipEmptyQuantities } });

  for (const confirm of [false, true]) {
    const blocked = await send(confirm);
    expect(blocked.status()).toBe(400);
    expect(await blocked.json()).toMatchObject({ code: 'empty_quantities', records: [3, 4], error: expect.stringContaining('CSV records 3 and 4 have no quantity') });
  }
  expect(await (await api.get('/api/orders?date=' + productionDate)).json()).toEqual([]);

  const preview = await send(false, true);
  expect(preview.status()).toBe(200);
  expect((await preview.json()).skippedEmpty).toEqual([3, 4]);
  expect((await send(true, true)).status()).toBe(200);
  const orders = await (await api.get('/api/orders?date=' + productionDate)).json();
  expect(orders.map((o: { product_id: string; qty: number }) => [o.product_id, o.qty])).toEqual([[house.id, 2]]);

  // In the planner: the error offers the skip, and the preview says what it left out.
  await api.delete('/api/orders?date=' + productionDate);
  await page.goto('/planner?date=' + productionDate);
  await page.waitForLoadState('networkidle');
  const csv = page.locator('.csv-import');
  await csv.locator('textarea').fill(csvText);
  await csv.getByRole('button', { name: 'Preview Import' }).click();
  await expect(csv.locator('.error')).toContainText('CSV records 3 and 4 have no quantity');
  await csv.getByRole('button', { name: 'Skip these 2 rows and preview again' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Skipping 2 rows with no quantity: records 3, 4.' })).toBeVisible();
  // Changing the text takes the choice away again.
  await csv.locator('textarea').fill(csvText + '\nHouse 12oz,1');
  await csv.getByRole('button', { name: 'Preview Import' }).click();
  await expect(csv.locator('.error')).toContainText('have no quantity');
});

test('an offer to skip rows is withdrawn when the text or format changes, and comes back for what is checked next', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const productionDate = '2026-10-04';
  await api.post('/api/production-days', { data: { production_date: productionDate } });
  const group = await (await api.post('/api/groups', { data: { label: 'House', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  await api.post('/api/products', { data: { name: 'House', lbs: 0.75, group_id: group.id } });
  const sent: unknown[] = [];
  page.on('request', r => { if (r.url().endsWith('/api/orders/import')) sent.push(r.postDataJSON()); });
  await page.goto('/planner?date=' + productionDate);
  await page.waitForLoadState('networkidle');
  const csv = page.locator('.csv-import');
  const textarea = csv.locator('textarea');
  const preview = csv.getByRole('button', { name: 'Preview Import' });

  const first = 'Item - Name,Item - Qty\nHouse,2\nKenya,0';
  await textarea.fill(first);
  await preview.click();
  const skipOne = csv.getByRole('button', { name: 'Skip this row and preview again' });
  await expect(skipOne).toBeVisible();

  // Editing the text before skipping withdraws the offer.
  await textarea.fill(first + '\nDecaf,0');
  await expect(skipOne).toHaveCount(0);
  await expect(csv.getByRole('button', { name: /^Skip / })).toHaveCount(0);

  // A fresh preview checks the new text and offers both rows.
  await preview.click();
  await expect(csv.locator('.error')).toContainText('CSV records 3 and 4 have no quantity');
  const skipTwo = csv.getByRole('button', { name: 'Skip these 2 rows and preview again' });
  await expect(skipTwo).toBeVisible();
  // Nothing was ever sent with permission to skip.
  expect(sent.every(b => (b as { skipEmptyQuantities?: boolean }).skipEmptyQuantities !== true)).toBe(true);

  await skipTwo.click();
  await expect(page.getByRole('status').filter({ hasText: 'Skipping 2 rows with no quantity: records 3, 4.' })).toBeVisible();
  expect((sent.at(-1) as { skipEmptyQuantities?: boolean; csvText: string })).toMatchObject({ skipEmptyQuantities: true, csvText: first + '\nDecaf,0' });

  // Replacing the text, even with a file, withdraws the permission too.
  await csv.locator('input[type=file]').setInputFiles({ name: 'next.csv', mimeType: 'text/csv', buffer: Buffer.from(first) });
  await expect(textarea).toHaveValue(first);
  await preview.click();
  await expect(csv.locator('.error')).toContainText('CSV record 3 has quantity "0"');
  expect((sent.at(-1) as { skipEmptyQuantities?: boolean }).skipEmptyQuantities).toBe(false);
});

test('changing the format withdraws an offer to skip rows', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const productionDate = '2026-10-05';
  await api.post('/api/production-days', { data: { production_date: productionDate } });
  await api.post('/api/csv-formats', { data: { name: 'Alpha', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  const beta = await (await api.post('/api/csv-formats', { data: { name: 'Beta', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } })).json();
  await page.goto('/planner?date=' + productionDate);
  await page.waitForLoadState('networkidle');
  const csv = page.locator('.csv-import');
  await csv.locator('textarea').fill('Name,Qty\nHouse,2\nKenya,0');
  await csv.getByRole('button', { name: 'Preview Import' }).click();
  const skip = csv.getByRole('button', { name: 'Skip this row and preview again' });
  await expect(skip).toBeVisible();
  await csv.locator('#format-select').selectOption(beta.id);
  await expect(skip).toHaveCount(0);
});
