import { describe, expect, it } from 'vitest';
import { leftoverKey } from './blends';
import { applyShelf, applyShelfByDay, readBagged, sealedDefaults, shelfKey, shelfMap, splitShelfKey } from './shelf';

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

describe('sealedDefaults', () => {
  const products = [{ id: 'p12', group_id: 'g', lbs: 0.75 }, { id: 'p2', group_id: 'blend', lbs: 2 }];
  it('takes sealed weight off a single coffee', () => {
    const r = sealedDefaults([{ id: 'g', predictedLeftover: 14, components: [] }], products, { 'p12|': 4 });
    expect(r.defaults).toEqual({ g: 11 });
    expect(r.sealedLbs).toEqual({ g: 3 });
    expect(r.shortages).toEqual([]);
  });
  it('uses blended coffee first, then each component by recipe %', () => {
    const blend = (blended: number) => [{ id: 'blend', predictedLeftover: blended, components: [
      { id: 'a', pct: 80, predictedLeftover: 14.6 }, { id: 'b', pct: 20, predictedLeftover: 16.4 }] }];
    // 5 × 2 lb = 10 lb, none blended: 8 lb of A, 2 lb of B.
    const none = sealedDefaults(blend(0), products, { 'p2|': 5 });
    expect(none.defaults.blend).toBe(0);
    expect(none.defaults[leftoverKey('blend','a')]).toBeCloseTo(6.6);
    expect(none.defaults[leftoverKey('blend','b')]).toBeCloseTo(14.4);
    expect(none.shortages).toEqual([]);
    // 4 lb blended covers part; the other 6 lb splits 4.8 / 1.2.
    const some = sealedDefaults(blend(4), products, { 'p2|': 5 });
    expect(some.defaults.blend).toBe(0);
    expect(some.defaults[leftoverKey('blend','a')]).toBeCloseTo(9.8);
    expect(some.defaults[leftoverKey('blend','b')]).toBeCloseTo(15.2);
  });
  it('floors a short coffee at zero and reports it', () => {
    const r = sealedDefaults([{ id: 'blend', predictedLeftover: 0, components: [
      { id: 'a', pct: 80, predictedLeftover: 5 }, { id: 'b', pct: 20, predictedLeftover: 16 }] }], products, { 'p2|': 5 });
    expect(r.defaults[leftoverKey('blend','a')]).toBe(0);
    expect(r.shortages).toEqual([{ groupId: 'blend', componentId: 'a', shortLbs: expect.closeTo(3) }]);
    const single = sealedDefaults([{ id: 'g', predictedLeftover: 1, components: [] }], products, { 'p12|': 4 });
    expect(single.defaults.g).toBe(0);
    expect(single.shortages).toEqual([{ groupId: 'g', componentId: null, shortLbs: 2 }]);
  });
});
