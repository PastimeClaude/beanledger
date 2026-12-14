import { test, expect, lastMailToken } from './fixtures';

test('signing up shows the verify banner, and the emailed link clears it without a reload', async ({ page }) => {
  const name = `verify-ui-${Date.now()}`;
  const email = `${name}@example.com`;
  await page.goto('/signup');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Roastery name').fill(`${name} roastery`);
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('testpass1234');
  await page.getByLabel('Confirm password').fill('testpass1234');
  await page.getByRole('button', { name: 'Create account' }).click();

  // Straight after signup: signed-in top bar and the banner, without a reload.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('header .brand-link')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Get started with Bean Ledger' })).toBeVisible();
  const banner = page.locator('.verify-banner');
  await expect(banner).toContainText(email);

  await banner.getByRole('button', { name: 'Resend link' }).click();
  await expect(banner).toContainText('Sent. Check your inbox.');

  await page.goto(`/verify?token=${lastMailToken(email, /verify/i)}`);
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await page.getByRole('link', { name: 'Continue to Bean Ledger' }).click();
  await expect(page.getByRole('heading', { name: 'Production schedule' })).toBeVisible();
  await expect(banner).toHaveCount(0);

  // Logging out and back in keeps the top bar in step too.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('header .brand-link')).toHaveCount(0);
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Password').fill('testpass1234');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('header .brand-link')).toBeVisible();
  await expect(banner).toHaveCount(0);
});

test('an expired or used link says so', async ({ page }) => {
  await page.goto('/verify?token=deadbeef');
  await expect(page.getByRole('heading', { name: 'Verification failed' })).toBeVisible();
  await expect(page.getByText('This verification link is invalid or has expired')).toBeVisible();
});
