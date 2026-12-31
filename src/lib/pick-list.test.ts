import {it,expect} from 'vitest';
import {buildPickList} from './pick-list';
import type {Product,RoastGroup,Order} from './types';
it('sorts by roast family and actual weight, counts distinct products and never doubles bundle contents',()=>{
  const groups=[{id:'k',label:'Kenya',type:'single_origin'},{id:'b',label:'House',type:'blend'},{id:'c',label:'Colombia',type:'single_origin'}] as RoastGroup[];
  const products=[{id:'p1',name:'Kenya 12oz',group_id:'k',lbs:.75},{id:'p2',name:'House 5lb',group_id:'b',lbs:5},{id:'p3',name:'Colombia 2lb',group_id:'c',lbs:2}] as Product[];
  const snapshot={bundle_id:'bundle',name:'Sampler',revision_id:'r',cycle_start:null,quantity_mode:'packs' as const,source_name:'Sampler',source_record:2,source_quantity:1,components:[{product_id:'p1',name:'Kenya 12oz',lbs:.75,quantity:1,group_id:'k'}]};
  const orders=[{product_id:'p1',qty:1,bundle_line_id:'line',bundle_snapshot:snapshot},{product_id:'p1',qty:2},{product_id:'p2',qty:1},{product_id:'p3',qty:1}] as Order[];
  const list=buildPickList(orders,products,groups);
  expect(list.groups.map(g=>g.label)).toEqual(['House','Colombia','Kenya']);
  expect(list.sizes.map(s=>s.lbs)).toEqual([5,2,.75]);
  expect(list.totalQty).toBe(5); expect(list.productCount).toBe(3); expect(list.totalLbs).toBe(9.25);
  expect(list.bundles).toHaveLength(1);
});

it('excludes external-pick products from package and bundle rows without mutating roast inputs',async()=>{
  const groups=[{id:'g',label:'House',type:'blend',roast_loss_pct:15,batch_type:'standard',components:[],active:true,created_at:''}] as RoastGroup[];
  const products=[{id:'external',name:'Trade',group_id:'g',lbs:5,include_in_pick_list:false},{id:'local',name:'Local',group_id:'g',lbs:1}] as Product[];
  const snapshot={bundle_id:'b',name:'Mixed bundle',revision_id:'r',cycle_start:null,quantity_mode:'packs' as const,source_name:'Mixed bundle',source_record:2,source_quantity:1,components:products.map(p=>({product_id:p.id,name:p.name,lbs:p.lbs,quantity:1,group_id:'g'}))};
  const orders=products.map(p=>({product_id:p.id,qty:1,bundle_line_id:'line',bundle_snapshot:snapshot})) as Order[];
  const before=JSON.stringify({orders,products});
  const list=buildPickList(orders,products,groups);
  expect(list.totalQty).toBe(1);expect(list.totalLbs).toBe(1);
  expect(list.bundles[0].snapshot.components.map(c=>c.product_id)).toEqual(['local']);
  expect(list.bundles[0].externalComponents).toBe(true);
  expect(buildPickList([orders[0]],products,groups).bundles).toHaveLength(0);
  expect(JSON.stringify({orders,products})).toBe(before);
  const {calcGroup}=await import('./calc');
  const roast=calcGroup(groups[0],orders,products,0,{standard:20});
  const original=calcGroup(groups[0],orders,products.map(p=>({...p,include_in_pick_list:true})),0,{standard:20});
  expect(roast.totalLbs).toBe(6);expect(roast.batchesUp).toBe(original.batchesUp);expect(roast.neededRoasted).toBe(original.neededRoasted);
});
it('gives each grind its own line but counts a product once', () => {
  const groups = [{ id: 'b', label: 'House', type: 'blend' }] as RoastGroup[];
  const products = [{ id: 'p1', name: 'House 12oz', group_id: 'b', lbs: .75 }] as Product[];
  const orders = [{ product_id: 'p1', qty: 3 }, { product_id: 'p1', qty: 1, grind: 'Drip' }, { product_id: 'p1', qty: 2 }] as Order[];
  const list = buildPickList(orders, products, groups);
  expect(list.groups[0].items.map(i => [i.grind, i.qty])).toEqual([[null, 5], ['Drip', 1]]);
  expect(list.productCount).toBe(1);
  expect(list.totalQty).toBe(6);
});
it('takes shelf bags off the count to bag, by product and grind', () => {
  const groups = [{ id: 'b', label: 'House', type: 'blend' }] as RoastGroup[];
  const products = [{ id: 'p1', name: 'House 12oz', group_id: 'b', lbs: .75 }] as Product[];
  const orders = [{ product_id: 'p1', qty: 6 }, { product_id: 'p1', qty: 2, grind: 'Espresso' }] as Order[];
  const list = buildPickList(orders, products, groups, { 'p1|': 2, 'p1|Drip': 5, 'p1|Espresso': 9 });
  expect(list.groups[0].items.map(i => [i.grind, i.ordered, i.fromShelf, i.qty])).toEqual([[null, 6, 2, 4], ['Espresso', 2, 2, 0]]);
  expect(list.totalQty).toBe(4);
  expect(list.totalFromShelf).toBe(4);
  expect(list.groups[0].totalLbs).toBeCloseTo(3);
  expect(list.sizes).toEqual([{ lbs: .75, qty: 4 }]);
});
