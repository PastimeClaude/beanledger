import { test, expect, TEST_USER } from './fixtures';

test('group and component edits must save before completing',async ({page})=>{
  const api = page.request;
  await api.post('/api/auth/login',{data:TEST_USER});
  const date = '2026-10-10';
  await api.post('/api/production-days',{data:{production_date:date}});
  await api.post('/api/groups',{data:{label:'House',type:'blend',blend_method:'post',batch_type:'standard',roast_loss_pct:15,components:[{name:'Alpha',pct:50},{name:'Bravo',pct:50}]}});
  await page.goto('/planner?date='+date);
  const finish = page.locator('.finish-button');
  for (const name of ['House','House: Alpha']) {
    const input = page.getByLabel(name+' leftover (lb)',{exact:true});
    await expect(input).toBeVisible();
    let release!: () => void;
    const gate = new Promise<void>(resolve => release=resolve);
    await page.route('**/api/leftovers',async route=>{
      await gate;
      if (name==='House') await route.fulfill({status:503,json:{error:'Offline'}});
      else await route.abort();
    },{times:1});
    await input.fill('3'); await input.blur();
    await expect(input).toBeDisabled();
    await expect(finish).toBeDisabled();
    release();
    const retry=page.getByRole('button',{name:'Retry',exact:true});
    await expect(retry).toBeVisible();
    await expect(finish).toBeDisabled();
    await retry.click();
    await expect(finish).toBeEnabled();
    await page.reload();
    await expect(input).toHaveValue('3.00');
  }
});
