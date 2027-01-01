export const MAX_QUANTITY = 100_000;

export function quantity(raw: string, record: number): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > MAX_QUANTITY) {
    throw new Error(`CSV record ${record} has quantity ${JSON.stringify(raw)}. Enter a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  return n;
}

export function combinedQuantity(previous: number, added: number, record: number): number {
  if (previous + added > MAX_QUANTITY) {
    throw new Error(`CSV record ${record} adds ${added} to ${previous}, exceeding ${MAX_QUANTITY} bags per line.`);
  }
  return previous + added;
}

/**
 * Which rows with no quantity (blank or 0) the operator agreed to skip, by
 * record number, and where to note the ones skipped. Any other such row
 * still blocks the import.
 */
export type QuantityOptions = { skipRecords?: readonly number[]; skipped?: number[] };

export const isEmptyQuantity = (raw: string) => raw === '' || /^0+$/.test(raw);

/** Named product rows with a blank or 0 quantity. Blocked unless the operator chose to skip them. */
export class EmptyQuantityError extends Error {
  constructor(readonly rows: { record: number; raw: string }[]) {
    const records = rows.map((r) => r.record);
    super(rows.length === 1
      ? `CSV record ${records[0]} has quantity ${JSON.stringify(rows[0].raw)}. Enter a quantity, or skip rows with no quantity.`
      : `CSV records ${records.slice(0, -1).join(', ')} and ${records.at(-1)} have no quantity. Enter quantities, or skip rows with no quantity.`);
  }
  get records() { return this.rows.map((r) => r.record); }
}

/**
 * Tracks blank and 0 quantities through a parse. skip() is true for such a
 * row, so the caller leaves it out. finish() then throws for every one of
 * them the operator didn't approve, by record number.
 */
export function emptyQuantities(opts?: QuantityOptions) {
  const found: { record: number; raw: string }[] = [];
  const approved = new Set(opts?.skipRecords ?? []);
  return {
    skip(raw: string, record: number) {
      if (!isEmptyQuantity(raw)) return false;
      if (approved.has(record)) opts?.skipped?.push(record);
      else found.push({ record, raw });
      return true;
    },
    finish() {
      if (found.length) throw new EmptyQuantityError(found);
    }
  };
}
