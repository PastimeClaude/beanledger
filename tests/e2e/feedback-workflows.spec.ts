import { test, expect, TEST_USER, pickProduct, createBundle, openLineupDates } from './fixtures';
import { Client } from 'pg';

async function setup(page: any) {
  const api = page.request;
  await api.post('/api/auth/login', {data:TEST_USER});
  await api.post('/api/batch-overrides', {data:{batch_type:'standard',weight_lbs:20}});
  const group = await (await api.post('/api/groups', {data:{label:'Elder Falla',batch_type:'standard',roast_loss_pct:15,type:'single_origin'}})).json();
  return {api, group};
}
async function catalog(page: any) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button',{name:/Catalog/}).click();
}

test('duplicate review clears archived and corrected candidates, including after reload', async ({page}) => {
  const {api,group} = await setup(page);
  const first = await (await api.post('/api/products',{data:{name:'House Blend',lbs:0.75,group_id:group.id}})).json();
  // Seed legacy duplicates that predate the name guard.
  const db = new Client({connectionString:'postgresql://beanledger:beanledger@localhost:5433/beanledger_test'});
  await db.connect();
  try { await db.query(`INSERT INTO products(id,name,lbs,group_id,tenant_id,created_at) SELECT 'legacy-duplicate',' house  BLEND ',0.751,group_id,tenant_id,created_at FROM products WHERE id=$1`,[first.id]); }
  finally { await db.end(); }
  await catalog(page);
  await page.getByRole('button',{name:'Review duplicates',exact:true}).click();
  const review = page.getByRole('region',{name:'Duplicate review'});
  await expect(review.getByRole('button',{name:'Review / edit',exact:true})).toHaveCount(2);
  page.once('dialog',d=>d.accept());
  await review.getByRole('button',{name:'Archive House Blend',exact:true}).click();
  await expect(review.getByText('No matching product names found.')).toBeVisible();
  await expect(review.getByText('No nearby weight differences found.')).toBeVisible();
  expect((await (await api.get('/api/products')).json()).find((p:any)=>p.id===first.id).active).toBe(false);
  await catalog(page);
  await page.getByRole('button',{name:'Review duplicates',exact:true}).click();
  await expect(review.getByText('No matching product names found.')).toBeVisible();
});

test('aliases support filtered selection, bulk archive/delete, failure retry and accessible help', async ({page}, testInfo) => {
  const {api,group} = await setup(page);
  const product=await (await api.post('/api/products',{data:{name:'Coffee',lbs:0.75,group_id:group.id}})).json();
  const aliases: {id:string;alias_name:string}[]=[];
  for (const name of ['Cafe one','Cafe two','Retail']) aliases.push(await (await api.post('/api/aliases',{data:{alias_name:name,product_id:product.id}})).json());
  await catalog(page);
  await page.getByRole('button',{name:/^Aliases/}).click();
  const help=page.getByRole('button',{name:'Import aliases help',exact:true});
  await help.focus(); await page.keyboard.press('Enter');
  await expect(page.getByText(/Map CSV product names/)).toBeVisible();
  await page.keyboard.press('Escape'); await expect(help).toBeFocused();
  await expect(page.getByText(/Map CSV product names/)).not.toBeVisible();
  await page.getByPlaceholder('Search aliases...').fill('Cafe');
  await page.getByLabel('Select all visible aliases').check();
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Archive selected aliases'}).click();
  // Archived aliases leave the Active tab and show on the Archived tab, search still applied.
  await expect(page.locator('.table-container tbody tr')).toHaveCount(0);
  await page.getByRole('button',{name:'Archived',exact:true}).click();
  await expect(page.getByRole('button',{name:'Inactive',exact:true})).toHaveCount(2);
  let stored=await (await api.get('/api/aliases')).json();
  expect(stored.find((a:any)=>a.alias_name==='Retail').active).toBe(true);
  expect(stored.filter((a:any)=>!a.active)).toHaveLength(2);
  await page.getByLabel('Select all visible aliases').check();
  await page.route('**/api/aliases?id=*',async route=>{
    if (route.request().url().includes(aliases[0].id)) await route.fulfill({status:500,json:{error:'Temporary failure'}});
    else await route.continue();
  });
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Delete selected aliases'}).click();
  await expect(page.getByRole('alert')).toContainText('1 alias(es) were not updated');
  await expect(page.getByLabel(`Select alias ${aliases[0].alias_name}`)).toBeChecked();
  await page.unroute('**/api/aliases?id=*');
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Delete selected aliases'}).click();
  await expect(page.getByRole('button',{name:'Delete selected aliases'})).toHaveCount(0);
  stored=await (await api.get('/api/aliases')).json(); expect(stored.map((a:any)=>a.alias_name)).toEqual(['Retail']);
  await page.getByPlaceholder('Search aliases...').fill('');
  await page.screenshot({path:testInfo.outputPath('aliases-bulk-actions.png'),fullPage:true});
});

