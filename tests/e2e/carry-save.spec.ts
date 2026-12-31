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

async function houseDay(page: import('@playwright/test').Page, date: string) {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  await api.post('/api/production-days', { data: { production_date: date } });
  const group = await (await api.post('/api/groups', { data: { label: 'House', type: 'single_origin', batch_type: 'standard', roast_loss_pct: 15 } })).json();
  await api.post('/api/leftovers', { data: { group_id: group.id, lbs: 3, date } });
  await page.goto('/planner?date=' + date);
  await page.waitForLoadState('networkidle');
  return { group, input: page.getByLabel('House leftover (lb)', { exact: true }), finish: page.locator('.finish-button') };
}

test('a failed carryover edit can be discarded, which puts back the saved amount', async ({ page }) => {
  const { input, finish } = await houseDay(page, '2026-10-11');
  await expect(input).toHaveValue('3.00');
  await page.route('**/api/leftovers', route => route.fulfill({ status: 503, json: { error: 'Offline' } }), { times: 1 });
  await input.fill('7'); await input.blur();
  // A 503 may come after the save landed, so Discard reads the saved amount back.
  const discard = page.getByRole('button', { name: 'Discard and check saved', exact: true });
  await expect(discard).toBeVisible();
  await expect(finish).toBeDisabled();
  await discard.click();
  await expect(input).toHaveValue('3.00');
  await expect(discard).toHaveCount(0);
  await expect(finish).toBeEnabled();
  await page.reload();
  await expect(input).toHaveValue('3.00');
});

test('a save that lands after another session finished the day is dropped and the day locks', async ({ page }) => {
  const date = '2026-10-12';
  const { group, input } = await houseDay(page, date);
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/leftovers', async route => { await gate; await route.continue(); }, { times: 1 });
  await input.fill('9'); await input.blur();
  await expect(page.getByRole('status').filter({ hasText: 'Saving' })).toBeVisible();
  // Another session finishes the day while the save is in flight.
  expect((await page.request.patch('/api/production-days/' + date, { data: { status: 'completed' } })).ok()).toBe(true);
  release();
  await expect(page.getByRole('alert').filter({ hasText: 'finished' })).toBeVisible();
  await expect(input).toHaveValue('3.00');
  await expect(input).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(page.locator('.locked-flag')).toBeVisible();
  // The server never took the 9.
  const opening = await (await page.request.get('/api/leftovers?date=' + date)).json();
  expect(opening.find((r: { group_id: string }) => r.group_id === group.id).lbs).toBe(3);
});

test('a save whose response is lost is read back before Finish comes back', async ({ page }) => {
  const date = '2026-10-13';
  const { group, input, finish } = await houseDay(page, date);
  // The server commits the 7 but the browser never hears back.
  await page.route('**/api/leftovers', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
  await input.fill('7'); await input.blur();
  const discard = page.getByRole('button', { name: 'Discard and check saved', exact: true });
  await expect(discard).toBeVisible();
  await expect(finish).toBeDisabled();
  await discard.click();
  // What shows is what's stored, not the 3 the page started with.
  await expect(input).toHaveValue('7.00');
  await expect(finish).toBeEnabled();
  const stored = await (await page.request.get('/api/leftovers?date=' + date)).json();
  expect(stored.find((r: { group_id: string }) => r.group_id === group.id).lbs).toBe(7);
  await page.reload();
  await expect(input).toHaveValue('7.00');
});

test('if the saved amount cannot be read back, Finish stays held until a check succeeds', async ({ page }) => {
  const date = '2026-10-14';
  const { input, finish } = await houseDay(page, date);
  await page.route('**/api/leftovers', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
  await input.fill('7'); await input.blur();
  await page.route('**/api/leftovers?*', route => route.fulfill({ status: 503, json: { error: 'down' } }));
  await page.getByRole('button', { name: 'Discard and check saved', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not check what was saved' })).toBeVisible();
  await expect(finish).toBeDisabled();
  await page.unroute('**/api/leftovers?*');
  await page.getByRole('button', { name: 'Discard and check saved', exact: true }).click();
  await expect(input).toHaveValue('7.00');
  await expect(finish).toBeEnabled();
});
