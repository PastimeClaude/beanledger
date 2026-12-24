import { test, expect, TEST_USER } from './fixtures';

test('a changed product match rejects the whole CSV until a fresh preview', async ({ page }) => {
  const api = page.request;
  expect((await api.post('/api/auth/login', { data: TEST_USER })).ok()).toBe(true);
  await api.post('/api/batch-overrides', { data: { batch_type: 'standard', weight_lbs: 20 } });
  async function coffee(name: string) {
    const group = await (await api.post('/api/groups', {
      data: { label: name, batch_type: 'standard', type: 'single_origin', roast_loss_pct: 15 }
    })).json();
    const product = await (await api.post('/api/products', {
      data: { name, group_id: group.id, lbs: 1, packaging_mode: 'untracked' }
    })).json();
    return { group, product };
  }
  const kenya = await coffee('Kenya');
  const guji = await coffee('Guji');
  const format = await (await api.post('/api/csv-formats', {
    data: { name: 'Shop', config: { productNameColumn: 'Name', quantityColumn: 'Qty' } }
  })).json();
  const productionDate = '2026-12-23';
  const input = { csvText: 'Name,Qty\nKenya,3\nGuji,2', productionDate, formatId: format.id };
  const preview = async () => (await api.post('/api/orders/import', { data: input })).json();
  const confirm = (bundlePreviewToken: string) => api.post('/api/orders/import', {
    data: { ...input, confirm: true, bundlePreviewToken }
  });
  const original = await preview();
  expect(original.unmatched).toBe(0);
  expect(original.bundlePreviewToken).toBeTruthy();
  expect((await api.delete(`/api/groups?id=${kenya.group.id}`)).ok()).toBe(true);
  const stale = await confirm(original.bundlePreviewToken);
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error).toContain('Preview again');
  expect((await (await api.get(`/api/imports?date=${productionDate}`)).json()).imports).toEqual([]);
  expect(await (await api.get(`/api/orders?date=${productionDate}`)).json()).toEqual([]);

  const refreshed = await preview();
  expect(refreshed.unmatched).toBe(1);
  const saved = await confirm(refreshed.bundlePreviewToken);
  expect(saved.status()).toBe(200);
  expect((await saved.json()).created).toBe(1);
  const orders = await (await api.get(`/api/orders?date=${productionDate}`)).json();
  expect(orders).toMatchObject([{ product_id: guji.product.id, qty: 2 }]);
});
