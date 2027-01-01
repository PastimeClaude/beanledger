import { describe, it, expect } from 'vitest';
import { parseWithConfig, parseWithConfigDetails } from './generic';

const shipstationCsv = `"Item - Name","Item - Qty"
"Ethiopia Natural - 10oz","4"
"Guatemala Honey - 5lb","2"
"Sure Thing - 12oz","7"`;

const tradeCsv = `internal_id,size,quantity
Sure Thing,10.9oz,5
Sure Thing,10.9oz,3
Nano Genji,12oz,2
Nano Genji,2lb,1`;

const squareCsv = `Item,Variation,Qty Sold,Net Sales
Ethiopia Natural,10oz Bag,4,$40.00
Guatemala Honey,5lb Bag,2,$100.00`;

describe('parseWithConfig', () => {
  describe('simple column mapping', () => {
    it('parses a two-column CSV', () => {
      const rows = parseWithConfig(shipstationCsv, {
        productNameColumn: 'item - name',
        quantityColumn: 'item - qty'
      });

      expect(rows).toEqual([
        { productName: 'Ethiopia Natural - 10oz', quantity: 4, record: 2 },
        { productName: 'Guatemala Honey - 5lb', quantity: 2, record: 3 },
        { productName: 'Sure Thing - 12oz', quantity: 7, record: 4 }
      ]);
    });

    it('is case-insensitive for column names', () => {
      const rows = parseWithConfig(shipstationCsv, {
        productNameColumn: 'ITEM - NAME',
        quantityColumn: 'ITEM - QTY'
      });

      expect(rows).toHaveLength(3);
      expect(rows[0].productName).toBe('Ethiopia Natural - 10oz');
    });

    it('skips empty lines', () => {
      const csv = `name,qty
Product A,3

Product B,5
`;
      const rows = parseWithConfig(csv, {
        productNameColumn: 'name',
        quantityColumn: 'qty'
      });

      expect(rows).toHaveLength(2);
    });

    it.each(['', '0', '-1', '1.5', '2x', '1e2', '100001'])('rejects invalid quantity %s before aggregation', raw => {
      const config = { productNameColumn:'name', quantityColumn:'qty', aggregate:true };
      expect(() => parseWithConfig(`name,qty\nA,1\nA,${raw}`,config)).toThrow('CSV record 3 has quantity "'+raw+'"');
    });
  });

  describe('template mode', () => {
    it('combines columns with a template', () => {
      const rows = parseWithConfig(squareCsv, {
        productNameColumn: { template: '{item} - {variation}' },
        quantityColumn: 'qty sold'
      });

      expect(rows).toEqual([
        { productName: 'Ethiopia Natural - 10oz Bag', quantity: 4, record: 2 },
        { productName: 'Guatemala Honey - 5lb Bag', quantity: 2, record: 3 }
      ]);
    });

    it('handles template with prefix text', () => {
      const rows = parseWithConfig(tradeCsv, {
        productNameColumn: { template: 'TRADE {internal_id} - {size}' },
        quantityColumn: 'quantity'
      });

      expect(rows).toHaveLength(4);
      expect(rows[0].productName).toBe('TRADE Sure Thing - 10.9oz');
    });

    it('handles single column in template', () => {
      const rows = parseWithConfig(shipstationCsv, {
        productNameColumn: { template: '{item - name}' },
        quantityColumn: 'item - qty'
      });

      expect(rows).toHaveLength(3);
      expect(rows[0].productName).toBe('Ethiopia Natural - 10oz');
    });

    it('throws when template references missing column', () => {
      const csv = `name,qty
Product A,3`;

      expect(() => parseWithConfig(csv, {
        productNameColumn: { template: '{name} - {missing}' },
        quantityColumn: 'qty'
      })).toThrow('Column(s) not found');
    });
  });

  describe('aggregation', () => {
    it('sums quantities for duplicate product names', () => {
      const rows = parseWithConfig(tradeCsv, {
        productNameColumn: { template: 'TRADE {internal_id} - {size}' },
        quantityColumn: 'quantity',
        aggregate: true
      });

      expect(rows).toEqual([
        { productName: 'TRADE Sure Thing - 10.9oz', quantity: 8 },
        { productName: 'TRADE Nano Genji - 12oz', quantity: 2 },
        { productName: 'TRADE Nano Genji - 2lb', quantity: 1 }
      ]);
    });

    it('does not aggregate when flag is false', () => {
      const rows = parseWithConfig(tradeCsv, {
        productNameColumn: { template: 'TRADE {internal_id} - {size}' },
        quantityColumn: 'quantity',
        aggregate: false
      });

      expect(rows).toHaveLength(4);
    });

    it('aggregates with simple column mapping', () => {
      const csv = `name,qty
Coffee A,3
Coffee B,2
Coffee A,5`;
      const rows = parseWithConfig(csv, {
        productNameColumn: 'name',
        quantityColumn: 'qty',
        aggregate: true
      });

      expect(rows).toEqual([
        { productName: 'Coffee A', quantity: 8 },
        { productName: 'Coffee B', quantity: 2 }
      ]);
    });
  });

  describe('error handling', () => {
    it('throws on empty CSV', () => {
      expect(() => parseWithConfig('', {
        productNameColumn: 'name',
        quantityColumn: 'qty'
      })).toThrow('at least a header');
    });

    it('throws on header-only CSV', () => {
      expect(() => parseWithConfig('name,qty', {
        productNameColumn: 'name',
        quantityColumn: 'qty'
      })).toThrow('at least a header');
    });

    it('throws when product name column not found', () => {
      expect(() => parseWithConfig(shipstationCsv, {
        productNameColumn: 'nonexistent',
        quantityColumn: 'item - qty'
      })).toThrow('not found');
    });

    it('throws when quantity column not found', () => {
      expect(() => parseWithConfig(shipstationCsv, {
        productNameColumn: 'item - name',
        quantityColumn: 'nonexistent'
      })).toThrow('not found');
    });

    it('throws when template references missing column', () => {
      expect(() => parseWithConfig(shipstationCsv, {
        productNameColumn: { template: '{item - name} - {bogus}' },
        quantityColumn: 'item - qty'
      })).toThrow('not found');
    });

    it('returns empty array when no rows have product names', () => {
      const csv = `name,qty
,3
,abc
,`;
      const rows = parseWithConfig(csv, {
        productNameColumn: 'name',
        quantityColumn: 'qty'
      });

      expect(rows).toEqual([]);
    });
  });

  describe('rows with no quantity', () => {
    const config = { productNameColumn: 'name', quantityColumn: 'qty' };
    it('block the import and name every record', () => {
      expect(() => parseWithConfig('name,qty\nA,1\nB,0\nC,\nD,2', config)).toThrow('CSV records 3 and 4 have no quantity');
    });
    it('are left out, and noted, when the operator chose to skip them', () => {
      const skipped: number[] = [];
      const parsed = parseWithConfigDetails('name,qty\nA,1\nB,0\nC,\nD,2', config, false, () => false, { skipRecords: [3, 4], skipped });
      expect(parsed.rows.map(r => r.productName)).toEqual(['A', 'D']);
      expect(skipped).toEqual([3, 4]);
    });
    it('still block an empty record the operator did not approve', () => {
      expect(() => parseWithConfigDetails('name,qty\nA,1\nB,0\nC,\nD,2', config, false, () => false, { skipRecords: [3] })).toThrow('CSV record 4 has quantity ""');
    });
    it('never skip a bundle row, approved or not: bundles report their own issue', () => {
      const skipped: number[] = [];
      const parsed = parseWithConfigDetails('name,qty\nA,1\nB,0\nSub,0', config, true, name => name === 'Sub', { skipRecords: [3, 4], skipped });
      expect(skipped).toEqual([3]);
      expect(parsed.names.map(n => [n.record, n.cleaned])).toEqual([[2, 'A'], [4, 'Sub']]);
    });
    it('still reject malformed quantities when skipping', () => {
      expect(() => parseWithConfigDetails('name,qty\nA,0\nB,1.5', config, false, () => false, { skipRecords: [2] })).toThrow('record 3 has quantity "1.5"');
    });
  });
});
