import { test as base, expect, request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { MAIL_OUTBOX } from '../../playwright.config';

export const TEST_DATABASE_URL =
  'postgresql://beanledger:beanledger@localhost:5433/beanledger_test';

export const TEST_USER = {
  username: 'testuser',
  email: 'test@example.com',
  password: 'testpass1234',
  tenantName: 'Test Roastery'
};

/**
 * Wipe all data and signup the test user.
 * Runs before every test to keep state predictable.
 */
async function resetTestData() {
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();

  // Truncating tenants cascades through every tenant-scoped table thanks
  // to ON DELETE CASCADE, so we don't have to enumerate FKs ourselves.
  await client.query(`TRUNCATE tenants RESTART IDENTITY CASCADE`);
  await client.query(`TRUNCATE login_attempts`);

  await client.end();
  fs.mkdirSync(path.dirname(MAIL_OUTBOX), { recursive: true });
  fs.writeFileSync(MAIL_OUTBOX, '');
}

export interface SentMail { to: string; subject: string; text: string; sent_at: string }

/** Every email the app has sent during this test, oldest first. */
export function outbox(): SentMail[] {
  if (!fs.existsSync(MAIL_OUTBOX)) return [];
  return fs.readFileSync(MAIL_OUTBOX, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** The most recent mail to an address whose subject matches, and the token in its link. */
export function lastMailToken(to: string, subject: RegExp): string {
  const mail = outbox().reverse().find((m) => m.to === to && subject.test(m.subject));
  if (!mail) throw new Error(`no mail to ${to} matching ${subject}; outbox has ${outbox().length} message(s)`);
  const match = mail.text.match(/token=([0-9a-f]+)/);
  if (!match) throw new Error(`no token link in mail to ${to}`);
  return match[1];
}

/**
 * Create the test user via the signup API so we exercise the same
 * code path users do (hashing, session creation, etc.).
 */
async function signupTestUser(baseURL: string) {
  const res = await fetch(`${baseURL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(TEST_USER)
  });
  if (!res.ok) {
    throw new Error(`Failed to seed test user: ${res.status} ${await res.text()}`);
  }
}

/**
 * A logged-in API context for a brand-new tenant, separate from the
 * default test user. Used by isolation tests; dispose it when done.
 */
export async function signupTenant(
  baseURL: string,
  name: string
): Promise<APIRequestContext> {
  const context = await playwrightRequest.newContext({ baseURL });
  const res = await context.post('/api/auth/signup', {
    data: {
      username: `${name}-user`,
      email: `${name}@example.com`,
      password: 'anotherpass1234',
      tenantName: `${name} Roastery`
    }
  });
  if (!res.ok()) {
    throw new Error(`Failed to sign up ${name}: ${res.status()} ${await res.text()}`);
  }
  return context;
}

export const test = base.extend<{ seed: void }>({
  seed: [
    async ({ baseURL }, use) => {
      await resetTestData();
      await signupTestUser(baseURL!);
      await use();
    },
    { auto: true }
  ]
});

export { expect };

/** Choose a product in a ProductPicker the way a roaster does: open it,
 *  type, then pick the matching option. */
export async function pickProduct(page: import('@playwright/test').Page, label: string, product: { id: string; name: string }) {
  const box = page.getByRole('combobox', { name: label, exact: true });
  await box.click();
  await box.fill(product.name);
  await page.locator(`[role="option"][data-product-id="${product.id}"]`).click();
  await expect(box).toHaveAttribute('data-product-id', product.id);
}

/** Create a bundle through the New bundle dialog. */
export async function createBundle(page: import('@playwright/test').Page, opts: { name: string; line?: string; slots?: number; start?: string; cadence?: 'Weekly' | 'Every 2 weeks' | 'Monthly'; fixed?: boolean; packs?: boolean }) {
  await page.getByRole('button', { name: '+ New bundle', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New bundle' });
  await dialog.getByLabel('Bundle name').fill(opts.name);
  await dialog.getByLabel('Order line name').fill(opts.line ?? opts.name);
  if (opts.fixed) await dialog.getByRole('button', { name: 'Fixed', exact: true }).click();
  if (opts.packs) await dialog.getByRole('button', { name: 'Groups', exact: true }).click();
  // Most specs fill three slots; a new bundle starts with one unless told.
  const slots = opts.slots ?? 3;
  await dialog.getByRole('button', { name: new RegExp(`^${slots} (bags?|coffees?)$`) }).click();
  if (!opts.fixed) {
    if (opts.cadence) await dialog.getByRole('button', { name: opts.cadence, exact: true }).click();
    if (opts.start) await dialog.getByLabel('First cycle starts').fill(opts.start);
  }
  await dialog.getByRole('button', { name: 'Create bundle', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** Open the lineup's date fields, which sit behind "Adjust dates". */
export async function openLineupDates(page: import('@playwright/test').Page) {
  const details = page.locator('details.adjust');
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator('summary').click();
}
