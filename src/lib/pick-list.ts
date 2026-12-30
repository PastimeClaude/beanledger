import type { Order, Product, RoastGroup } from './types';
import type { BundleSnapshot } from './bundles';

export function roastGroupOrder(a:Pick<RoastGroup,'type'|'label'>, b:Pick<RoastGroup,'type'|'label'>) {
  return (a.type === 'blend' ? 0 : 1) - (b.type === 'blend' ? 0 : 1) || a.label.localeCompare(b.label);
}

export function buildPickList(orders:Order[], products:Product[], groups:RoastGroup[]) {
  const productById = new Map(products.map(p=>[p.id,p]));
  const groupById = new Map(groups.map(g=>[g.id,g]));
  // One line per product and grind. A missing grind is Whole Bean.
  const quantities = new Map<string,{productId:string;grind:string|null;qty:number}>();
  const sizeTotals = new Map<number,number>();
  const bundles = new Map<string,{id:string;importId?:string|null;filename?:string|null;externalComponents:boolean;snapshot:BundleSnapshot}>();
  for (const order of orders) {
    if(productById.get(order.product_id)?.include_in_pick_list === false) continue;
    const grind = order.grind ?? null;
    const key = `${order.product_id}\u0000${grind ?? ''}`;
    const line = quantities.get(key) ?? {productId:order.product_id,grind,qty:0};
    line.qty += order.qty; quantities.set(key,line);
    if (order.bundle_line_id && order.bundle_snapshot) {
      const components=order.bundle_snapshot.components.filter(c=>productById.get(c.product_id)?.include_in_pick_list !== false);
      if(components.length) bundles.set(order.bundle_line_id,{id:order.bundle_line_id,importId:order.import_batch_id,filename:order.import_filename,externalComponents:components.length!==order.bundle_snapshot.components.length,snapshot:{...order.bundle_snapshot,components}});
    }
  }
  const byGroup = new Map<string,{id:string;label:string;type:RoastGroup['type'];totalLbs:number;items:{productId:string;name:string;grind:string|null;lbs:number;qty:number;totalLbs:number}[]}>();
  let totalQty=0, totalLbs=0;
  // Products, not lines: Whole Bean and Drip of one product is one product.
  const productIds = new Set<string>();
  for (const {productId:id,grind,qty} of quantities.values()) {
    const p=productById.get(id); if(!p) continue;
    const g=groupById.get(p.group_id); if(!g) continue;
    const entry=byGroup.get(g.id)??{id:g.id,label:g.label,type:g.type,totalLbs:0,items:[]};
    entry.items.push({productId:id,name:p.name,grind,lbs:p.lbs,qty,totalLbs:p.lbs*qty});
    entry.totalLbs+=p.lbs*qty; byGroup.set(g.id,entry);
    sizeTotals.set(p.lbs,(sizeTotals.get(p.lbs)??0)+qty);
    totalQty+=qty; totalLbs+=p.lbs*qty; productIds.add(id);
  }
  return {
    groups:[...byGroup.values()].sort(roastGroupOrder),
    sizes:[...sizeTotals].map(([lbs,qty])=>({lbs,qty})).sort((a,b)=>b.lbs-a.lbs),
    bundles:[...bundles.values()].sort((a,b)=>a.snapshot.name.localeCompare(b.snapshot.name) || (a.importId??'').localeCompare(b.importId??'') || a.snapshot.source_record-b.snapshot.source_record),
    totalQty,totalLbs,productCount:productIds.size
  };
}