test('same-size cafe packaging stays separate and ambiguous legacy orders require assignment', async ({page}) => {
  const {api,group} = await setup(page);
  const bags: {id:string}[]=[];
  for(const label of ['House bag','Cafe custom bag']) {
    const result=await api.post('/api/packaging',{data:{label,size_value:12,size_unit:'oz',on_hand_count:100}});
    expect(result.status()).toBe(201); bags.push(await result.json());
  }
  const products=[];
  for(const [i,bag] of bags.entries()) products.push(await (await api.post('/api/products',{data:{name:`Coffee ${i}`,lbs:.75,group_id:group.id,packaging_mode:'tracked',packaging_type_id:bag.id}})).json());
  const legacy=await (await api.post('/api/products',{data:{name:'Legacy coffee',lbs:.75,group_id:group.id}})).json();
  const date='2026-11-30';
  await api.post('/api/production-days',{data:{production_date:date,status:'active'}});
  for(const [i,p] of [...products,legacy].entries()) await api.post('/api/orders',{data:{product_id:p.id,qty:i+2,production_date:date}});
  let report=await (await api.get(`/api/packaging?date=${date}`)).json();
  expect(report.packaging.find((p:any)=>p.id===bags[0].id).required_count).toBe(2);
  expect(report.packaging.find((p:any)=>p.id===bags[1].id).required_count).toBe(3);
  expect(report.untracked).toEqual([{size_grams:340,required_count:4}]);
  const blocked=await api.patch(`/api/production-days/${date}`,{data:{status:'completed'}});
  expect(blocked.status()).toBe(400); expect((await blocked.json()).error).toContain('Multiple packaging types');
  await api.put('/api/products',{data:{...legacy,packaging_mode:'tracked',packaging_type_id:bags[1].id}});
  expect((await api.patch(`/api/production-days/${date}`,{data:{status:'completed'}})).status()).toBe(200);
  report=await (await api.get(`/api/packaging?date=${date}`)).json();
  expect(report.packaging.find((p:any)=>p.id===bags[0].id)).toMatchObject({filled_count:2,on_hand_count:98});
  expect(report.packaging.find((p:any)=>p.id===bags[1].id)).toMatchObject({filled_count:7,on_hand_count:93});
  await api.patch(`/api/production-days/${date}`,{data:{status:'active'}});
  report=await (await api.get('/api/packaging')).json();
  expect(report.packaging.map((p:any)=>p.on_hand_count)).toEqual([100,100]);
});

