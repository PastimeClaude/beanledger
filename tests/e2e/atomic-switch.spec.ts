import { test, expect, TEST_USER } from './fixtures';

test('switch reserves a free date before committing the active roast day', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const day = new Date().toISOString().slice(0,10);
  const scheduled = '2038-05-01';
  await api.post('/api/production-days', { data: { production_date: day } });
  await api.post('/api/production-days', { data: { production_date: scheduled, status: 'scheduled' } });
  await page.goto('/');
  await page.getByRole('button', {name:/Start New Roast Day/}).click();
  const finish = page.getByRole('button', {name:/Finish .* and start new/});
  await page.locator('#new-day-date').fill(day);
  await expect(finish).toBeDisabled();
  await page.locator('#new-day-date').fill(scheduled);
  await expect(finish).toBeDisabled();
  const change = (next_date: string) => api.patch('/api/production-days/'+day, { data: {status:'completed', next_date} });
  for (const date of [day, scheduled]) expect((await change(date)).status()).toBe(409);
  expect(await (await api.get('/api/snapshots?date='+day)).json()).toBeNull();
  expect((await (await api.get('/api/packaging?date='+day)).json()).day_status).toBe('active');
  const results = await Promise.all([change('2038-05-02'), change('2038-05-03')]);
  expect(results.map(r=>r.status()).sort()).toEqual([200,409]);
  const {days} = await (await api.get('/api/production-days')).json();
  expect(days).toHaveLength(3);
  expect(days.filter((d:{status:string})=>d.status==='active')).toHaveLength(1);
  expect(await (await api.get('/api/snapshots?date='+day)).json()).toBeTruthy();
});
