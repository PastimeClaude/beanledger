import { quantity as readQuantity, combinedQuantity, emptyQuantities, type QuantityOptions } from '../quantity';
import type { CsvRow } from '../types';
import { parseCsv } from './types';
import { compileNameRules, NameRuleError } from './name-rules';
import type { GrindConfig } from '../grind';

/**
 * Product name field specification.
 * Simple: a single column name.
 * Template: combine multiple columns using {column_name} placeholders.
 */
export type ProductNameSpec =
  | string
  | { template: string };

/**
 * Configuration for the generic CSV format parser.
 * All user-defined formats and built-in formats (stored in the database)
 * share this config shape.
 */
export interface GenericFormatConfig {
  /** Column name or template for the product identifier */
  productNameColumn: ProductNameSpec;
  /** Header name of the column containing the quantity */
  quantityColumn: string;
  /** When true, sum quantities for rows with the same product name */
  aggregate?: boolean;
  nameCleanupRules?: string[];
  grind?: GrindConfig;
}

/**
 * Resolve a product name from a row of columns using the spec.
 * For a simple string, returns the value at that column index.
 * For a template, replaces all {column_name} placeholders with column values.
 */
function resolveProductName(
  spec: ProductNameSpec,
  cols: string[],
  headerIndex: Map<string, number>
): string {
  if (typeof spec === 'string') {
    const idx = headerIndex.get(spec.toLowerCase().trim());
    return idx !== undefined ? cols[idx] : '';
  }

  return spec.template.replace(/\{([^}]+)\}/g, (_match, colName: string) => {
    const idx = headerIndex.get(colName.toLowerCase().trim());
    return idx !== undefined ? cols[idx] : '';
  }).trim();
}

/**
 * Validate that all columns referenced by the config exist in the headers.
 * Returns an array of missing column names (empty if all valid).
 */
function validateColumns(
  spec: ProductNameSpec,
  qtyColumn: string,
  headerIndex: Map<string, number>
): string[] {
  const missing: string[] = [];

  if (typeof spec === 'string') {
    if (!headerIndex.has(spec.toLowerCase().trim())) {
      missing.push(spec);
    }
  } else {
    const referenced = [...spec.template.matchAll(/\{([^}]+)\}/g)].map(m => m[1]);
    for (const col of referenced) {
      if (!headerIndex.has(col.toLowerCase().trim())) {
        missing.push(col);
      }
    }
  }

  if (!headerIndex.has(qtyColumn.toLowerCase().trim())) {
    missing.push(qtyColumn);
  }

  return missing;
}

/**
 * Parse a CSV using the given column mapping config.
 *
 * The config names columns by their header text (case-insensitive, trimmed).
 * Product name can be a single column or a template combining multiple columns.
 * Rows with missing or invalid values are skipped. If `aggregate` is true,
 * rows sharing the same product name are summed.
 */
export interface NameChange {
  record: number;
  original: string;
  cleaned: string;
  quantity: number;
  grindText?: string;
}

export function parseWithConfig(csvText: string, config: GenericFormatConfig): CsvRow[] {
  return parseWithConfigDetails(csvText, config).rows;
}

export function parseWithConfigDetails(
  csvText: string,
  config: GenericFormatConfig,
  preserveSourceQuantities = false,
  isBundle: (name: string) => boolean = () => false,
  opts?: QuantityOptions
): { rows: CsvRow[]; names: NameChange[] } {
  const cleanName = compileNameRules(config.nameCleanupRules);
  const names: NameChange[] = [];
  const records = parseCsv(csvText);
  if (records.length < 2) {
    throw new Error('CSV must have at least a header and one data row');
  }

  const headers = records[0].map((h) => h.toLowerCase());
  const headerIndex = new Map(headers.map((h, i) => [h, i]));

  const missing = validateColumns(config.productNameColumn, config.quantityColumn, headerIndex);
  if (missing.length > 0) {
    throw new Error(`Column(s) not found in CSV headers: ${missing.join(', ')}`);
  }

  const qtyCol = headerIndex.get(config.quantityColumn.toLowerCase().trim())!;
  const grindColumn = config.grind?.column?.toLowerCase().trim();
  const grindCol = grindColumn ? headerIndex.get(grindColumn) : undefined;
  if (grindColumn && grindCol === undefined) throw new Error(`Grind column not found in CSV headers: ${config.grind!.column}`);

  const rows: CsvRow[] = [];
  const tally = new Map<string, number>();
  const empty = emptyQuantities(opts);

  for (const [index, cols] of records.slice(1).entries()) {
    const original = resolveProductName(config.productNameColumn, cols, headerIndex);
    const raw = cols[qtyCol] ?? '';

    if (!original) continue;
    const productName = cleanName(original);
    const grindText = grindCol === undefined ? undefined : (cols[grindCol] ?? '');
    // A blank or 0 on a named row blocks the import unless the operator
    // approved skipping that record. Bundle rows always keep their own
    // diagnostics, whatever was approved, so a skip never reaches them.
    const bundleRow = preserveSourceQuantities && isBundle(productName);
    if (!bundleRow && empty.skip(raw, index + 2)) continue;
    // Bundle expansion reports its own per-record errors. Never truncate
    // malformed input or turn a blank into a valid count.
    let qty: number;
    try { qty = readQuantity(raw, index + 2); }
    catch (err) {
      if (!preserveSourceQuantities || !isBundle(productName)) throw err;
      names.push({ record: index + 2, original, cleaned: productName, quantity: NaN, grindText });
      continue;
    }
    if (!productName.trim()) {
      throw new NameRuleError(`CSV record ${index + 2}: cleanup removed the entire product name. Adjust the rules before importing.`);
    }
    names.push({ record: index + 2, original, cleaned: productName, quantity: qty, grindText });

    if (config.aggregate) {
      tally.set(productName, combinedQuantity(tally.get(productName) ?? 0, qty, index + 2));
    } else {
      // The record number goes with every row, so later totals can name it.
      rows.push({ productName, quantity: qty, record: index + 2, ...(grindText === undefined ? {} : { grindText }) });
    }
  }

  empty.finish();

  if (config.aggregate) {
    return { names, rows: Array.from(tally.entries()).map(([productName, quantity]) => ({
      productName,
      quantity
    })) };
  }

  return { rows, names };
}
