import type { RoastGroup, Product, Order, BlendMethod, BatchOverride } from './types';
import { blendMethodOf } from './blends';

/** One post-roast component: roasted and leftover-tracked on its own. */
export interface ComponentCalc {
  id: string;
  name: string;
  pct: number;
  roastLossPct: number;
  /** Roasted lbs of this coffee that go into today's blend. */
  share: number;
  /** Part of the share covered by this component's leftover. */
  fromLeftover: number;
  /** Roasted lbs still to roast (share minus leftover used). */
  neededRoasted: number;
  /** Green lbs to roast. */
  needed: number;
  batches: number;
  batchesUp: number;
  /** Green lbs in each of this component's batches. */
  batchSize: number;
  /** Batches the orders need. batchesUp adds any extra on top. */
  plannedBatches: number;
  /** Batches roasted ahead, each at the largest size. */
  extraBatches: number;
  extraBatchSize: number;
  /** Roasted lbs the extra batches add to the predicted leftover. */
  extraRoasted: number;
  predictedLeftover: number;
}

/** One green coffee to scoop into each batch of a pre-roast blend. */
export interface ScoopCalc {
  id: string;
  name: string;
  pct: number;
  perBatch: number;
  total: number;
}

export interface GroupCalc {
  totalLbs: number;
  needed: number;
  neededRoasted: number;
  batches: number;
  batchesUp: number;
  /** Green lbs per batch. Post-roast components each carry their own size. */
  batchWeight: number;
  /** Green lbs that go into the roaster across every batch. */
  greenRoasted: number;
  /** Fixed or dynamic, from the group's batch size. */
  sizing: 'fixed' | 'dynamic';
  /** Post-roast dynamic blends only: extra finished blend made so every
   *  component reaches its minimum batch. It becomes ready-to-bag leftover. */
  scaledUpBy: number;
  roastFactor: number;
  roastLossPct: number;
  /** Batches the orders need. batchesUp adds any extra on top. */
  plannedBatches: number;
  /** Batches roasted ahead (on components, for post-roast blends). */
  extraBatches: number;
  /** Green lbs in each extra batch: the batch size's largest. */
  extraBatchSize: number;
  /** Roasted lbs the extra batches add to the predicted leftover. */
  extraRoasted: number;
  predictedLeftover: number;
  blendMethod: BlendMethod;
  /** Post-roast blends only: each component's roast. */
  components: ComponentCalc[];
  /** Pre-roast blends with components: green to scoop per batch. */
  scoops: ScoopCalc[];
  items: Array<{
    id: string;
    name: string;
    lbs: number;
    group_id: string;
    totalQty: number;
    totalLbs: number;
  }>;
}

/** How a batch size is roasted. A bare number is a fixed weight. */
export type BatchSize =
  | number
  | { sizing: 'fixed' | 'dynamic'; weight_lbs: number; min_lbs?: number | null; max_lbs?: number | null; round_lbs?: number | null };

export const DEFAULT_ROUND_LBS = 0.1;

/** "sivetz 30 · fixed 30.00 lb" or "sure thing · dynamic 10–30 lb", for pickers. */
export function batchSizeLabel(row: BatchOverride, units: 'lbs' | 'kg'): string {
  if (row.sizing === 'dynamic') {
    const n = (v: number | null | undefined) => compact(toUnits(Number(v ?? 0), units), 2);
    return `${row.batch_type} · dynamic ${n(row.min_lbs)}–${n(row.max_lbs)} ${unitLabel(units)}`;
  }
  return `${row.batch_type} · fixed ${formatWeight(Number(row.weight_lbs), units)}`;
}

/** Turn batch size rows from the database into the map calcGroup reads. */
export function batchSizeMap(rows: BatchOverride[]): Record<string, BatchSize> {
  // REAL columns come back as 0.10000000149; trim that noise before rounding.
  const clean = (v: number | null | undefined) => (v == null ? null : Number(Number(v).toPrecision(7)));
  const out: Record<string, BatchSize> = {};
  for (const row of rows) {
    out[row.batch_type] = row.sizing === 'dynamic'
      ? {
          sizing: 'dynamic',
          weight_lbs: clean(row.weight_lbs) ?? 20,
          min_lbs: clean(row.min_lbs),
          max_lbs: clean(row.max_lbs),
          round_lbs: clean(row.round_lbs)
        }
      : clean(row.weight_lbs) ?? 20;
  }
  return out;
}

