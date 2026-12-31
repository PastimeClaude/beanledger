import { Client } from 'pg';
import { test, expect, TEST_DATABASE_URL, TEST_USER } from './fixtures';
import type { APIRequestContext } from '@playwright/test';

const D1 = '2026-12-28';
const D2 = '2026-12-29';
const D3 = '2026-12-30';

async function setup(api: APIRequestContext) {
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Sure Thing', batch_type: 'standard', type: 'blend', roast_loss_pct: 15 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Sure Thing - 12oz', group_id: group.id, lbs: 0.75, packaging_mode: 'untracked' } })).json();
  const format = await (await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } })).json();
  return { group, product, format };
}

const carry = async (api: APIRequestContext, date: string) =>
  ((await (await api.get(`/api/leftovers?date=${date}`)).json()) as { lbs: number }[]).map(r => r.lbs);

test('a finished day keeps the carryover it started with, whatever is entered later', async ({ page }) => {
  const api = page.request;
  const { group, product } = await setup(api);
  // D1 starts with 3 lb and finishes with 5 lb.
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 3 } });
  await api.post('/api/orders', { data: { product_id: product.id, qty: 4, production_date: D1 } });
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  expect((await api.patch(`/api/production-days/${D1}`, { data: { status: 'completed', leftovers: { [group.id]: 5 } } })).ok()).toBe(true);
  expect(await carry(api, D1)).toEqual([3]);
  expect(await carry(api, D2)).toEqual([5]);

  // A correction made while working on D2 changes D2, not finished D1.
  await api.post('/api/production-days', { data: { production_date: D2, status: 'active' } });
  expect((await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 9, date: D2 } })).ok()).toBe(true);
  expect(await carry(api, D2)).toEqual([9]);
  expect(await carry(api, D1)).toEqual([3]);

  // Finish D2 too. Each day shows its own start.
  expect((await api.patch(`/api/production-days/${D2}`, { data: { status: 'completed', leftovers: { [group.id]: 1 } } })).ok()).toBe(true);
  expect(await carry(api, D1)).toEqual([3]);
  expect(await carry(api, D2)).toEqual([9]);
  expect(await carry(api, D3)).toEqual([1]);

  // A day finished before the start was saved falls back to the previous
  // day's closing, never to an edit made after it finished.
  const db = new Client({ connectionString: TEST_DATABASE_URL });
  await db.connect();
  await db.query("UPDATE production_summaries SET summary = summary - 'opening' WHERE production_date = $1", [D2]);
  await db.end();
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 12 } });
  expect(await carry(api, D2)).toEqual([5]);
  expect(await carry(api, D1)).toEqual([3]);
});

test('a finished day refuses changes until it is reopened', async ({ page }) => {
  const api = page.request;
  const { group, product, format } = await setup(api);
  const imported = await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nSure Thing - 12oz,2', productionDate: D1, formatId: format.id, confirm: true } });
  expect(imported.ok()).toBe(true);
  const manual = await (await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1 } })).json();
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  expect((await api.patch(`/api/production-days/${D1}`, { data: { status: 'completed' } })).ok()).toBe(true);
  const { imports } = await (await api.get(`/api/imports?date=${D1}`)).json();

  const refused = [
    await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1 } }),
    await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1, merge: true } }),
    await api.put('/api/orders', { data: { id: manual.id, product_id: product.id, qty: 3, production_date: D1 } }),
    await api.put('/api/orders', { data: { id: manual.id, product_id: product.id, qty: 3, production_date: D2 } }),
    await api.delete(`/api/orders?id=${manual.id}`),
    await api.delete(`/api/orders?date=${D1}`),
    await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nSure Thing - 12oz,2', productionDate: D1, formatId: format.id, confirm: true } }),
    await api.delete(`/api/imports?id=${imports[0].id}`),
    await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 4, date: D1 } })
  ];
  for (const res of refused) {
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toContain('finished');
  }
  // Moving an order onto a finished day is refused too.
  const other = await (await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D2 } })).json();
  expect((await api.put('/api/orders', { data: { id: other.id, product_id: product.id, qty: 1, production_date: D1 } })).status()).toBe(409);
  // A preview still works; it changes nothing.
  expect((await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nSure Thing - 12oz,2', productionDate: D1, formatId: format.id } })).ok()).toBe(true);
  const orders = await (await api.get(`/api/orders?date=${D1}`)).json();
  expect(orders.map((o: { qty: number }) => o.qty).sort()).toEqual([1, 2]);

  // Reopened, the day takes changes again.
  expect((await api.patch(`/api/production-days/${D1}`, { data: { status: 'active' } })).ok()).toBe(true);
  expect((await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1, merge: true } })).ok()).toBe(true);
  expect((await api.delete(`/api/imports?id=${imports[0].id}`)).ok()).toBe(true);
});

