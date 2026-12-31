import { quantity as readQuantity, combinedQuantity, emptyQuantities } from '../quantity';
import type { CsvRow } from '../types';
import { type CsvFormat, parseCsv, formatBatchSize } from './types';

/**
 * TRADE batch format: aggregates rows by internal_id + size.
 * Expected headers: internal_id, size, quantity
 */
export const tradeFormat: CsvFormat = {
  id: 'trade',
  name: 'TRADE Batch',
  description: 'Aggregated batch export from TRADE (internal_id, size, quantity)',

  detect(headers) {
    return (
      headers.includes('internal_id') &&
      headers.includes('size') &&
      headers.includes('quantity')
    );
  },

  parse(csvText, opts) {
    const records = parseCsv(csvText);
    if (records.length < 2) {
      throw new Error('CSV must have at least a header and one data row');
    }

    const headers = records[0].map((h) => h.toLowerCase());
    const internalIdCol = headers.indexOf('internal_id');
    const sizeCol = headers.indexOf('size');
    const quantityCol = headers.indexOf('quantity');

    const tally = new Map<string, number>();
    const empty = emptyQuantities(opts);

    for (const [index, cols] of records.slice(1).entries()) {
      const internalId = cols[internalIdCol];
      const size = cols[sizeCol];
      if (!internalId || !size) continue;
      const raw = cols[quantityCol] ?? '';
      if (empty.skip(raw, index + 2)) continue;
      const qty = readQuantity(raw, index + 2);

      const sku = `TRADE ${internalId} - ${formatBatchSize(size)}`;
      tally.set(sku, combinedQuantity(tally.get(sku) ?? 0, qty, index + 2));
    }
    empty.finish();

    return Array.from(tally.entries()).map(([productName, quantity]) => ({
      productName,
      quantity
    }));
  }
};
