import { test, expect, TEST_USER } from './fixtures';

test('failed and malformed reads block calculations until a complete retry', async ({page}) => {
  const api = page.request;
  await api.post('/api/auth/login',{data:TEST_USER});
  const date = '2026-11-21';
  await api.post('/api/production-days',{data:{production_date:date}});
  const group = await (await api.post('/api/groups',{data:{label:'Covered',type:'single_origin',batch_type:'standard',roast_loss_pct:15}})).json();
  const product = await (await api.post('/api/products',{data:{name:'Covered lb',lbs:1,group_id:group.id}})).json();
  await api.post('/api/orders',{data:{product_id:product.id,qty:6,production_date:date}});
  await api.post('/api/leftovers',{data:{group_id:group.id,lbs:6}});
  for (const [path, label] of [['leftovers','leftovers'],['extra-batches','extra batches'],['batch-overrides','batch sizes']]) {
    await page.route('**/api/'+path+'*', route => route.fulfill({status:path==='batch-overrides'?200:503,json:[{}]}));
    await page.goto('/planner?date='+date);
    await expect(page.getByRole('alert')).toContainText('Could not load '+label);
    await expect(page.locator('.finish-button')).toBeDisabled();
    await expect(page.locator('.ledger')).toHaveCount(0);
    await page.unroute('**/api/'+path+'*');
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(page.locator('.finish-button')).toBeEnabled();
    await expect(page.locator('.ledger tfoot td:last-child')).toContainText('0');
  }
});