test('the planner locks a finished day and can reopen it', async ({ page }) => {
  const api = page.request;
  const { product, format } = await setup(api);
  await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nSure Thing - 12oz,2', productionDate: D1, formatId: format.id, confirm: true } });
  await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1 } });
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  await api.patch(`/api/production-days/${D1}`, { data: { status: 'completed' } });

  await page.goto(`/planner?date=${D1}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('status').filter({ hasText: 'This roast day is finished' })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Add Manual Product' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Preview Import', exact: true })).toHaveCount(0);
  await expect(page.locator('.import-item .delete-button')).toHaveCount(0);
  await expect(page.locator('.leftover-input').first()).toBeDisabled();
  const plan = page.getByRole('region', { name: 'Roast plan' });
  await plan.locator('.group-toggle', { hasText: 'Sure Thing' }).click();
  await expect(plan.locator('.order-row')).toHaveCount(2);
  await expect(plan.locator('.remove-order')).toHaveCount(0);

  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Reopen Day' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'This roast day is finished' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '+ Add Manual Product' })).toBeEnabled();
  await expect(page.locator('.leftover-input').first()).toBeEnabled();
  await expect(plan.locator('.remove-order')).toHaveCount(2);
});

test('an import whose line moved to a finished day cannot be deleted, and nothing is lost', async ({ page }) => {
  const api = page.request;
  const { product, format } = await setup(api);
  const csvText = 'Name,Qty\nSure Thing - 12oz,2\nSure Thing - 12oz,3';
  // Not combined, so the import has two lines.
  await api.put(`/api/csv-formats`, { data: { ...format, config: { ...format.config, aggregate: false } } });
  expect((await api.post('/api/orders/import', { data: { csvText, productionDate: D1, formatId: format.id, confirm: true } })).ok()).toBe(true);
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  await api.post('/api/production-days', { data: { production_date: D2, status: 'scheduled' } });
  const lines: { id: string; qty: number; product_id: string }[] = await (await api.get(`/api/orders?date=${D1}`)).json();
  expect(lines).toHaveLength(2);
  // Move one imported line to D2, then finish D2.
  const moved = lines.find(l => l.qty === 3)!;
  expect((await api.put('/api/orders', { data: { id: moved.id, product_id: product.id, qty: 3, production_date: D2 } })).ok()).toBe(true);
  expect((await api.patch(`/api/production-days/${D2}`, { data: { status: 'completed' } })).ok()).toBe(true);

  // D1 is open, but the batch reaches finished D2, so the delete is refused whole.
  const { imports } = await (await api.get(`/api/imports?date=${D1}`)).json();
  const res = await api.delete(`/api/imports?id=${imports[0].id}`);
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toContain('finished');
  expect((await (await api.get(`/api/orders?date=${D1}`)).json()).map((o: { qty: number }) => o.qty)).toEqual([2]);
  expect((await (await api.get(`/api/orders?date=${D2}`)).json()).map((o: { qty: number }) => o.qty)).toEqual([3]);
  expect((await (await api.get(`/api/imports?date=${D1}`)).json()).imports).toHaveLength(1);

  // Reopen D2 and the delete goes through on both days.
  expect((await api.patch(`/api/production-days/${D2}`, { data: { status: 'scheduled' } })).ok()).toBe(true);
  expect((await api.delete(`/api/imports?id=${imports[0].id}`)).ok()).toBe(true);
  expect(await (await api.get(`/api/orders?date=${D1}`)).json()).toEqual([]);
  expect(await (await api.get(`/api/orders?date=${D2}`)).json()).toEqual([]);
});

test('a move racing an import delete never leaves a line behind', async ({ page }) => {
  const api = page.request;
  const { product, format } = await setup(api);
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  for (let round = 0; round < 5; round++) {
    expect((await api.post('/api/orders/import', { data: { csvText: 'Name,Qty\nSure Thing - 12oz,2', productionDate: D1, formatId: format.id, confirm: true } })).ok()).toBe(true);
    const [line] = await (await api.get(`/api/orders?date=${D1}`)).json();
    const { imports } = await (await api.get(`/api/imports?date=${D1}`)).json();
    const [move, del] = await Promise.all([
      api.put('/api/orders', { data: { id: line.id, product_id: product.id, qty: 2, production_date: D2 } }),
      api.delete(`/api/imports?id=${imports[0].id}`)
    ]);
    expect(del.ok()).toBe(true);
    expect([200, 404]).toContain(move.status());
    // Whichever came first, the import's line is gone from both days.
    expect(await (await api.get(`/api/orders?date=${D1}`)).json()).toEqual([]);
    expect(await (await api.get(`/api/orders?date=${D2}`)).json()).toEqual([]);
  }
});

test('a product or group with orders on a finished day cannot be permanently deleted', async ({ page }) => {
  const api = page.request;
  const { group, product } = await setup(api);
  await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1 } });
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });

  // The preview opens while D1 is still open, then D1 is finished.
  const before = await (await api.get(`/api/catalog/delete-impact?product=${product.id}`)).json();
  expect(before.blocked).toBeNull();
  const groupBefore = await (await api.get(`/api/catalog/delete-impact?group=${group.id}`)).json();
  expect((await api.patch(`/api/production-days/${D1}`, { data: { status: 'completed' } })).ok()).toBe(true);
  for (const res of [
    await api.delete(`/api/products?id=${product.id}&permanent=true&expect=${before.fingerprint}`),
    await api.delete(`/api/groups?id=${group.id}&permanent=true&expect=${groupBefore.fingerprint}`)
  ]) {
    expect(res.status()).toBe(409);
    expect((await res.json()).code).toBe('blocked');
  }

  // A fresh preview names the finished day, for both product and group.
  for (const q of [`product=${product.id}`, `group=${group.id}`]) {
    const now = await (await api.get(`/api/catalog/delete-impact?${q}`)).json();
    expect(now.finished_days).toEqual([D1]);
    expect(now.blocked).toContain('finished roast day');
    expect((await api.delete(`/api/${q.startsWith('product') ? 'products' : 'groups'}?id=${q.split('=')[1]}&permanent=true&expect=${now.fingerprint}`)).status()).toBe(409);
  }
  expect(await (await api.get(`/api/orders?date=${D1}`)).json()).toHaveLength(1);

  // Reopened, the delete goes through.
  expect((await api.patch(`/api/production-days/${D1}`, { data: { status: 'active' } })).ok()).toBe(true);
  const open = await (await api.get(`/api/catalog/delete-impact?product=${product.id}`)).json();
  expect(open.blocked).toBeNull();
  expect((await api.delete(`/api/products?id=${product.id}&permanent=true&expect=${open.fingerprint}`)).ok()).toBe(true);
});

test('a carryover edit refused because the day was finished elsewhere is put back and explained', async ({ page }) => {
  const api = page.request;
  const { group, product } = await setup(api);
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 3 } });
  await api.post('/api/orders', { data: { product_id: product.id, qty: 1, production_date: D1 } });
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  await page.goto(`/planner?date=${D1}`);
  await page.waitForLoadState('networkidle');
  const input = page.getByLabel('Sure Thing leftover (lb)');
  await expect(input).toHaveValue('3.00');

  // Another tab finishes the day.
  const other = await page.context().newPage();
  expect((await other.request.patch(`/api/production-days/${D1}`, { data: { status: 'completed' } })).ok()).toBe(true);
  await other.close();

  await input.fill('25');
  await input.blur();
  await expect(page.getByRole('alert').filter({ hasText: 'finished' })).toBeVisible();
  await expect(input).toHaveValue('3.00');
  await expect(input).toBeDisabled();
  await expect(page.getByRole('status').filter({ hasText: 'This roast day is finished' })).toBeVisible();
  expect(((await (await api.get(`/api/leftovers?date=${D1}`)).json()) as { lbs: number }[]).map(r => r.lbs)).toEqual([3]);
});

test('a group whose only link to a finished day is an extra batch cannot be deleted', async ({ page }) => {
  const api = page.request;
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Kenya', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 } })).json();
  await api.post('/api/production-days', { data: { production_date: D1, status: 'active' } });
  expect((await api.put('/api/extra-batches', { data: { production_date: D1, group_id: group.id, extra: 1 } })).ok()).toBe(true);

  // The preview opens before the day is finished.
  const before = await (await api.get(`/api/catalog/delete-impact?group=${group.id}`)).json();
  expect(before.orders).toBe(0);
  expect(before.blocked).toBeNull();
  expect((await api.patch(`/api/production-days/${D1}`, { data: { status: 'completed' } })).ok()).toBe(true);

  const res = await api.delete(`/api/groups?id=${group.id}&permanent=true&expect=${before.fingerprint}`);
  expect(res.status()).toBe(409);
  expect((await res.json()).code).toBe('blocked');
  expect(await (await api.get(`/api/extra-batches?date=${D1}`)).json()).toHaveLength(1);

  const now = await (await api.get(`/api/catalog/delete-impact?group=${group.id}`)).json();
  expect(now.finished_days).toEqual([D1]);
  expect(now.blocked).toContain('extra batches on a finished roast day');
});
