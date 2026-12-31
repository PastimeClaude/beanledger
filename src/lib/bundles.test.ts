import { describe, expect, it } from 'vitest';
import { cycleStart, nextCycle, cycleLabel, expandBundle, revisionFor, type Bundle, type BundleRevision } from './bundles';
import type { Product } from './types';
import { parseWithConfigDetails } from './csv/formats/generic';

const products: Product[] = ['Ethiopia','Colombia','Kenya'].map((name,i)=>({id:`p${i}`,name,lbs:100/453.59237,group_id:`g${i}`,active:true,created_at:''}));
const revision: BundleRevision = {id:'r1',bundle_id:'b1',cycle_start:'2026-12-01',created_at:'',imported_lines:0,components:products.map(p=>({product_id:p.id,name:p.name,lbs:p.lbs,group_id:p.group_id,quantity:1}))};
const bundle: Bundle = {id:'b1',name:'Subscription',contents_mode:'rotating',quantity_mode:'bags',active:true,revisions:[revision]};

describe('bundle cycles',()=>{
  it('uses half-month boundaries, including leap years and year rollover',()=>{
    expect(cycleStart('2026-12-14')).toBe('2026-12-01');
    expect(cycleStart('2026-12-15')).toBe('2026-12-15');
    expect(nextCycle('2026-12-31')).toBe('2027-01-01');
    expect(cycleLabel('2028-02-15')).toBe('2028-02-15 – 2028-02-29');
    expect(cycleLabel('2026-02-15')).toBe('2026-02-15 – 2026-02-28');
    expect(revisionFor(bundle,'2026-12-14')?.id).toBe('r1');
    expect(revisionFor(bundle,'2026-12-15')).toBeUndefined();
  });
});
describe('bundle expansion',()=>{
  it('expands each subscription before aggregation',()=>{
    const csv='Name,Qty\nSubscription,2\nSubscription,2';
    const parsed=parseWithConfigDetails(csv,{productNameColumn:'Name',quantityColumn:'Qty',aggregate:true},true, name => name === "Subscription");
    expect(parsed.rows).toEqual([{productName:'Subscription',quantity:4}]);
    const expanded=parsed.names.flatMap(r=>expandBundle(bundle,revision,r.quantity,products));
    expect(expanded.map(c=>c.product_id)).toEqual(['p0','p1','p0','p1']);
    expect(expanded.reduce((sum,c)=>sum+c.quantity,0)).toBe(4);
  });
  it('multiplies packs and preserves the actual sample product size',()=>{
    const result=expandBundle({...bundle,quantity_mode:'packs'},revision,4,products);
    expect(result.map(c=>c.quantity)).toEqual([4,4,4]);
    expect(result.reduce((n,c)=>n+c.lbs*c.quantity,0)*453.59237).toBeCloseTo(1200);
  });
  it.each([0,-1,1.5,4,NaN,Infinity,100001])('rejects invalid bag quantity %s',qty=>{
    expect(()=>expandBundle(bundle,revision,qty,products)).toThrow();
  });
  it('rejects unavailable components and oversized expanded quantities',()=>{
    expect(()=>expandBundle(bundle,revision,1,products.slice(0,2))).toThrow('unavailable');
    expect(()=>expandBundle({...bundle,quantity_mode:'packs'},{...revision,components:[{...revision.components[0],quantity:1000}]},1000,products)).toThrow('exceeds');
  });
  it('retains invalid source quantities for bundle validation rather than rounding or dropping them',()=>{
    const parsed=parseWithConfigDetails('Name,Qty\nSubscription,2.5\nSubscription,2bags\nSubscription,0',{productNameColumn:'Name',quantityColumn:'Qty'},true, name => name === "Subscription");
    expect(parsed.names).toHaveLength(3);
    for(const row of parsed.names) expect(()=>expandBundle(bundle,revision,row.quantity,products)).toThrow();
  });
});