interface Sizer {
  sizing: 'fixed' | 'dynamic';
  min: number;
  max: number;
  step: number;
}

function sizerFor(size: BatchSize | undefined): Sizer {
  if (size === undefined) return { sizing: 'fixed', min: 20, max: 20, step: 0 };
  if (typeof size === 'number') return { sizing: 'fixed', min: size, max: size, step: 0 };
  if (size.sizing !== 'dynamic') return { sizing: 'fixed', min: size.weight_lbs, max: size.weight_lbs, step: 0 };
  const max = Math.max(0.1, Number(size.max_lbs ?? size.weight_lbs) || 20);
  const min = Math.min(max, Math.max(0, Number(size.min_lbs ?? 0) || 0));
  const step = Number(size.round_lbs ?? DEFAULT_ROUND_LBS) > 0 ? Number(size.round_lbs ?? DEFAULT_ROUND_LBS) : DEFAULT_ROUND_LBS;
  return { sizing: 'dynamic', min, max, step };
}

function roundUp(value: number, step: number): number {
  // Work in whole steps so 14.7 does not become 14.700000000000001 and round again.
  return Math.ceil(Math.round((value / step) * 1e6) / 1e6) * step;
}

/** Legal batch weights must be whole rounding steps inside both bounds. */
export function dynamicBatchBounds(min: number, max: number, step: number): { min: number; max: number } {
  // PostgreSQL REAL retains about seven significant digits.
  min = Number(min.toPrecision(7));
  max = Number(max.toPrecision(7));
  step = Number(step.toPrecision(7));
  const lower = Math.max(1, Math.ceil(Math.round(min / step * 1e6) / 1e6));
  const upper = Math.floor(Math.round(max / step * 1e6) / 1e6);
  if (lower > upper) throw new Error('This batch range contains no weight at the selected rounding increment. Widen the range or choose a smaller increment.');
  return { min: lower * step, max: upper * step };
}

/**
 * How many batches, and how big, to roast `green` lbs. Fixed sizes always
 * roast the full weight. Dynamic sizes use the fewest batches that fit under
 * the max, split evenly, rounded up to the step, never under the min.
 */
export function sizeBatches(green: number, sizer: Sizer): { count: number; size: number } {
  if (sizer.sizing === 'fixed') {
    return { count: green > 0 ? Math.ceil(trunc4(green / sizer.max)) : 0, size: sizer.max };
  }
  if (green <= 0) return { count: 0, size: sizer.min || sizer.max };
  const { min, max } = dynamicBatchBounds(sizer.min, sizer.max, sizer.step);
  const count = Math.max(1, Math.ceil(green / max - 1e-10));
  const size = Math.max(min, roundUp(green / count, sizer.step));
  return { count, size };
}

/** Extra batches are whole and never negative. */
function wholeExtra(value: number | undefined): number {
  return Number.isFinite(value) && (value as number) > 0 ? Math.floor(value as number) : 0;
}

