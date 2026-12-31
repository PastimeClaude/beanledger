import type { BatchOverride, Leftover, Order, Product, RoastGroup } from './types';

type Extra = { group_id: string; component_id: string; extra: number };

async function rows<T>(name: string, url: string, valid: (row: T) => boolean): Promise<T[]> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!Array.isArray(data) || !data.every(row => row && valid(row))) throw new Error();
    return data;
  } catch {
    throw new Error(`Could not load ${name}. Retry before using the roast plan.`);
  }
}

const text = (v: unknown) => typeof v === 'string' && v.length > 0;
const weight = (v: number) => Number.isFinite(v) && v >= 0;

export function plannerInputs(date: string) {
  return Promise.all([
    rows<RoastGroup>('roast groups', '/api/groups', g =>
      text(g.id) && text(g.label) && text(g.type) && text(g.batch_type) && typeof g.active === 'boolean' &&
      weight(g.roast_loss_pct) && Array.isArray(g.components) &&
      g.components.every(c => text(c.name) && weight(c.pct) && (g.blend_method !== 'post' || text(c.id)))),
    rows<Product>('products', '/api/products', p =>
      text(p.id) && text(p.name) && text(p.group_id) && typeof p.active === 'boolean' && weight(p.lbs)),
    rows<Order>('orders', '/api/orders?date='+date, o =>
      text(o.id) && text(o.product_id) && Number.isInteger(o.qty) && o.qty > 0),
    rows<Leftover>('leftovers', '/api/leftovers?date='+date, l => text(l.group_id) && weight(l.lbs)),
    rows<Extra>('extra batches', '/api/extra-batches?date='+date, x =>
      text(x.group_id) && typeof x.component_id === 'string' && Number.isInteger(x.extra) && x.extra > 0 && x.extra <= 50),
    rows<BatchOverride>('batch sizes', '/api/batch-overrides', b =>
      text(b.batch_type) && weight(b.weight_lbs) && b.weight_lbs > 0 &&
      (b.sizing !== 'dynamic' || (weight(b.min_lbs!) && weight(b.max_lbs!) && b.min_lbs! > 0 && b.max_lbs! >= b.min_lbs!)))
  ]);
}
