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
