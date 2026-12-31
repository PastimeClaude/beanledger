import { test, expect, TEST_USER } from './fixtures';

test('stored order dates round trip unchanged on every write and list path',async ({page})=>{
  const api = page.request;
  await api.post('/api/auth/login',{data:TEST_USER});
  const group = await (await api.post('/api/groups',{data:{label:'Test',type:'single_origin',batch_type:'standard',roast_loss_pct:0}})).json();
  const product = await (await api.post('/api/products',{data:{name:'Test lb',lbs:1,group_id:group.id}})).json();
  for (const production_date of ['2026-03-08','2026-11-01']) {
    for (const merge of [true,true,false]) {
      const response = await api.post('/api/orders',{data:{product_id:product.id,qty:1,production_date,merge}});
      expect((await response.json()).production_date).toBe(production_date);
    }
    for (const query of ['date='+production_date,'dateFrom='+production_date+'&dateTo='+production_date]) {
      const [row] = await (await api.get('/api/orders?'+query)).json();
      expect(row.production_date).toBe(production_date);
      const saved = await api.put('/api/orders',{data:{...row,qty:7}});
      expect(await saved.json()).toMatchObject({production_date,qty:7});
      expect((await api.put('/api/orders',{data:{...row,production_date:production_date+'T00:00:00Z'}})).status()).toBe(400);
    }
  }
});
