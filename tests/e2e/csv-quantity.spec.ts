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
