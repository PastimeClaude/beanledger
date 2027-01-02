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

async function refreshablePlan(page: import('@playwright/test').Page, date: string, second = false) {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  await api.post('/api/production-days', { data: { production_date: date } });
  const group = await (await api.post('/api/groups', { data: { label: 'Refresh', type: 'single_origin', batch_type: 'standard', roast_loss_pct: 15 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Refresh lb', lbs: 1, group_id: group.id } })).json();
  await api.post('/api/orders', { data: { product_id: product.id, qty: 6, production_date: date } });
  if (second) {
    const g2 = await (await api.post('/api/groups', { data: { label: 'Second', type: 'single_origin', batch_type: 'standard', roast_loss_pct: 15 } })).json();
    const p2 = await (await api.post('/api/products', { data: { name: 'Second lb', lbs: 1, group_id: g2.id } })).json();
    await api.post('/api/orders', { data: { product_id: p2.id, qty: 6, production_date: date } });
  }
  await page.goto('/planner?date=' + date);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.ledger')).toBeVisible();
  // Closing the pick list refreshes the plan.
  return async () => {
    await page.getByRole('button', { name: 'Pick List', exact: true }).click();
    await page.getByRole('button', { name: 'Close pick list' }).click();
  };
}

test('a refresh keeps the last good plan on screen with actions held until it finishes', async ({ page }) => {
  const refresh = await refreshablePlan(page, '2026-11-22');
  const finish = page.locator('.finish-button');
  await page.locator('.ledger-scroll').focus();
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/orders?*', async route => { await gate; await route.continue(); }, { times: 1 });
  await refresh();
  await expect(finish).toBeDisabled();
  await expect(page.locator('.ledger')).toBeVisible();
  await expect(page.getByText('Loading roast plan…')).toHaveCount(0);
  release();
  await expect(finish).toBeEnabled();
  await expect(page.locator('.ledger')).toBeVisible();
});

test('a refresh with a failed shelf read and another failed input needs both retried', async ({ page }) => {
  const refresh = await refreshablePlan(page, '2026-11-23');
  const finish = page.locator('.finish-button');
  await page.route('**/api/shelf?*', route => route.fulfill({ status: 503, json: { error: 'down' } }));
  await page.route('**/api/leftovers?*', route => route.fulfill({ status: 503, json: { error: 'down' } }));
  await refresh();
  const planAlert = page.getByRole('alert').filter({ hasText: 'Could not load leftovers' });
  const shelfAlert = page.locator('.shelf-error').filter({ hasText: 'shelf bags' });
  await expect(planAlert).toBeVisible();
  await expect(shelfAlert).toBeVisible();
  // Stale totals are hidden while an input is missing.
  await expect(page.locator('.ledger')).toHaveCount(0);
  await expect(finish).toBeDisabled();

  // The shelf comes back first. The plan is still missing leftovers, so Finish waits.
  await page.unroute('**/api/shelf?*');
  await shelfAlert.getByRole('button', { name: 'Retry' }).click();
  await expect(shelfAlert).toHaveCount(0);
  await expect(planAlert).toBeVisible();
  await expect(finish).toBeDisabled();

  // Then the plan.
  await page.unroute('**/api/leftovers?*');
  await planAlert.getByRole('button', { name: 'Retry' }).click();
  await expect(planAlert).toHaveCount(0);
  await expect(page.locator('.ledger')).toBeVisible();
  await expect(finish).toBeEnabled();

  // And the other way round: the plan comes back while the shelf is still down.
  await page.route('**/api/shelf?*', route => route.fulfill({ status: 503, json: { error: 'down' } }));
  await page.route('**/api/leftovers?*', route => route.fulfill({ status: 503, json: { error: 'down' } }));
  await refresh();
  await expect(planAlert).toBeVisible();
  await page.unroute('**/api/leftovers?*');
  await planAlert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.ledger')).toBeVisible();
  await expect(shelfAlert).toBeVisible();
  await expect(finish).toBeDisabled();
  await page.unroute('**/api/shelf?*');
  await shelfAlert.getByRole('button', { name: 'Retry' }).click();
  await expect(finish).toBeEnabled();
});

test('Finish waits for the first shelf read, and the totals take the bags on hand before it opens', async ({ page }) => {
  const api = page.request;
  await api.post('/api/auth/login', { data: TEST_USER });
  const date = '2026-11-24';
  await api.post('/api/production-days', { data: { production_date: date } });
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  const group = await (await api.post('/api/groups', { data: { label: 'Shelf', type: 'single_origin', batch_type: 'standard', roast_loss_pct: 0 } })).json();
  const product = await (await api.post('/api/products', { data: { name: 'Shelf 12oz', lbs: 0.75, group_id: group.id } })).json();
  await api.post('/api/orders', { data: { product_id: product.id, qty: 4, production_date: date } });

  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  // Two bags of Shelf 12oz are already on hand.
  await page.route('**/api/shelf?*', async route => { await gate; await route.fulfill({ json: [{ product_id: product.id, grind: null, qty: 2 }] }); }, { times: 1 });
  await page.goto('/planner?date=' + date);
  const finish = page.locator('.finish-button');
  const row = page.locator('.ledger tbody tr', { hasText: 'Shelf' }).first();
  // Every other input and the day status are in; the shelf isn't.
  await expect(page.locator('.ledger')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Reading the shelf bags' })).toBeVisible();
  await expect(finish).toBeDisabled();
  await expect(row).not.toContainText('from shelf');

  release();
  // The bags come off the total before Finish is offered.
  await expect(row).toContainText('−1.50 lb from shelf');
  await expect(finish).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: 'Reading the shelf bags' })).toHaveCount(0);
});

test('a shelf body that arrives after a newer refresh is dropped', async ({ page }) => {
  // Shelf replies queued here get headers at once, and a held one keeps its
  // body back until the test releases it. Playwright's route.fulfill can't
  // split headers from the body, so this stands in for fetch in the page.
  await page.addInitScript(() => {
    const w = window as unknown as { __shelfQueue: { items: unknown[]; held: boolean }[]; __releaseShelf?: () => void; __heldShelf?: boolean };
    w.__shelfQueue = [];
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const next = url.includes('/api/shelf') ? w.__shelfQueue.shift() : undefined;
      if (!next) return original(input, init);
      let release!: () => void;
      const gate = new Promise<void>(resolve => (release = resolve));
      if (next.held) { w.__releaseShelf = release; w.__heldShelf = true; } else release();
      const body = new TextEncoder().encode(JSON.stringify(next.items));
      const stream = new ReadableStream({ async start(c) { await gate; c.enqueue(body); c.close(); } });
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });
  const refresh = await refreshablePlan(page, '2026-11-25');
  const product = (await (await page.request.get('/api/products')).json()).find((p: { name: string }) => p.name === 'Refresh lb');
  const finish = page.locator('.finish-button');
  const row = page.locator('.ledger tbody tr', { hasText: 'Refresh' }).first();
  await expect(finish).toBeEnabled();
  await expect(row).not.toContainText('from shelf');

  // 1. The first refresh gets headers for two 1 lb bags, but its body is held.
  await page.evaluate(id => {
    (window as unknown as { __shelfQueue: unknown[] }).__shelfQueue.push(
      { items: [{ product_id: id, grind: null, qty: 2 }], held: true },
      { items: [], held: false });
  }, product.id);
  await refresh();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __heldShelf?: boolean }).__heldShelf)).toBe(true);
  await expect(finish).toBeDisabled();

  // 2. A second refresh reads an empty shelf and settles.
  await refresh();
  await expect(finish).toBeEnabled();
  await expect(row).not.toContainText('from shelf');

  // 3. The first body lands late. The newer empty shelf stands.
  await page.evaluate(() => (window as unknown as { __releaseShelf: () => void }).__releaseShelf());
  await page.waitForTimeout(300);
  await expect(row).not.toContainText('from shelf');
  await expect(finish).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: 'Reading the shelf bags' })).toHaveCount(0);
});

