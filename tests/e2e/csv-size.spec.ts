import { test, expect, TEST_USER } from './fixtures';
import { MAX_CSV_BYTES, MAX_IMPORT_BYTES, SIZE_ERROR } from '../../src/lib/csv/limits';

const productionDate = '2026-10-10';
const head = 'Item - Name,Item - Qty,Note\nHouse,1,"';

test('CSV and JSON limits count UTF-8 bytes including quoting and metadata', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  for (const pair of ['ab', 'é', '""']) {
    for (const delta of [-1, 0, 1]) {
      const n = MAX_CSV_BYTES + delta - head.length - 1;
      const csvText = head + pair.repeat(Math.floor(n / 2)) + 'x'.repeat(n % 2) + '"';
      const res = await api.post('/api/orders/import', { data: { productionDate, csvText } });
      expect(res.status(), pair + ' ' + delta).toBe(delta > 0 ? 413 : 200);
    }
  }
  for (const delta of [-1, 0, 1]) {
    const data = { productionDate, csvText: head + 'x"', metadata: '' };
    data.metadata = 'x'.repeat(MAX_IMPORT_BYTES + delta - JSON.stringify(data).length);
    const res = await api.post('/api/orders/import', { data });
    expect(res.status()).toBe(delta > 0 ? 413 : 200);
  }
});

test('show an actionable error for files, paste and proxy 413 responses', async ({ page }) => {
  await page.request.post('/api/auth/login', { data: TEST_USER });
  await page.request.post('/api/production-days', { data: { production_date: productionDate } });
  await page.goto('/planner?date=' + productionDate);
  await page.waitForLoadState('networkidle');
  const csv = page.locator('.csv-import');
  await csv.locator('input[type=file]').setInputFiles({
    name: 'large.csv', mimeType: 'text/csv', buffer: Buffer.alloc(MAX_CSV_BYTES + 1)
  });
  const error = csv.getByText(SIZE_ERROR);
  await expect(error).toBeVisible();
  const preview = csv.getByRole('button', { name: 'Preview Import' });
  await csv.locator('textarea').fill('é'.repeat(MAX_CSV_BYTES / 2 + 1));
  await preview.click();
  await expect(error).toBeVisible();
  await page.route('**/api/orders/import', route => route.fulfill({ status: 413, body: 'Too large' }));
  await csv.locator('textarea').fill(head + 'x"');
  await preview.click();
  await expect(error).toBeVisible();
});

test('a rejected replacement file leaves the loaded CSV and filename in place', async ({ page }) => {
  await page.request.post('/api/auth/login', { data: TEST_USER });
  await page.request.post('/api/production-days', { data: { production_date: productionDate } });
  await page.goto('/planner?date=' + productionDate);
  await page.waitForLoadState('networkidle');
  const csv = page.locator('.csv-import');
  const input = csv.locator('input[type=file]');
  const original = 'Item - Name,Item - Qty\nHouse,2\n';
  await input.setInputFiles({ name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from(original) });
  await expect(csv.locator('textarea')).toHaveValue(original);
  await expect(csv.getByText('orders.csv')).toBeVisible();
  for (const [file, message] of [
    [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }, 'Please drop a CSV file'],
    [{ name: 'large.csv', mimeType: 'text/csv', buffer: Buffer.alloc(MAX_CSV_BYTES + 1) }, SIZE_ERROR]
  ] as const) {
    await input.setInputFiles(file);
    await expect(csv.getByText(message)).toBeVisible();
    await expect(csv.locator('textarea')).toHaveValue(original);
    await expect(csv.getByText('orders.csv')).toBeVisible();
  }
});
