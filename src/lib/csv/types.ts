import type { Product } from '../types';

export interface CsvRow {
  productName: string;
  quantity: number;
  /** CSV record number (header is 1), when known */
  record?: number;
  /** Text of the format's grind column, when it has one */
  grindText?: string;
}

export interface MatchResult {
  productName: string;
  quantity: number;
  matchedProduct: Product | null;
  confidence: 'exact' | 'alias' | 'fuzzy' | 'none';
  /** NULL = Whole Bean */
  grind?: string | null;
  grindSource?: 'name' | 'column' | null;
  grindConflict?: { name: string; column: string } | null;
  /** Key of an open grind question for this line */
  grindQuestion?: string | null;
  /** A question about a word in the name is open, so the name isn't settled yet */
  grindNamePending?: boolean;
  /** CSV name before the grind came off */
  sourceName?: string;
}
