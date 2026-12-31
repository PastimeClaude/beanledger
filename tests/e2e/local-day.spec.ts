import { test, expect, TEST_USER } from './fixtures';

for (const [zone, instant, day] of [
  ['America/Los_Angeles','2026-12-31T03:00:00Z','2026-12-30'],
  ['America/Los_Angeles','2026-03-08T07:59:00Z','2026-03-07'],
  ['America/Los_Angeles','2026-03-08T10:01:00Z','2026-03-08'],
  ['Asia/Tokyo','2026-12-30T14:59:00Z','2026-12-30'],
  ['Asia/Tokyo','2026-12-30T15:01:00Z','2026-12-31']
]) {
  test.describe(zone+' '+instant, () => {
    test.use({timezoneId:zone});
    test('planner and new day use the local calendar', async ({page}) => {
      await page.request.post('/api/auth/login',{data:TEST_USER});
      await page.clock.setFixedTime(new Date(instant));
      for (const [url,expected] of [['/planner',day],['/planner?date=2026-02-01','2026-02-01']]) {
        const orders = page.waitForRequest(r=>r.url().includes('/api/orders?date='));
        await page.goto(url);
        expect(new URL((await orders).url()).searchParams.get('date')).toBe(expected);
      }
      await page.request.post('/api/production-days',{data:{production_date:'2025-01-01',status:'scheduled'}});
      await page.goto('/');
      await page.getByRole('button',{name:/Start New Roast Day/}).click();
      await expect(page).toHaveURL(new RegExp('planner\\?date='+day));
    });
  });
}