export function calcGroup(
  group: RoastGroup,
  orders: Order[],
  products: Product[],
  leftover: number,
  batchOverrides: Record<string, BatchSize> = {},
  componentLeftovers: Record<string, number> = {},
  /** Extra batches to roast ahead, keyed by group id, or by component id
   *  for a post-roast blend. */
  extraBatches: Record<string, number> = {}
): GroupCalc {
  const sizer = sizerFor(batchOverrides[group.batch_type]);
  const batchWeight = sizer.max;
  const roastLossPct = group.roast_loss_pct ?? 0;
  const roastFactor = Math.max(0.001, 1 - roastLossPct / 100);

  const items = products
    .filter((p) => p.group_id === group.id)
    .map((p) => {
      const totalQty = orders
        .filter((o) => o.product_id === p.id)
        .reduce((s, o) => s + o.qty, 0);
      return { ...p, totalQty, totalLbs: totalQty * p.lbs };
    })
    .filter((p) => p.totalQty > 0);

  const totalLbs = items.reduce((s, i) => s + i.totalLbs, 0);
  const neededRoasted = Math.max(0, totalLbs - leftover);
  const blendMethod = blendMethodOf(group);
  const groupComponents = Array.isArray(group.components) ? group.components : [];

  if (blendMethod === 'post' && groupComponents.length > 0) {
    const parts = groupComponents.map((c) => {
      const loss = c.loss_pct ?? roastLossPct;
      return { c, loss, factor: Math.max(0.001, 1 - loss / 100), onHand: Math.max(0, componentLeftovers[c.id] ?? 0) };
    });
    const greenFor = (p: (typeof parts)[number], blend: number) =>
      Math.max(0, ((blend * p.c.pct) / 100 - p.onHand) / p.factor);

    // Dynamic sizes: a component that needs less than the smallest batch
    // scales the whole blend up, so every coffee stays at its blend % and
    // nothing is left over as a single component.
    let blendRoasted = neededRoasted;
    if (sizer.sizing === 'dynamic' && sizer.min > 0 && neededRoasted > 0) {
      for (const p of parts) {
        const green = greenFor(p, neededRoasted);
        if (green > 0 && green < sizer.min - 1e-9 && p.c.pct > 0) {
          blendRoasted = Math.max(blendRoasted, ((sizer.min * p.factor + p.onHand) * 100) / p.c.pct);
        }
      }
    }
    const scaledUpBy = blendRoasted - neededRoasted;

    // Blended leftover comes off first. The rest splits by blend %, each
    // component uses up its own leftover, then roasts the difference.
    const components = parts.map(({ c, loss, factor, onHand }): ComponentCalc => {
      const share = (blendRoasted * c.pct) / 100;
      const fromLeftover = Math.min(onHand, share);
      const toRoast = share - fromLeftover;
      const green = toRoast > 0 ? toRoast / factor : 0;
      const { count, size } = sizeBatches(green, sizer);
      const extra = wholeExtra(extraBatches[c.id]);
      const extraRoasted = extra * sizer.max * factor;
      const output = count * size * factor + extraRoasted;
      return {
        id: c.id,
        name: c.name,
        pct: c.pct,
        roastLossPct: loss,
        share,
        fromLeftover,
        neededRoasted: toRoast,
        needed: green,
        batches: sizer.sizing === 'fixed' ? trunc4(green / size) : count,
        batchesUp: count + extra,
        batchSize: size,
        plannedBatches: count,
        extraBatches: extra,
        extraBatchSize: sizer.max,
        extraRoasted,
        predictedLeftover: Math.max(0, onHand - fromLeftover + output - toRoast)
      };
    });
    return {
      totalLbs,
      needed: components.reduce((n, c) => n + c.needed, 0),
      neededRoasted: blendRoasted,
      batches: trunc4(components.reduce((n, c) => n + c.batches, 0)),
      batchesUp: components.reduce((n, c) => n + c.batchesUp, 0),
      batchWeight,
      greenRoasted: components.reduce((n, c) => n + c.plannedBatches * c.batchSize + c.extraBatches * c.extraBatchSize, 0),
      sizing: sizer.sizing,
      scaledUpBy,
      roastFactor,
      roastLossPct,
      plannedBatches: components.reduce((n, c) => n + c.plannedBatches, 0),
      extraBatches: components.reduce((n, c) => n + c.extraBatches, 0),
      extraBatchSize: sizer.max,
      extraRoasted: components.reduce((n, c) => n + c.extraRoasted, 0),
      // The blend is mixed to order, so only unused blended stock remains,
      // plus any extra blend made by scaling up.
      predictedLeftover: Math.max(0, leftover - totalLbs) + scaledUpBy,
      blendMethod,
      components,
      scoops: [],
      items
    };
  }

  const neededGreen = roastLossPct > 0 ? neededRoasted / roastFactor : neededRoasted;
  const { count: plannedBatches, size } = sizeBatches(neededGreen, sizer);
  const batches = sizer.sizing === 'fixed' ? trunc4(neededGreen / size) : plannedBatches;
  const extra = wholeExtra(extraBatches[group.id]);
  const batchesUp = plannedBatches + extra;
  const extraRoasted = extra * sizer.max * roastFactor;

  // Predicted leftover: roasted output from the batches minus what the
  // orders still need, plus any stock the orders don't use. Extra batches
  // add all of their roasted weight.
  const roastedOutput = plannedBatches * size * roastFactor;
  const predictedLeftover = Math.max(0, roastedOutput - neededRoasted) + Math.max(0, leftover - totalLbs) + extraRoasted;

  const scoops: ScoopCalc[] =
    group.type === 'blend'
      ? groupComponents.map((c) => ({
          id: c.id,
          name: c.name,
          pct: c.pct,
          perBatch: (size * c.pct) / 100,
          total: ((plannedBatches * size + extra * sizer.max) * c.pct) / 100
        }))
      : [];

  return {
    totalLbs,
    needed: neededGreen,
    neededRoasted,
    batches,
    batchesUp,
    batchWeight: size,
    greenRoasted: plannedBatches * size + extra * sizer.max,
    sizing: sizer.sizing,
    scaledUpBy: 0,
    roastFactor,
    roastLossPct,
    plannedBatches,
    extraBatches: extra,
    extraBatchSize: sizer.max,
    extraRoasted,
    predictedLeftover,
    blendMethod,
    components: [],
    scoops,
    items
  };
}

