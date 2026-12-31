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
