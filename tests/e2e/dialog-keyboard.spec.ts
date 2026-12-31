import { test, expect, TEST_USER } from './fixtures';

test('catalog editors support tab, escape and focus restoration',async({page})=>{
  const api = page.request;
  await api.post('/api/auth/login',{data:TEST_USER});
  const date = '2026-09-11';
  await api.post('/api/production-days',{data:{production_date:date}});
  await api.post('/api/batch-overrides',{data:{batch_type:'standard',weight_lbs:10}});
  const g = await (await api.post('/api/groups',{data:{label:'Test',batch_type:'standard',type:'single_origin',roast_loss_pct:0}})).json();
  const p = await (await api.post('/api/products',{data:{name:'Test lb',group_id:g.id,lbs:1}})).json();
  await api.post('/api/csv-formats', { data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } } });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const catalog = page.getByRole('button', { name: /Catalog/ });
  await catalog.press('Enter');
  for (const [tab, row, field] of [['Products',p.name,'Name'],['CSV Formats','Shop','Format Name']]) {
    await page.getByRole('button',{name:new RegExp('^'+tab)}).first().press('Enter');
    const edit = page.getByRole('row').filter({hasText:row}).getByRole('button',{name:'Edit'});
    await edit.press('Enter');
    const input = page.getByLabel(field,{exact:true});
    await expect(input).toBeFocused();
    await page.keyboard.type('Draft');
    await page.keyboard.press('Tab');
    await expect(input).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(edit).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(catalog).toBeFocused();
});