test('spaced product and roast-group names use generated IDs and duplicate errors preserve the form', async ({page},testInfo) => {
  const {api}=await setup(page);
  await catalog(page);
  await page.getByRole('button',{name:/^Roast Groups/}).click();
  await page.getByRole('button',{name:/Add Roast Group/}).click();
  await page.getByLabel('Roast group name').fill('BEAN BOX Elder Falla');
  await expect(page.locator('.form-modal').getByText('ID',{exact:true})).toHaveCount(0);
  await page.locator('.form-modal').getByRole('button',{name:'Create',exact:true}).click();
  await expect(page.locator('.form-modal')).toHaveCount(0);
  const group=(await (await api.get('/api/groups')).json()).find((g:any)=>g.label==='BEAN BOX Elder Falla');
  expect(group.id).toMatch(/^group_/);
  await page.goto('/products/new');
  await page.getByLabel('Product Name',{exact:true}).fill('BEAN BOX Elder Falla - 12oz');
  await page.getByLabel('Weight',{exact:false}).fill('0.75');
  await page.getByLabel('Roast Group',{exact:true}).selectOption(group.id);
  await page.getByLabel('Packaging',{exact:true}).selectOption('untracked');
  await page.getByRole('button',{name:'Create Product',exact:true}).click();
  await expect(page.getByText('Product created successfully! Redirecting...')).toBeVisible();
  const p=(await (await api.get('/api/products')).json())[0];
  expect(p).toMatchObject({name:'BEAN BOX Elder Falla - 12oz',lbs:.75,group_id:group.id});
  expect(p.id).toMatch(/^prod_/);
  await api.delete(`/api/products?id=${p.id}`);
  await page.goto('/products/new');
  await page.getByLabel('Product Name',{exact:true}).fill(p.name);
  await page.getByLabel('Weight',{exact:false}).fill('0.75');
  await page.getByLabel('Roast Group',{exact:true}).selectOption(group.id);
  await page.getByLabel('Packaging',{exact:true}).selectOption('untracked');
  await page.getByRole('button',{name:'Create Product',exact:true}).click();
  await expect(page.locator('.error-message')).toContainText('restore it if archived');
  await expect(page.getByLabel('Product Name',{exact:true})).toHaveValue(p.name);
  await page.screenshot({path:testInfo.outputPath('product-duplicate-error.png'),fullPage:true});
});

test('custom subscription ranges survive reload, reject overlaps and preserve imported selections', async ({page},testInfo) => {
  const {api,group}=await setup(page);
  const product=await (await api.post('/api/products',{data:{name:'Elder Falla 12oz',lbs:.75,group_id:group.id,packaging_mode:'untracked'}})).json();
  const format=await (await api.post('/api/csv-formats',{data:{name:'Subscriptions',config:{productNameColumn:'Name',quantityColumn:'Qty'}}})).json();
  await catalog(page);
  await page.getByRole('button',{name:'Bundles',exact:true}).click();
  await createBundle(page,{name:'Flexible subscription'});
  await openLineupDates(page);
  await page.getByLabel('Lineup start date').fill('2026-12-07');
  await page.getByLabel('Lineup end date').fill('2027-01-09');
  await page.getByRole('button',{name:'Remove slot 3',exact:true}).click();
  await page.getByRole('button',{name:'Remove slot 2',exact:true}).click();
  await pickProduct(page,'Slot 1',product);
  await page.getByRole('button',{name:'Save contents',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Contents saved');
  let bundle=(await (await api.get('/api/bundles')).json()).bundles[0];
  const original=bundle.revisions[0];
  const input={csvText:'Name,Qty\nFlexible subscription,1',productionDate:'2026-12-07',formatId:format.id};
  for(const date of ['2026-12-07','2027-01-09']) expect((await (await api.post('/api/orders/import',{data:{...input,productionDate:date}})).json()).bundleErrors).toHaveLength(0);
  for(const date of ['2026-12-06','2027-01-10']) expect((await (await api.post('/api/orders/import',{data:{...input,productionDate:date}})).json()).bundleErrors).toHaveLength(1);
  const preview=await (await api.post('/api/orders/import',{data:input})).json();
  expect((await api.post('/api/orders/import',{data:{...input,confirm:true,bundlePreviewToken:preview.bundlePreviewToken}})).status()).toBe(200);
  const orders=await (await api.get('/api/orders?date=2026-12-07')).json();
  await openLineupDates(page);
  await page.getByLabel('Lineup start date').fill('2026-12-08');
  await page.getByRole('button',{name:'Save contents',exact:true}).click();
  await expect.poll(async()=> (await (await api.get('/api/bundles')).json()).bundles[0].revisions.length).toBe(2);
  expect(await (await api.get('/api/orders?date=2026-12-07')).json()).toEqual(orders);
  expect((await (await api.post('/api/orders/import',{data:input})).json()).bundleErrors).toHaveLength(1);
  expect((await api.put('/api/bundles',{data:{id:bundle.id,cycle_start:'2027-01-09',date_from:'2027-01-09',date_to:'2027-02-01',components:[{product_id:product.id,quantity:1}]}})).status()).toBe(400);
  expect((await api.put('/api/bundles',{data:{id:bundle.id,cycle_start:original.cycle_start,date_from:'2026-12-08',date_to:'2027-01-09',base_revision_id:original.id,components:[{product_id:product.id,quantity:1}]}})).status()).toBe(409);
  await catalog(page);
  await page.getByRole('button',{name:'Bundles',exact:true}).click();
  await page.getByLabel('Saved lineup').selectOption(original.cycle_start);
  await expect(page.getByLabel('Lineup start date')).toHaveValue('2026-12-08');
  await expect(page.getByLabel('Lineup end date')).toHaveValue('2027-01-09');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.locator('.modal').first().evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('custom-lineup-mobile.png'),fullPage:true});
});

