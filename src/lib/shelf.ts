import type { Order } from './types';

/**
 * Bagged overage: bags filled and sealed at the end of a roast day. They fill
 * the next roast day's orders for the same product and grind first, and only
 * for that one day. Unused bags go back to zero, like bulk leftover, and they
 * never turn into bulk weight.
 */

/** Product id and grind (empty for Whole Bean). Product ids never contain "|". */
export const shelfKey = (productId: string, grind?: string | null) => `${productId}|${grind ?? ''}`;

export function splitShelfKey(key: string): { productId: string; grind: string | null } {
  const at = key.indexOf('|');
  if (at < 0) return { productId: key, grind: null };
  const grind = key.slice(at + 1);
  return { productId: key.slice(0, at), grind: grind || null };
}

export interface ShelfItem { product_id: string; grind: string | null; qty: number }

export const shelfMap = (items: ShelfItem[]): Record<string, number> =>
  Object.fromEntries(items.filter(i => i.qty > 0).map(i => [shelfKey(i.product_id, i.grind), i.qty]));

/**
 * Take shelf bags off a day's orders. Returns the orders that still need
 * roasting (an order fully covered by the shelf drops out) and how many shelf
 * bags each product and grind used. Bags beyond the orders stay unused.
 */
export function applyShelf<O extends Pick<Order, 'product_id' | 'qty' | 'grind'>>(
  orders: O[],
  shelf: Record<string, number>
): { orders: O[]; used: Record<string, number> } {
  const left = { ...shelf };
  const used: Record<string, number> = {};
  const out: O[] = [];
  for (const order of orders) {
    const key = shelfKey(order.product_id, order.grind);
    const take = Math.min(order.qty, Math.max(0, left[key] ?? 0));
    if (take > 0) {
      left[key] -= take;
      used[key] = (used[key] ?? 0) + take;
    }
    if (order.qty - take > 0) out.push(take ? { ...order, qty: order.qty - take } : order);
  }
  return { orders: out, used };
}

/** Validate bagged counts from the finish dialog: shelf key → whole bags, 0 to 10000. */
export function readBagged(value: unknown): Record<string, number> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('bagged must be an object of bag counts.');
  const out: Record<string, number> = {};
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 2000) throw new Error('Too many bagged lines.');
  for (const [key, qty] of entries) {
    const { productId, grind } = splitShelfKey(key);
    if (!productId || productId.length > 100 || (grind && grind.length > 40)) throw new Error('Each bagged line needs a product and a grind of up to 40 characters.');
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 0 || qty > 10000) throw new Error('Bag counts must be whole numbers from 0 to 10000.');
    if (qty > 0) out[shelfKey(productId, grind)] = qty;
  }
  return out;
}

/**
 * applyShelf for a run of days: each day's orders use that day's shelf only,
 * since bags cover one roast day. Returns the orders left to roast across the
 * days and the shelf bags used per day.
 */
export function applyShelfByDay<O extends Pick<Order, 'product_id' | 'qty' | 'grind' | 'production_date' | 'production_day'>>(
  orders: O[],
  shelfByDay: Record<string, Record<string, number>>
): { orders: O[]; usedByDay: Record<string, Record<string, number>> } {
  const byDay = new Map<string, O[]>();
  for (const order of orders) {
    const day = order.production_day ?? String(order.production_date).slice(0, 10);
    const list = byDay.get(day);
    if (list) list.push(order); else byDay.set(day, [order]);
  }
  const out: O[] = [];
  const usedByDay: Record<string, Record<string, number>> = {};
  for (const [day, dayOrders] of byDay) {
    const { orders: left, used } = applyShelf(dayOrders, shelfByDay[day] ?? {});
    out.push(...left);
    if (Object.keys(used).length) usedByDay[day] = used;
  }
  return { orders: out, usedByDay };
}
