import { test, expect, TEST_USER } from './fixtures';

/**
 * Regression: before any roast day had ever been completed, GET
 * /api/leftovers?date= returned [] and ignored the leftovers a new tenant
 * had just typed in, so a reload showed zeros.
 */
test('manual leftovers survive before the first completed day, and after it', async ({ page }) => {
  const login = await page.request.post('/api/auth/login', {
    data: { username: TEST_USER.username, password: TEST_USER.password }
  });
  expect(login.status()).toBe(200);

  const groupId = `g_${Date.now()}`;
  await page.request.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  await page.request.post('/api/groups', {
    data: {
      id: groupId, label: 'First Group', batch_type: 'standard', roast_loss_pct: 15,
      type: 'single_origin', components: [], active: true, created_at: '2026-10-01'
    }
  });

  // Day one: nothing completed yet. A typed leftover must come back.
  await page.request.post('/api/leftovers', { data: { group_id: groupId, lbs: 4.5 } });
  let res = await page.request.get('/api/leftovers?date=2026-10-02');
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual([{ group_id: groupId, lbs: 4.5, tenant_id: expect.any(String) }]);

  // Complete day one. The server records the snapshot from database
  // state: the 4.5 lb the roaster confirmed is what carries forward.
  await page.request.post('/api/production-days', { data: { production_date: '2026-10-02', status: 'active' } });
  await page.request.patch('/api/production-days/2026-10-02', { data: { status: 'completed' } });

  // Day two reads the completed snapshot as its baseline.
  res = await page.request.get('/api/leftovers?date=2026-10-03');
  expect(await res.json()).toEqual([{ group_id: groupId, lbs: 4.5, tenant_id: expect.any(String) }]);

  // A manual correction entered after completion wins again.
  await page.request.post('/api/leftovers', { data: { group_id: groupId, lbs: 3.25 } });
  res = await page.request.get('/api/leftovers?date=2026-10-03');
  expect(await res.json()).toEqual([{ group_id: groupId, lbs: 3.25, tenant_id: expect.any(String) }]);
});

test('opening corrections are consumed once and explicit closing measurements win', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', {data: TEST_USER});
  const group = await (await api.post('/api/groups', {data:{label:'Carry', batch_type:'standard', roast_loss_pct:0, type:'single_origin'}})).json();
  const product = await (await api.post('/api/products', {data:{name:'Carry lb', lbs:1, group_id:group.id}})).json();
  const correct = (lbs:number) => api.post('/api/leftovers',{data:{group_id:group.id,lbs}});
  const finish = async (date:string, closing?:number) => {
    await api.post('/api/production-days',{data:{production_date:date}});
    const leftovers = closing === undefined ? undefined : {[group.id]:closing};
    expect((await api.patch('/api/production-days/'+date,{data:{status:'completed',leftovers}})).ok()).toBe(true);
  };
  const opening = async (date:string) => (await (await api.get('/api/leftovers?date='+date)).json())[0].lbs;
  await correct(4);
  await finish('2026-10-01',8);
  expect(await opening('2026-10-02')).toBe(8);
  await api.post('/api/orders',{data:{production_date:'2026-10-02',product_id:product.id,qty:6}});
  await finish('2026-10-02');
  expect(await opening('2026-10-03')).toBe(2);
  await correct(5);
  expect(await opening('2026-10-03')).toBe(5);
  await finish('2026-10-03',0);
  expect(await (await api.get('/api/leftovers?date=2026-10-04')).json()).toEqual([]);
});