test('legacy roast group IDs containing spaces can create the reported product and keep references intact', async ({page,baseURL}) => {
  const {api,group}=await setup(page);
  const db=new Client({connectionString:'postgresql://beanledger:beanledger@localhost:5433/beanledger_test'});
  await db.connect();
  const legacyId='Guatemala Elder Falla';
  try { await db.query(`INSERT INTO roast_groups(id,label,batch_type,roast_loss_pct,type,tenant_id,created_at)
    SELECT $1,$1,batch_type,roast_loss_pct,type,tenant_id,created_at FROM roast_groups WHERE id=$2`,[legacyId,group.id]); }
  finally { await db.end(); }
  const bag=await (await api.post('/api/packaging',{data:{label:'10.9oz TRADE',size_value:10.9,size_unit:'oz',on_hand_count:20}})).json();
  await catalog(page);
  await page.getByRole('button',{name:'+ Add Product',exact:true}).click();
  const form=page.locator('.form-modal');
  await form.getByPlaceholder('e.g., Woodlawn Blend - 10oz').fill('BEAN BOX Elder Falla - 12oz');
  await form.getByPlaceholder('e.g., 0.625').fill('0.75');
  await form.getByLabel('Packaging',{exact:true}).selectOption(bag.id);
  await form.locator('select').last().selectOption(legacyId);
  await form.getByRole('button',{name:'Create',exact:true}).click();
  await expect(form).toHaveCount(0);
  const product=(await (await api.get('/api/products')).json())[0];
  expect(product).toMatchObject({name:'BEAN BOX Elder Falla - 12oz',group_id:legacyId,lbs:.75,packaging_type_id:bag.id});
  expect(product.id).toMatch(/^prod_/);
  expect((await api.put('/api/products',{data:{...product,name:'BEAN BOX Elder Falla - 12oz updated'}})).status()).toBe(200);
  expect((await api.post('/api/leftovers',{data:{group_id:legacyId,lbs:1}})).status()).toBe(200);
  const legacyGroup=(await (await api.get('/api/groups')).json()).find((g:any)=>g.id===legacyId);
  expect((await api.put('/api/groups',{data:{...legacyGroup,label:'Guatemala Elder Falla renamed'}})).status()).toBe(200);
  const {signupTenant}=await import('./fixtures');
  const other=await signupTenant(baseURL!,'legacy-isolation');
  expect((await other.post('/api/products',{data:{name:'Unauthorized',lbs:.75,group_id:legacyId}})).status()).toBe(400);
  await other.dispose();
  expect((await api.delete(`/api/groups?id=${encodeURIComponent(legacyId)}`)).status()).toBe(200);
});
