/**
 * Grind detection for CSV imports.
 *
 * A ground bag is the same product as its whole bean bag. The grind is a note
 * on the order, used by the pick list. Each CSV format keeps its own grind
 * words, learned from the roaster's answers on the import preview.
 */

export const WHOLE_BEAN = 'Whole Bean';

export interface GrindConfig {
  /** Look for the grind in the product name */
  fromName: boolean;
  /** Header of a column that holds the grind (or a variant string containing it) */
  column: string | null;
  /** Grind name → normalized spellings this format has seen */
  words: Record<string, string[]>;
  /** Normalized words the roaster said are not grinds */
  notGrinds: string[];
}

/** Offered when a format turns grind detection on. */
export const STARTER_GRINDS: Record<string, string[]> = {
  [WHOLE_BEAN]: ['whole bean', 'wholebean', 'whole beans', 'whole', 'wb', 'beans'],
  Espresso: ['espresso', 'fine'],
  Drip: ['drip', 'auto drip', 'automatic drip', 'drip coffee maker', 'medium'],
  'Pour Over': ['pour over', 'pourover', 'cone', 'v60', 'chemex'],
  'French Press': ['french press', 'coarse', 'press'],
  AeroPress: ['aeropress', 'aero press'],
  'Moka Pot': ['moka', 'moka pot'],
  'Cold Brew': ['cold brew', 'extra coarse']
};

export class GrindConfigError extends Error {}

/** Lowercase, drop a leading "Grind:" style label and punctuation, squeeze spaces. */
export function normalizeGrind(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^\s*grind(\s*type)?\s*[:=\-]?\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const SIZE = /^\d+(\.\d+)?\s*(oz|ounces?|lb|lbs|pounds?|g|grams?|kg)\.?$/i;
const TRAILING_SIZE = /^(.*?\d+(?:\.\d+)?\s*(?:oz|lb|lbs|g|kg)\.?)\s+(.+)$/i;

export function validateGrindConfig(value: unknown): GrindConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new GrindConfigError('grind settings must be an object');
  const v = value as Record<string, unknown>;
  const fromName = v.fromName === true;
  let column: string | null = null;
  if (v.column !== undefined && v.column !== null && v.column !== '') {
    if (typeof v.column !== 'string' || v.column.length > 200) throw new GrindConfigError('Choose a grind column of up to 200 characters.');
    column = v.column.trim();
  }
  const rawWords = v.words ?? {};
  if (typeof rawWords !== 'object' || Array.isArray(rawWords)) throw new GrindConfigError('grind words must be an object');
  const entries = Object.entries(rawWords as Record<string, unknown>);
  if (entries.length > 50) throw new GrindConfigError('Use at most 50 grinds.');
  const words: Record<string, string[]> = { [WHOLE_BEAN]: [] };
  const taken = new Set<string>();
  for (const [rawName, spellings] of entries) {
    const name = rawName.trim();
    if (!name || name.length > 40) throw new GrindConfigError('Grind names need 1 to 40 characters.');
    const existing = Object.keys(words).find(k => normalizeGrind(k) === normalizeGrind(name));
    const key = existing ?? name;
    words[key] ??= [];
    if (!Array.isArray(spellings) || spellings.length > 40) throw new GrindConfigError(`${name}: use at most 40 spellings.`);
    for (const s of spellings) {
      if (typeof s !== 'string' || s.length > 80) throw new GrindConfigError(`${name}: spellings need up to 80 characters.`);
      const n = normalizeGrind(s);
      if (!n || taken.has(n)) continue;
      taken.add(n); words[key].push(n);
    }
  }
  const rawNot = v.notGrinds ?? [];
  if (!Array.isArray(rawNot) || rawNot.length > 200) throw new GrindConfigError('Keep at most 200 "not a grind" words.');
  const notGrinds = [...new Set(rawNot.filter((s): s is string => typeof s === 'string' && s.length <= 80).map(normalizeGrind).filter(n => n && !taken.has(n)))];
  return { fromName, column, words, notGrinds };
}

