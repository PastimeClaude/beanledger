import { describe, it, expect } from 'vitest';
import { batchSizeMap, calcGroup, type BatchSize } from './calc';
import type { Order, Product, RoastGroup } from './types';

const sizes: Record<string, BatchSize> = batchSizeMap([
  { batch_type: 'standard', weight_lbs: 20, sizing: 'fixed' },
  { batch_type: 'sure thing', weight_lbs: 30, sizing: 'dynamic', min_lbs: 10, max_lbs: 30, round_lbs: 0.1 }
]);
const origin = (batch_type = 'standard'): RoastGroup => ({
  id: 'mx', label: 'Mexico', batch_type, roast_loss_pct: 15, type: 'single_origin', components: [], active: true, created_at: '2026-01-01'
});
const product: Product = { id: 'mx5', name: 'Mexico 5lb', lbs: 5, group_id: 'mx', active: true, created_at: '2026-01-01' };
const orders = (qty: number): Order[] => (qty ? [{ id: 'o1', product_id: 'mx5', qty, production_date: '2026-12-28' }] : []);

describe('extra batches', () => {
  it('add whole batches on top of the plan and their roasted weight to the leftover', () => {
    // 40 lb ordered, 3 on hand: 37 roasted, 3 batches of 20 green, 14 lb left.
    const plain = calcGroup(origin(), orders(8), [product], 3, sizes);
    expect(plain).toMatchObject({ batchesUp: 3, plannedBatches: 3, extraBatches: 0 });
    expect(plain.predictedLeftover).toBeCloseTo(14, 6);
    const ahead = calcGroup(origin(), orders(8), [product], 3, sizes, {}, { mx: 2 });
    expect(ahead).toMatchObject({ batchesUp: 5, plannedBatches: 3, extraBatches: 2, greenRoasted: 100 });
    expect(ahead.extraRoasted).toBeCloseTo(34, 6);
    expect(ahead.predictedLeftover).toBeCloseTo(48, 6);
  });

  it('keep stock the orders do not use, with or without extras', () => {
    // 15 lb ordered, 16 on hand: no roast, 1 lb carries.
    expect(calcGroup(origin(), orders(3), [product], 16, sizes).predictedLeftover).toBeCloseTo(1, 6);
    expect(calcGroup(origin(), orders(3), [product], 16, sizes, {}, { mx: 1 }).predictedLeftover).toBeCloseTo(18, 6);
    // No orders at all: roasting ahead still adds to what's on hand.
    expect(calcGroup(origin(), orders(0), [product], 4, sizes, {}, { mx: 1 }).predictedLeftover).toBeCloseTo(21, 6);
  });

  it('use the largest size for a dynamic batch size', () => {
    const ahead = calcGroup(origin('sure thing'), orders(4), [product], 0, sizes, {}, { mx: 1 });
    expect(ahead.extraBatchSize).toBe(30);
    expect(ahead.extraRoasted).toBeCloseTo(25.5, 6);
  });

  it('go on a component of a post-roast blend', () => {
    const blend: RoastGroup = { ...origin(), id: 'wl', type: 'blend', blend_method: 'post',
      components: [{ id: 'br', name: 'Brazil', pct: 50, loss_pct: null }, { id: 'co', name: 'Colombia', pct: 50, loss_pct: null }] };
    const p: Product = { ...product, id: 'wl5', group_id: 'wl' };
    const o: Order[] = [{ id: 'o', product_id: 'wl5', qty: 2, production_date: '2026-12-28' }];
    const base = calcGroup(blend, o, [p], 0, sizes);
    const ahead = calcGroup(blend, o, [p], 0, sizes, {}, { br: 1 });
    const br = ahead.components.find((c) => c.id === 'br')!;
    expect(br).toMatchObject({ plannedBatches: 1, extraBatches: 1, batchesUp: 2 });
    expect(br.predictedLeftover - base.components[0].predictedLeftover).toBeCloseTo(17, 6);
    expect(ahead.components.find((c) => c.id === 'co')!.extraBatches).toBe(0);
    expect(ahead).toMatchObject({ batchesUp: 3, extraBatches: 1 });
    // The blend itself is mixed to order, so its own leftover doesn't change.
    expect(ahead.predictedLeftover).toBe(base.predictedLeftover);
  });

  it('ignore anything but a positive whole number', () => {
    expect(calcGroup(origin(), orders(8), [product], 3, sizes, {}, { mx: -2 }).batchesUp).toBe(3);
    expect(calcGroup(origin(), orders(8), [product], 3, sizes, {}, { mx: 1.7 }).batchesUp).toBe(4);
  });
});