function trunc4(n: number): number {
  return Math.trunc(n * 10000) / 10000;
}

const LB_PER_KG = 1 / 0.453592; // ~2.20462

/**
 * Format a weight stored in lbs for display in the user's preferred units.
 * The unit suffix is included; pass `false` to omit.
 */
export function formatWeight(
  lbs: number,
  units: 'lbs' | 'kg',
  decimals = 2,
  withUnit = true
): string {
  const value = units === 'kg' ? lbs * 0.453592 : lbs;
  const num = value.toFixed(decimals);
  if (!withUnit) return num;
  return `${num} ${units === 'kg' ? 'kg' : 'lb'}`;
}

function compact(value: number, decimals: number): string {
  return value.toFixed(decimals).replace(/\.?0+$/, '');
}

const GRAMS_PER_LB = 453.59237;

/**
 * Format the capacity of one retail package. Small imperial packages are
 * conventionally labeled in ounces, while small metric packages use grams.
 * Larger values stay in the user's preferred roast-weight unit.
 */
export function formatPackageSize(lbs: number, units: 'lbs' | 'kg'): string {
  return formatPackageSizeGrams(lbs * GRAMS_PER_LB, units);
}

/** Format a normalized packaging capacity stored as whole grams. */
export function formatPackageSizeGrams(grams: number, units: 'lbs' | 'kg'): string {
  if (units === 'kg') {
    const kilograms = grams / 1000;
    return kilograms < 1
      ? `${compact(grams, 1)} g`
      : `${compact(kilograms, 2)} kg`;
  }

  const pounds = grams / GRAMS_PER_LB;
  return pounds < 1
    ? `${compact(pounds * 16, 1)} oz`
    : `${compact(pounds, 2)} lb`;
}

/**
 * Parse a number entered in the user's preferred units back to canonical lbs.
 * Accepts a number or numeric string. Returns NaN if input is empty/invalid.
 */
export function parseWeight(input: number | string, units: 'lbs' | 'kg'): number {
  const n = typeof input === 'number' ? input : parseFloat(input);
  if (!isFinite(n)) return NaN;
  return units === 'kg' ? n / 0.453592 : n;
}

/**
 * Convert lbs into the user's preferred units (numeric, no formatting).
 */
export function toUnits(lbs: number, units: 'lbs' | 'kg'): number {
  return units === 'kg' ? lbs * 0.453592 : lbs;
}

/**
 * The display label for the user's preferred unit (used as input suffix).
 */
export function unitLabel(units: 'lbs' | 'kg'): string {
  return units === 'kg' ? 'kg' : 'lb';
}

export { LB_PER_KG };
