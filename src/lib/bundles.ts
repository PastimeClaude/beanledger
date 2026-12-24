import type { Product } from './types';

export interface BundleComponent {
  product_id: string;
  quantity: number;
  name: string;
  lbs: number;
  group_id: string;
}
export interface BundleRevision {
  id: string;
  bundle_id: string;
  cycle_start: string | null;
  date_from?: string | null;
  date_to?: string | null;
  components: BundleComponent[];
  created_at: string;
  imported_lines: number;
  imported_slots?: {slot:number;product_id:string;name:string;line_count:number;bag_count:number}[];
}
export interface Bundle {
  schedule_start?: string | null;
  schedule_interval?: number | null;
  schedule_unit?: 'days' | 'weeks' | 'months' | null;
  id: string;
  name: string;
  /** What order exports call this bundle. Imports match on it. */
  order_line_name?: string;
  /** Slots a new lineup starts with, 1 to 5. */
  slot_count?: number;
  contents_mode: 'fixed' | 'rotating';
  quantity_mode: 'bags' | 'packs';
  active: boolean;
  revisions: BundleRevision[];
  imported_usage?: { product_id:string; name:string; bag_count:number; last_production_date:string }[];
}
export interface BundleSnapshot {
  bundle_id: string;
  name: string;
  revision_id: string;
  cycle_start: string | null;
  quantity_mode: 'bags' | 'packs';
  source_name: string;
  source_record: number;
  source_quantity: number;
  components: BundleComponent[];
}
export const bundleNameKey = (name: string) => name.trim().toLowerCase();
/** What one unit of an order's quantity is called. Stored as 'packs', shown as groups. */
export const quantityWord = (mode: 'bags' | 'packs', n = 2) => mode === 'bags' ? (n === 1 ? 'bag' : 'bags') : (n === 1 ? 'group' : 'groups');
/** The name an order line must carry to import as this bundle. */
export const bundleLineName = (b: { name: string; order_line_name?: string | null }) => b.order_line_name || b.name;

/** Calendar cycles, deliberately independent of local UTC-offset conversions. */
export function cycleStart(date: string): string {
  return date.slice(0, 8) + (Number(date.slice(8, 10)) < 15 ? '01' : '15');
}
export function nextCycle(date: string): string {
  const current = cycleStart(date);
  if (current.endsWith('01')) return current.slice(0, 8) + '15';
  const year = Number(current.slice(0, 4));
  const month = Number(current.slice(5, 7));
  return `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`;
}
export function cycleLabel(start: string): string {
  const next = new Date(nextCycle(start) + 'T00:00:00Z');
  next.setUTCDate(next.getUTCDate() - 1);
  return `${start} – ${next.toISOString().slice(0, 10)}`;
}
export function revisionFor(bundle: Bundle, date: string): BundleRevision | undefined {
  // The newest revision of each lineup supersedes its old dates as well as contents.
  const seen = new Set<string | null>();
  return bundle.revisions.find(r => {
    if (seen.has(r.cycle_start)) return false;
    seen.add(r.cycle_start);
    if (bundle.contents_mode === 'fixed') return r.cycle_start === null;
    const from = r.date_from ?? r.cycle_start;
    const to = r.date_to ?? (r.cycle_start ? cycleLabel(r.cycle_start).slice(-10) : null);
    return !!from && !!to && from <= date && date <= to;
  });
}

export function expandBundle(bundle: Bundle, revision: BundleRevision, quantity: number, products: Product[]): BundleComponent[] {
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) throw new Error('Quantity must be a whole number from 1 to 100000.');
  if (!revision.components.length) throw new Error('Set the bundle contents before importing.');
  if (bundle.quantity_mode === 'bags' && quantity > revision.components.length) {
    throw new Error(`${quantity} bags requested, but this lineup only has ${revision.components.length} slots.`);
  }
  // Require the entire configured lineup to remain usable, even for smaller orders.
  const resolved = revision.components.map(c => {
    const product = products.find(p => p.id === c.product_id && p.active);
    if (!product) throw new Error(`“${c.name}” is unavailable. Update the bundle contents.`);
    return { product_id: product.id, name: product.name, lbs: product.lbs, group_id: product.group_id, quantity: c.quantity };
  });
  return bundle.quantity_mode === 'bags'
    ? resolved.slice(0, quantity).map(c => ({ ...c, quantity: 1 }))
    : resolved.map(c => {
      const expanded = c.quantity * quantity;
      if (!Number.isSafeInteger(expanded) || expanded > 100000) throw new Error('Expanded component quantity exceeds 100000.');
      return { ...c, quantity: expanded };
    });
}

