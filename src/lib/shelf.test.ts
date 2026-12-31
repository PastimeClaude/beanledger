import { describe, expect, it } from 'vitest';
import { applyShelf, applyShelfByDay, readBagged, shelfKey, shelfMap, splitShelfKey } from './shelf';

describe('shelf keys', () => {
  it('round-trips product and grind, with Whole Bean as empty', () => {
    expect(shelfKey('p1', null)).toBe('p1|');
    expect(splitShelfKey('p1|')).toEqual({ productId: 'p1', grind: null });
    expect(splitShelfKey('p1|French Press')).toEqual({ productId: 'p1', grind: 'French Press' });
    expect(shelfMap([{ product_id: 'p1', grind: null, qty: 2 }, { product_id: 'p2', grind: 'Drip', qty: 0 }])).toEqual({ 'p1|': 2 });
  });
});

describe('applyShelf', () => {
  const orders = [
    { product_id: 'p1', qty: 4, grind: null },
    { product_id: 'p1', qty: 2, grind: 'Espresso' },
    { product_id: 'p1', qty: 3, grind: null },
    { product_id: 'p2', qty: 1, grind: null }
  ];
  it('fills the same product and grind first, across orders', () => {
    const r = applyShelf(orders, { 'p1|': 5, 'p1|Espresso': 1 });
    expect(r.orders).toEqual([
      { product_id: 'p1', qty: 1, grind: 'Espresso' },
      { product_id: 'p1', qty: 2, grind: null },
      { product_id: 'p2', qty: 1, grind: null }
    ]);
    expect(r.used).toEqual({ 'p1|': 5, 'p1|Espresso': 1 });
  });
  it('never fills a different grind and leaves extra bags unused', () => {
    const r = applyShelf(orders, { 'p2|Drip': 3, 'p2|': 9 });
    expect(r.used).toEqual({ 'p2|': 1 });
    expect(r.orders.find(o => o.product_id === 'p2')).toBeUndefined();
    expect(r.orders.filter(o => o.product_id === 'p1')).toHaveLength(3);
  });
  it('leaves orders alone with an empty shelf', () => {
    expect(applyShelf(orders, {}).orders).toEqual(orders);
  });
});

describe('readBagged', () => {
  it('keeps positive whole counts and drops zeros', () => {
    expect(readBagged({ 'p1|': 2, 'p1|Drip': 0 })).toEqual({ 'p1|': 2 });
    expect(readBagged(undefined)).toBeUndefined();
  });
  it('rejects bad counts and keys', () => {
    expect(() => readBagged({ 'p1|': 1.5 })).toThrow();
    expect(() => readBagged({ 'p1|': -1 })).toThrow();
    expect(() => readBagged({ '|Drip': 1 })).toThrow();
    expect(() => readBagged({ [`p1|${'x'.repeat(41)}`]: 1 })).toThrow();
    expect(() => readBagged([])).toThrow();
  });
});

describe('applyShelfByDay', () => {
  it('uses each day\'s own shelf, never another day\'s', () => {
    const orders = [
      { product_id: 'p1', qty: 4, grind: null, production_date: '2026-12-28' },
      { product_id: 'p1', qty: 4, grind: null, production_date: '2026-12-29T08:00:00.000Z' }
    ];
    const r = applyShelfByDay(orders, { '2026-12-29': { 'p1|': 6 } });
    expect(r.orders).toEqual([orders[0]]);
    expect(r.usedByDay).toEqual({ '2026-12-29': { 'p1|': 4 } });
  });
});