it('selects inclusive custom ranges and never falls back to superseded dates',()=>{
  const latest={...revision,id:'r2',date_from:'2026-12-08',date_to:'2027-01-06'};
  const changed={...bundle,revisions:[latest,revision]};
  expect(revisionFor(changed,'2026-12-07')).toBeUndefined();
  expect(revisionFor(changed,'2026-12-08')?.id).toBe('r2');
  expect(revisionFor(changed,'2027-01-06')?.id).toBe('r2');
  expect(revisionFor(changed,'2027-01-07')).toBeUndefined();
});

it('Current/Next follow saved custom ranges and ignore superseded ranges', async()=>{
  const {planningWindows}=await import('./bundles');
  const active={...revision,id:'active',date_from:'2026-12-08',date_to:'2027-01-06'};
  const next={...revision,id:'next',cycle_start:'2027-01-07',date_from:'2027-01-07',date_to:'2027-01-25'};
  const windows=planningWindows({...bundle,revisions:[next,active,revision]},'2026-12-20');
  expect(windows.current).toEqual({key:'2026-12-01',from:'2026-12-08',to:'2027-01-06'});
  expect(windows.next).toEqual({key:'2027-01-07',from:'2027-01-07',to:'2027-01-25'});
});

it('keeps a custom future lineup in Next without reusing its stable key for Current', async()=>{
  const {planningWindows}=await import('./bundles');
  const future={...revision,date_from:'2026-12-08',date_to:'2027-01-09'};
  const windows=planningWindows({...bundle,revisions:[future]},'2026-12-01');
  expect(windows.current.from).toBe('2026-12-01');
  expect(windows.current.to).toBe('2026-12-07');
  expect(windows.current.key).not.toBe(future.cycle_start);
  expect(windows.next).toEqual({key:'2026-12-01',from:'2026-12-08',to:'2027-01-09'});
});

it('uses start-anchored fortnightly windows from the reference design',async()=>{
  const {scheduledWindow,planningWindows}=await import('./bundles');
  const scheduled={...bundle,revisions:[],schedule_start:'2026-10-01',schedule_interval:2,schedule_unit:'weeks' as const};
  expect(scheduledWindow(scheduled,'2026-12-04')).toEqual({from:'2026-11-26',to:'2026-12-09'});
  expect(planningWindows(scheduled,'2026-12-04')).toEqual({current:{key:'2026-11-26',from:'2026-11-26',to:'2026-12-09'},next:{key:'2026-12-10',from:'2026-12-10',to:'2026-12-23'}});
  expect(scheduledWindow(scheduled,'2026-12-10')).toEqual({from:'2026-12-10',to:'2026-12-23'});
  expect(planningWindows(scheduled,'2026-09-01').current.from).toBe('2026-10-01');
});
it('anchors monthly intervals without end-of-month drift and handles leap years',async()=>{
  const {scheduledWindow}=await import('./bundles');
  const scheduled={schedule_start:'2028-01-31',schedule_interval:1,schedule_unit:'months' as const};
  expect(scheduledWindow(scheduled,'2028-02-29')).toEqual({from:'2028-02-29',to:'2028-03-30'});
  expect(scheduledWindow(scheduled,'2028-03-31')).toEqual({from:'2028-03-31',to:'2028-04-29'});
  expect(scheduledWindow({...scheduled,schedule_start:'2026-12-31'},'2027-02-28')).toEqual({from:'2027-02-28',to:'2027-03-30'});
});
it('keeps saved custom lineups authoritative when a rotation schedule changes',async()=>{
  const {planningWindows}=await import('./bundles');
  const active={...revision,date_from:'2026-12-08',date_to:'2027-01-06'};
  const result=planningWindows({...bundle,revisions:[active],schedule_start:'2026-10-01',schedule_interval:2,schedule_unit:'weeks'},'2026-12-20');
  expect(result.current).toEqual({key:'2026-12-01',from:'2026-12-08',to:'2027-01-06'});
  expect(result.next.from).toBe('2027-01-07');
  expect(revisionFor({...bundle,revisions:[active]},'2026-12-20')?.id).toBe(active.id);
});