/** API revisions are newest first; only the newest save defines each window. */
export function latestLineups(bundle: Bundle): BundleRevision[] {
  const seen = new Set<string | null>();
  return bundle.revisions.filter(r => {
    if (seen.has(r.cycle_start)) return false;
    seen.add(r.cycle_start);
    return r.cycle_start !== null;
  });
}

export function lineupWindow(revision: BundleRevision) {
  return {
    key: revision.cycle_start!,
    from: revision.date_from ?? revision.cycle_start!,
    to: revision.date_to ?? cycleLabel(revision.cycle_start!).slice(-10)
  };
}

/** Current/Next follow saved custom dates, not the stable, possibly older key. */
export function planningWindows(bundle: Bundle | undefined, today: string) {
  const lineups = bundle ? latestLineups(bundle).map(lineupWindow) : [];
  const shift = (date:string, days:number) => {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate()+days);
    return value.toISOString().slice(0,10);
  };
  // Stable keys can differ from edited dates; don't reuse an occupied key.
  const unusedKey = (from:string) => {
    let key=from;
    while (lineups.some(r=>r.key===key)) key=shift(key,1);
    return key;
  };
  if (bundle?.schedule_start && bundle.schedule_interval && bundle.schedule_unit) {
    const reference = today < bundle.schedule_start ? bundle.schedule_start : today;
    const scheduled = scheduledWindow(bundle, reference);
    const active = lineups.find(r=>r.from<=reference && reference<=r.to);
    const previous = lineups.filter(r=>r.to<reference).sort((a,b)=>b.to.localeCompare(a.to))[0];
    const future = lineups.filter(r=>r.from>reference).sort((a,b)=>a.from.localeCompare(b.from));
    const from = previous && previous.to>=scheduled.from ? shift(previous.to,1) : scheduled.from;
    const to = future[0] && future[0].from<=scheduled.to ? shift(future[0].from,-1) : scheduled.to;
    const current = active ?? {key:unusedKey(from),from,to};
    const start = shift(current.to,1);
    const savedNext = lineups.filter(r=>r.from>=start).sort((a,b)=>a.from.localeCompare(b.from))[0];
    const next = savedNext ?? {key:unusedKey(start),from:start,to:scheduledWindow(bundle,start).to};
    return {current,next};
  }
  const future = lineups.filter(r=>r.from>today).sort((a,b)=>a.from.localeCompare(b.from));
  const active = lineups.find(r=>r.from<=today && today<=r.to);
  const previous = lineups.filter(r=>r.to<today).sort((a,b)=>b.to.localeCompare(a.to))[0];
  const from = previous && previous.to >= cycleStart(today) ? shift(previous.to,1) : cycleStart(today);
  const defaultEnd = cycleLabel(cycleStart(today)).slice(-10);
  const to = future[0] && future[0].from <= defaultEnd ? shift(future[0].from,-1) : defaultEnd;
  const current = active ?? {key:unusedKey(from),from,to};
  const start = shift(current.to,1);
  const next = future[0] ?? {key:unusedKey(start),from:start,to:cycleLabel(start).slice(-10)};
  return {current,next};
}


/** Anchor monthly arithmetic to the original day, avoiding Jan 31 -> Feb 28 -> Mar 28 drift. */
export function scheduledWindow(bundle: Pick<Bundle,'schedule_start'|'schedule_interval'|'schedule_unit'>, date:string) {
  if (!bundle.schedule_start || !Number.isInteger(bundle.schedule_interval) || bundle.schedule_interval!<1 || !bundle.schedule_unit) throw new Error('A start date and interval are required.');
  const anchor = new Date(bundle.schedule_start+'T00:00:00Z');
  const target = new Date(date+'T00:00:00Z');
  const interval = bundle.schedule_interval!;
  const boundary = (index:number) => {
    if (bundle.schedule_unit === 'months') {
      const first = new Date(anchor);
      first.setUTCDate(1);
      first.setUTCFullYear(anchor.getUTCFullYear(),anchor.getUTCMonth()+index*interval);
      const lastDay = new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
      first.setUTCDate(Math.min(anchor.getUTCDate(),lastDay));
      return first;
    }
    return new Date(anchor.getTime()+index*interval*(bundle.schedule_unit==='weeks'?7:1)*86400000);
  };
  let index = bundle.schedule_unit==='months'
    ? Math.max(0,Math.floor(((target.getUTCFullYear()-anchor.getUTCFullYear())*12+target.getUTCMonth()-anchor.getUTCMonth())/interval))
    : Math.max(0,Math.floor((target.getTime()-anchor.getTime())/(interval*(bundle.schedule_unit==='weeks'?7:1)*86400000)));
  if(index>0 && boundary(index)>target) index--;
  const from=boundary(index).toISOString().slice(0,10);
  const to=new Date(boundary(index+1).getTime()-86400000).toISOString().slice(0,10);
  return {from,to};
}
