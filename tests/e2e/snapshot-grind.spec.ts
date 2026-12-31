import { test, expect, TEST_USER } from './fixtures';

test('completion preserves mixed grinds and identifies unknown historical grinds',async({page})=>{
  const api = page.request;
  await api.post('/api/auth/login',{data:TEST_USER});
  const date = '2026-09-11';
  await api.post('/api/production-days',{data:{production_date:date}});
  await api.post('/api/batch-overrides',{data:{batch_type:'standard',weight_lbs:10}});
  const g = await (await api.post('/api/groups',{data:{label:'Test',batch_type:'standard',type:'single_origin',roast_loss_pct:0}})).json();
  const p = await (await api.post('/api/products',{data:{name:'Test lb',group_id:g.id,lbs:1}})).json();
  for (const grind of [null,'Espresso']) await api.post('/api/orders',{data:{product_id:p.id,qty:2,production_date:date,grind}});
  await api.patch('/api/production-days/'+date,{data:{status:'completed'}});
  const {summary} = await (await api.get('/api/snapshots?date='+date)).json();
  expect(summary.leftovers[g.id]).toBe(6);
  expect(summary.orders).toEqual(expect.arrayContaining([null,'Espresso'].map(grind=>({product_name:p.name, qty:2, grind}))));
  await page.goto('/planner?date='+date);
  await page.getByText('Orders at completion').click();
  for (const label of ['Whole Bean','Espresso']) await expect(page.getByText('Test lb ×2 · '+label)).toBeVisible();
  await page.route('**/api/snapshots?*',route=>route.fulfill({json:{summary:{orders:[{product_name:p.name,qty:2}]}}}));
  await page.reload();
  await page.getByText('Orders at completion').click();
  await expect(page.getByText('Test lb ×2 · Grind not recorded')).toBeVisible();
});

test('reopening and finishing again shows the new snapshot, under the finished banner', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const date = '2026-09-12';
  await api.post('/api/production-days', { data: { production_date: date } });
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 10 } });
  const g = await (await api.post('/api/groups', { data: { label: 'Again', batch_type: 'standard', type: 'single_origin', roast_loss_pct: 0 } })).json();
  const p = await (await api.post('/api/products', { data: { name: 'Again lb', group_id: g.id, lbs: 1 } })).json();
  await api.post('/api/orders', { data: { product_id: p.id, qty: 2, production_date: date } });
  expect((await api.patch('/api/production-days/' + date, { data: { status: 'completed' } })).ok()).toBe(true);

  await page.goto('/planner?date=' + date);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.locked-flag')).toBeVisible();
  // CSV import stays hidden while the day is locked, and the list sits below the banner.
  await expect(page.locator('.csv-import')).toHaveCount(0);
  const orders = page.locator('details', { hasText: 'Orders at completion' });
  const below = await page.evaluate(() => {
    const banner = document.querySelector('.locked-flag');
    const list = [...document.querySelectorAll('details')].find(d => d.textContent?.includes('Orders at completion'));
    return !!banner && !!list && !!(banner.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(below).toBe(true);
  await orders.getByText('Orders at completion').click();
  await expect(orders.getByText('Again lb ×2 · Whole Bean')).toBeVisible();

  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Reopen Day' }).click();
  await expect(page.locator('.locked-flag')).toHaveCount(0);
  await expect(orders).toHaveCount(0);
  await api.post('/api/orders', { data: { product_id: p.id, qty: 1, production_date: date, grind: 'Espresso' } });
  await page.getByRole('button', { name: /Finish Roast Day/ }).click();
  await page.locator('.modal').getByRole('button', { name: /Finish Roast Day/ }).click();
  await expect(page.locator('.locked-flag')).toBeVisible();
  await orders.getByText('Orders at completion').click();
  await expect(orders.getByText('Again lb ×1 · Espresso')).toBeVisible();
  await expect(orders.getByText('Again lb ×2 · Whole Bean')).toBeVisible();
});