function lev(a: string, b: string): number {
  if (!a.length || !b.length) return a.length || b.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const sortWords = (s: string) => s.split(' ').sort().join(' ');

export type Lookup = { grind: string; kind: 'exact' | 'fuzzy' } | { grind: null; kind: 'unknown' } | { grind: null; kind: 'ignored' };

/** What one piece of text means to this format. */
export function lookupGrind(config: GrindConfig, text: string): Lookup {
  const n = normalizeGrind(text);
  if (!n) return { grind: null, kind: 'ignored' };
  if (config.notGrinds.includes(n)) return { grind: null, kind: 'ignored' };
  for (const [grind, spellings] of Object.entries(config.words)) {
    if (normalizeGrind(grind) === n || spellings.includes(n)) return { grind, kind: 'exact' };
  }
  if (n.length < 3) return { grind: null, kind: 'unknown' };
  let best: string | null = null, bestDistance = Infinity;
  for (const [grind, spellings] of Object.entries(config.words)) {
    for (const s of [normalizeGrind(grind), ...spellings]) {
      if (s.length < 3) continue;
      const d = Math.min(lev(n, s), lev(sortWords(n), sortWords(s)));
      if (d <= (s.length <= 5 ? 1 : 2) && d < bestDistance) { bestDistance = d; best = grind; }
    }
  }
  return best ? { grind: best, kind: 'fuzzy' } : { grind: null, kind: 'unknown' };
}

/** loose: trailing words with no separator. Only used when what's left is a known product. */
interface Candidate { raw: string; rest: string; loose?: boolean; labelled?: boolean }

const NAME_SEP = /(\s+[-–—|/]\s+|,\s+)/;

/**
 * Pieces of a product name that could be the grind, each with the name it
 * leaves behind. The first piece is the coffee and is never a candidate on
 * its own. A grind after a size ("2lb Espresso") and up to three trailing
 * words are candidates too.
 */
export function nameCandidates(name: string): Candidate[] {
  const parts = name.split(NAME_SEP);
  // parts: [seg0, sep, seg1, sep, seg2 ...]
  const segs = parts.filter((_, i) => i % 2 === 0);
  const join = (skip: number, replacement?: string) => parts.flatMap((p, i) => {
    if (i % 2 === 1) { // separator before segment i+1, or after segment i-1 when the last one is removed
      const next = (i + 1) / 2;
      if (next === skip && replacement === undefined) return [];
      return [p];
    }
    const seg = i / 2;
    if (seg === skip) return replacement === undefined ? [] : [replacement];
    return [p];
  }).join('').trim();
  const out: Candidate[] = [];
  for (let s = 1; s < segs.length; s++) {
    const seg = segs[s].trim();
    const kv = seg.match(/^([^:]+):\s*(.+)$/);
    if (kv) {
      // "Grind: Espresso", or "12oz Grind: Espresso" where the size stays.
      const before = kv[1].match(/^(.*?)\s*grind(\s*type)?\s*$/i);
      if (before) out.push({ raw: kv[2], rest: before[1] ? join(s, before[1]) : join(s), labelled: true });
      continue;
    }
    if (!SIZE.test(seg)) out.push({ raw: seg, rest: join(s) });
    const sized = seg.match(TRAILING_SIZE);
    if (sized) out.push({ raw: sized[2], rest: join(s, sized[1]) });
  }
  // "Grind: Espresso" with no separator, anywhere after the coffee name.
  const label = name.match(/^(.*\S)\s+grind\s*:\s*(.+)$/i);
  // Skipped when a separated segment already carried the label, so a rejected
  // "Grind: Turkish - 12oz" isn't asked again as "Turkish - 12oz".
  if (label && !out.some(c => c.labelled)) out.push({ raw: label[2], rest: label[1].replace(/\s*[-–—|,/]\s*$/, ''), labelled: true });
  // Trailing words with no separator, e.g. "Sure Thing 12oz Espresso".
  const words = name.trim().split(/\s+/);
  for (let k = 1; k <= Math.min(3, words.length - 1); k++) {
    const raw = words.slice(-k).join(' ');
    const rest = words.slice(0, -k).join(' ').replace(/\s*[-–—|,/]\s*$/, '');
    if (rest && !out.some(c => c.raw === raw && c.rest === rest)) out.push({ raw, rest, loose: true });
  }
  return out.filter(c => c.rest && c.raw.trim());
}

/**
 * Pieces of a grind or variant column, e.g. "12oz / Grind: Espresso".
 * labelled: the piece came from a "Grind:" label, so it outranks the rest.
 */
export function columnCandidates(text: string): { text: string; labelled: boolean }[] {
  return text.split(/\s*[/|;,]\s*|\s+-\s+/).map(s => s.trim()).filter(Boolean).flatMap((piece): { text: string; labelled: boolean }[] => {
    const kv = piece.match(/^([^:]+):\s*(.+)$/);
    if (kv) return /grind/i.test(kv[1]) ? [{ text: kv[2].trim(), labelled: true }] : [];
    return SIZE.test(piece) ? [] : [{ text: piece, labelled: false }];
  });
}

/** When a "Grind:" label is present, only labelled pieces count. */
const preferLabelled = <T extends { labelled?: boolean }>(items: T[]) =>
  items.some(i => i.labelled) ? items.filter(i => i.labelled) : items;

export interface GrindQuestion {
  /** fuzzy: close to a known spelling. unknown: a word that might be a grind. */
  kind: 'fuzzy' | 'unknown';
  raw: string;
  /** For fuzzy questions, the grind it looks like */
  suggestion: string | null;
  source: 'name' | 'column';
}

export interface GrindResult {
  /** Product name to match, with the grind taken off when it came from the name */
  productName: string;
  /** null means Whole Bean */
  grind: string | null;
  source: 'name' | 'column' | null;
  /** Open questions. The import waits until every one is answered. */
  questions: GrindQuestion[];
  /** Set when the name and the column name different grinds. The column wins. */
  conflict: { name: string; column: string } | null;
}

const asGrind = (g: string) => g === WHOLE_BEAN ? null : g;

/**
 * Work out the grind for one CSV line.
 * `known` says whether a name already matches a product or alias. A full name
 * that matches a product keeps its name, so a product called "Espresso Blend"
 * never loses a word.
 */
export function detectGrind(config: GrindConfig, name: string, columnText: string, known: (name: string) => boolean): GrindResult {
  const result: GrindResult = { productName: name, grind: null, source: null, questions: [], conflict: null };

  let column: { grind: string } | null = null;
  let columnQuestion: GrindQuestion | null = null;
  if (config.column && columnText.trim()) {
    const looks = preferLabelled(columnCandidates(columnText)).map(p => ({ ...p, l: lookupGrind(config, p.text) }));
    const exact = looks.find(x => x.l.kind === 'exact');
    if (exact) column = { grind: exact.l.grind! };
    else {
      const fuzzy = looks.find(x => x.l.kind === 'fuzzy');
      const unknown = looks.filter(x => x.l.kind === 'unknown');
      if (fuzzy) columnQuestion = { kind: 'fuzzy', raw: fuzzy.text, suggestion: fuzzy.l.grind, source: 'column' };
      // A labelled value is always asked about. Unlabelled, only a lone unknown piece is.
      else if (unknown.length && (unknown[0].labelled || unknown.length === 1)) {
        columnQuestion = { kind: 'unknown', raw: unknown[0].text, suggestion: null, source: 'column' };
      }
    }
  }

  let fromName: { grind: string; rest: string } | null = null;
  let nameQuestion: GrindQuestion | null = null;
  if (config.fromName && !known(name)) {
    const looks = preferLabelled(nameCandidates(name)).map(c => ({ c, l: lookupGrind(config, c.raw) }));
    // A loose candidate counts only when the rest is a product. So does an unknown word.
    const usable = (x: { c: Candidate }, needMatch: boolean) => (!(needMatch || x.c.loose) || known(x.c.rest));
    const pick = (kind: Lookup['kind'], needMatch: boolean) => looks.find(x => x.l.kind === kind && usable(x, needMatch));
    const exact = pick('exact', true) ?? pick('exact', false);
    if (exact) fromName = { grind: exact.l.grind!, rest: exact.c.rest };
    else {
      const fuzzy = pick('fuzzy', true) ?? pick('fuzzy', false);
      const unknown = pick('unknown', true) ?? looks.find(x => x.c.labelled && x.l.kind === 'unknown');
      if (fuzzy) nameQuestion = { kind: 'fuzzy', raw: fuzzy.c.raw, suggestion: fuzzy.l.grind, source: 'name' };
      else if (unknown) nameQuestion = { kind: 'unknown', raw: unknown.c.raw, suggestion: null, source: 'name' };
    }
  }

  // Only a confirmed grind comes off the name. An open question keeps the full
  // name, so "House - Decaf" never quietly becomes "House".
  if (fromName) result.productName = fromName.rest;
  if (columnQuestion) result.questions.push(columnQuestion);
  if (nameQuestion) result.questions.push(nameQuestion);

  if (column) {
    result.grind = asGrind(column.grind); result.source = 'column';
    if (fromName && fromName.grind !== column.grind) result.conflict = { name: fromName.grind, column: column.grind };
  } else if (columnQuestion) {
    result.source = 'column';
    result.grind = columnQuestion.suggestion ? asGrind(columnQuestion.suggestion) : null;
  } else if (fromName) {
    result.grind = asGrind(fromName.grind); result.source = 'name';
  } else if (nameQuestion) {
    result.source = 'name';
    result.grind = nameQuestion.suggestion ? asGrind(nameQuestion.suggestion) : null;
  }
  return result;
}

/** Stable key for one question, so the same word is asked once per import. */
export const questionKey = (q: Pick<GrindQuestion, 'kind' | 'source' | 'raw'>) => `${q.source}:${q.kind}:${normalizeGrind(q.raw)}`;

/** Apply a roaster's answer to the format's grind words. */
export function learnGrind(config: GrindConfig, spelling: string, answer: { grind: string } | { notGrind: true }): GrindConfig {
  const n = normalizeGrind(spelling);
  if (!n) throw new GrindConfigError('Nothing to learn from an empty word.');
  const words: Record<string, string[]> = {};
  for (const [g, s] of Object.entries(config.words)) words[g] = s.filter(x => x !== n);
  const notGrinds = config.notGrinds.filter(x => x !== n);
  if ('notGrind' in answer) notGrinds.push(n);
  else {
    const name = answer.grind.trim();
    if (!name || name.length > 40) throw new GrindConfigError('Grind names need 1 to 40 characters.');
    const key = Object.keys(words).find(k => normalizeGrind(k) === normalizeGrind(name)) ?? name;
    (words[key] ??= []).push(n);
  }
  const next = validateGrindConfig({ ...config, words, notGrinds });
  return next!;
}

/** Title-case a word the roaster calls a new grind: "moka pot" → "Moka Pot". */
export function grindNameFrom(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()).slice(0, 40);
}