test('a carryover saved while a refresh is reading keeps its value when the refresh lands', async ({ page }) => {
  const refresh = await refreshablePlan(page, '2026-11-26');
  const finish = page.locator('.finish-button');
  const input = page.getByLabel('Refresh leftover (lb)', { exact: true });
  await expect(input).toHaveValue('0.00');

  // 1. The refresh reads leftovers (still 0 lb), and that reply is held.
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  let captured = false;
  await page.route('**/api/leftovers?*', async route => {
    const response = await route.fetch();
    captured = true;
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  await refresh();
  await expect.poll(() => captured).toBe(true);
  await expect(page.locator('.ledger')).toBeVisible();

  // 2. 4 lb is entered and saved while the refresh waits.
  const saved = page.waitForResponse(r => r.url().endsWith('/api/leftovers') && r.request().method() === 'POST' && r.ok());
  await input.fill('4'); await input.blur();
  await saved;

  // 3. The older read lands. The saved 4 lb stands when Finish opens, and after reload.
  release();
  await expect(finish).toBeEnabled();
  await expect(input).toHaveValue('4.00');
  await page.reload();
  await expect(input).toHaveValue('4.00');
});

test('an extra batch set while a refresh is reading keeps its value when the refresh lands', async ({ page }) => {
  const refresh = await refreshablePlan(page, '2026-11-27');
  const finish = page.locator('.finish-button');
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  let captured = false;
  await page.route('**/api/extra-batches?*', async route => {
    const response = await route.fetch();
    captured = true;
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  await refresh();
  await expect.poll(() => captured).toBe(true);
  const saved = page.waitForResponse(r => r.url().includes('/api/extra-batches') && r.request().method() === 'PUT' && r.ok());
  await page.getByRole('button', { name: 'Add an extra batch of Refresh', exact: true }).click();
  await saved;
  release();
  await expect(finish).toBeEnabled();
  const stored = await (await page.request.get('/api/extra-batches?date=2026-11-27')).json();
  expect(stored.map((x: { extra: number }) => x.extra)).toEqual([1]);
  await expect(page.locator('.ledger')).toContainText('+1 extra');
  await page.reload();
  await expect(page.locator('.ledger')).toContainText('+1 extra');
});

// A write that is already in flight when a refresh starts. The refresh's
// read is taken before the write commits, so it carries the old value.
type Field = 'carryover' | 'extra';
const fields: Record<Field, {
  write: string; read: string; method: string;
  edit: (page: import('@playwright/test').Page) => Promise<void>;
  shown: (page: import('@playwright/test').Page) => Promise<void>;
  old: (page: import('@playwright/test').Page) => Promise<void>;
}> = {
  carryover: {
    write: '**/api/leftovers', read: '**/api/leftovers?*', method: 'POST',
    edit: async page => { const i = page.getByLabel('Refresh leftover (lb)', { exact: true }); await i.fill('4'); await i.blur(); },
    shown: page => expect(page.getByLabel('Refresh leftover (lb)', { exact: true })).toHaveValue('4.00'),
    old: page => expect(page.getByLabel('Refresh leftover (lb)', { exact: true })).toHaveValue('0.00')
  },
  extra: {
    write: '**/api/extra-batches', read: '**/api/extra-batches?*', method: 'PUT',
    edit: page => page.getByRole('button', { name: 'Add an extra batch of Refresh', exact: true }).click(),
    shown: page => expect(page.locator('.ledger')).toContainText('+1 extra'),
    old: page => expect(page.locator('.ledger')).not.toContainText('+1 extra')
  }
};

function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => (open = resolve));
  return { open, opened };
}

for (const name of ['carryover', 'extra'] as Field[]) {
  for (const order of ['write settles first', 'old read lands first'] as const) {
    test(`a ${name} write in flight when a refresh starts survives it (${order})`, async ({ page }) => {
      const f = fields[name];
      const date = `2026-12-${name === 'carryover' ? (order === 'write settles first' ? '01' : '02') : (order === 'write settles first' ? '03' : '04')}`;
      const refresh = await refreshablePlan(page, date);
      const finish = page.locator('.finish-button');
      await f.old(page);

      // 1. Hold the write before it reaches the server.
      const write = gate();
      let writeHeld = false;
      // No { times: 1 } on a held route: Playwright continues a request whose
      // one-shot handler is still waiting, which would let the write through.
      await page.route(f.write, async route => {
        if (route.request().method() !== f.method || writeHeld) return route.fallback();
        writeHeld = true;
        await write.opened;
        await route.continue();
      });
      await f.edit(page);
      await expect.poll(() => writeHeld).toBe(true);

      // 2. Refresh. Its read runs now, before the write commits, and is held.
      const read = gate();
      let readTaken = false;
      await page.route(f.read, async route => {
        if (readTaken) return route.fallback();
        const response = await route.fetch();
        readTaken = true;
        await read.opened;
        await route.fulfill({ response });
      });
      await refresh();
      await expect.poll(() => readTaken).toBe(true);

      // 3. Settle the two in the order under test.
      const saved = page.waitForResponse(r => r.url().includes(f.write.slice(3)) && r.request().method() === f.method && r.ok());
      if (order === 'write settles first') {
        write.open(); await saved;
        read.open();
      } else {
        read.open();
        await page.waitForTimeout(200);
        write.open(); await saved;
      }

      // The value shown when Finish opens matches what was saved.
      await expect(finish).toBeEnabled();
      await f.shown(page);
      await page.reload();
      await f.shown(page);
    });
  }

  test(`a rejected ${name} write during a refresh still rolls back`, async ({ page }) => {
    const f = fields[name];
    const refresh = await refreshablePlan(page, name === 'carryover' ? '2026-12-05' : '2026-12-06');
    const finish = page.locator('.finish-button');
    const write = gate();
    let writeHeld = false;
    await page.route(f.write, async route => {
      if (route.request().method() !== f.method || writeHeld) return route.fallback();
      writeHeld = true;
      await write.opened;
      await route.fulfill({ status: 400, json: { error: 'Rejected for the test' } });
    });
    await f.edit(page);
    await expect.poll(() => writeHeld).toBe(true);
    await refresh();
    write.open();
    await expect(page.getByText('Rejected for the test').first()).toBeVisible();
    if (name === 'carryover') {
      // A rejected carryover stays as a failed edit until it's discarded.
      await page.getByRole('button', { name: /Discard/ }).first().click();
    }
    await expect(finish).toBeEnabled();
    await f.old(page);
    await page.reload();
    await f.old(page);
  });
}

async function savedExtras(page: import('@playwright/test').Page, date: string) {
  const rows = await (await page.request.get('/api/extra-batches?date=' + date)).json();
  return rows.reduce((n: number, x: { extra: number }) => n + x.extra, 0);
}
const addExtra = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Add an extra batch of Refresh', exact: true }).click();
const shownExtras = async (page: import('@playwright/test').Page) => {
  const m = (await page.locator('.ledger').innerText()).match(/\+(\d+) extra/);
  return m ? Number(m[1]) : 0;
};

test('an extra batch save whose response is lost is read back before Finish opens', async ({ page }) => {
  const date = '2026-12-07';
  await refreshablePlan(page, date);
  const finish = page.locator('.finish-button');
  // The PUT commits, then the browser never hears back.
  let lost = false;
  await page.route('**/api/extra-batches', async route => {
    if (route.request().method() !== 'PUT' || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  await addExtra(page);
  await expect.poll(() => lost).toBe(true);
  await expect(finish).toBeEnabled();
  expect(await shownExtras(page)).toBe(await savedExtras(page, date));
  expect(await shownExtras(page)).toBe(1);
});

test('a server error on an extra batch save is read back too', async ({ page }) => {
  const date = '2026-12-08';
  await refreshablePlan(page, date);
  let failed = false;
  await page.route('**/api/extra-batches', async route => {
    if (route.request().method() !== 'PUT' || failed) return route.fallback();
    failed = true;
    await route.fetch();
    await route.fulfill({ status: 502, body: 'Bad gateway' });
  });
  await addExtra(page);
  await expect(page.locator('.finish-button')).toBeEnabled();
  expect(await shownExtras(page)).toBe(1);
  expect(await savedExtras(page, date)).toBe(1);
});

test('a lost extra batch save that cannot be read back holds Finish until a check works', async ({ page }) => {
  const date = '2026-12-09';
  await refreshablePlan(page, date);
  const finish = page.locator('.finish-button');
  let lost = false;
  await page.route('**/api/extra-batches', async route => {
    if (route.request().method() !== 'PUT' || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  let readFails = true;
  await page.route('**/api/extra-batches?*', route => (readFails ? route.abort() : route.fallback()));
  await addExtra(page);
  await expect(page.getByText('Could not tell whether the extra batches saved')).toBeVisible();
  await expect(finish).toBeDisabled();
  readFails = false;
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(finish).toBeEnabled();
  expect(await shownExtras(page)).toBe(1);
  expect(await savedExtras(page, date)).toBe(1);
});

test('two clicks on one extra batch field save in order, so a late reply cannot undo the second', async ({ page }) => {
  const date = '2026-12-10';
  await refreshablePlan(page, date);
  const finish = page.locator('.finish-button');
  // Hold the first PUT's reply after it commits. Let any later PUT through.
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  const puts: number[] = [];
  await page.route('**/api/extra-batches', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    puts.push(route.request().postDataJSON().extra);
    if (puts.length > 1) return route.fallback();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await addExtra(page);
  await expect.poll(() => puts.length).toBe(1);
  await addExtra(page);
  await expect(page.locator('.ledger')).toContainText('+2 extra');
  // The second click waits for the first write, so Finish stays held.
  await page.waitForTimeout(300);
  expect(puts).toEqual([1]);
  await expect(finish).toBeDisabled();

  release();
  await expect(finish).toBeEnabled();
  expect(puts).toEqual([1, 2]);
  expect(await shownExtras(page)).toBe(2);
  expect(await savedExtras(page, date)).toBe(2);
});

test('an extra batch rejection rolls back to the saved count, even after earlier clicks saved', async ({ page }) => {
  const date = '2026-12-11';
  await refreshablePlan(page, date);
  await addExtra(page);
  await expect(page.locator('.finish-button')).toBeEnabled();
  expect(await savedExtras(page, date)).toBe(1);
  await page.route('**/api/extra-batches', route =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 400, json: { error: 'Rejected for the test' } }) : route.fallback());
  await addExtra(page);
  await expect(page.getByText('Rejected for the test')).toBeVisible();
  await expect(page.locator('.finish-button')).toBeEnabled();
  expect(await shownExtras(page)).toBe(1);
  expect(await savedExtras(page, date)).toBe(1);
});

/** Leave Refresh's first extra batch save in doubt: it commits, the reply is lost and the read-back fails. */
async function unknownExtra(page: import('@playwright/test').Page) {
  let lost = false;
  await page.route('**/api/extra-batches', async route => {
    if (route.request().method() !== 'PUT' || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  let readFails = true;
  await page.route('**/api/extra-batches?*', route => (readFails ? route.abort() : route.fallback()));
  await addExtra(page);
  await expect(page.getByRole('button', { name: 'Check again', exact: true })).toBeVisible();
  readFails = false;
}

async function savedExtraFor(page: import('@playwright/test').Page, date: string, label: string) {
  const groups = await (await page.request.get('/api/groups')).json();
  const id = groups.find((g: { label: string }) => g.label === label).id;
  const rows = await (await page.request.get('/api/extra-batches?date=' + date)).json();
  return rows.filter((x: { group_id: string }) => x.group_id === id).reduce((n: number, x: { extra: number }) => n + x.extra, 0);
}

test('a manual check that lands after a newer save on the same field is dropped', async ({ page }) => {
  const date = '2026-12-12';
  await refreshablePlan(page, date);
  const finish = page.locator('.finish-button');
  await unknownExtra(page);

  // Check again, holding its reply (which says one extra).
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  let captured = false;
  await page.route('**/api/extra-batches?*', async route => {
    if (captured) return route.fallback();
    const response = await route.fetch();
    captured = true;
    await held;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect.poll(() => captured).toBe(true);

  // A newer click saves two.
  const saved = page.waitForResponse(r => r.url().endsWith('/api/extra-batches') && r.request().method() === 'PUT' && r.ok());
  await addExtra(page);
  await saved;
  await expect(page.locator('.ledger')).toContainText('+2 extra');

  release();
  await page.waitForTimeout(300);
  await expect(finish).toBeEnabled();
  expect(await shownExtras(page)).toBe(2);
  expect(await savedExtras(page, date)).toBe(2);
});

test('a save on another coffee keeps the unconfirmed extra batch alert and its Check again', async ({ page }) => {
  const date = '2026-12-13';
  await refreshablePlan(page, date, true);
  const finish = page.locator('.finish-button');
  await unknownExtra(page);

  const saved = page.waitForResponse(r => r.url().endsWith('/api/extra-batches') && r.request().method() === 'PUT' && r.ok());
  await page.getByRole('button', { name: 'Add an extra batch of Second', exact: true }).click();
  await saved;
  expect(await savedExtraFor(page, date, 'Second')).toBe(1);

  // Refresh is still in doubt, so Finish waits and the way out stays on screen.
  await expect(finish).toBeDisabled();
  await expect(page.getByText('Some extra batch saves are still unconfirmed')).toBeVisible();
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(finish).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
  expect(await savedExtraFor(page, date, 'Refresh')).toBe(1);
  expect(await savedExtraFor(page, date, 'Second')).toBe(1);
  // Each coffee shows the one extra it saved.
  expect((await page.locator('.ledger').innerText()).match(/\+1 extra/g)?.length).toBe(2);
});
