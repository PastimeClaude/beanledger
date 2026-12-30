import { describe, expect, it } from 'vitest';
import {
  STARTER_GRINDS, WHOLE_BEAN, columnCandidates, detectGrind, grindNameFrom, learnGrind, lookupGrind,
  nameCandidates, normalizeGrind, questionKey, validateGrindConfig, type GrindConfig
} from './grind';

const config = (over: Partial<GrindConfig> = {}): GrindConfig =>
  validateGrindConfig({ fromName: true, column: 'variant', words: STARTER_GRINDS, notGrinds: [], ...over })!;
const products = new Set(['sure thing - 12oz', 'sure thing - 2lb', 'ethiopia guji - 12oz', 'espresso blend - 12oz', 'sure thing 12oz']);
const known = (n: string) => products.has(n.toLowerCase());

describe('normalizeGrind', () => {
  it('drops labels, case, punctuation and accents', () => {
    expect(normalizeGrind('Grind: Espresso')).toBe('espresso');
    expect(normalizeGrind('  French-Press!! ')).toBe('french press');
    expect(normalizeGrind('Café Drip')).toBe('cafe drip');
  });
});

describe('validateGrindConfig', () => {
  it('keeps Whole Bean, normalizes spellings and drops a spelling used twice', () => {
    const c = validateGrindConfig({ fromName: true, words: { Espresso: ['Espresso', 'Fine'], Drip: ['fine', 'Drip'] } })!;
    expect(c.words[WHOLE_BEAN]).toEqual([]);
    expect(c.words.Espresso).toEqual(['espresso', 'fine']);
    expect(c.words.Drip).toEqual(['drip']);
    expect(c.column).toBeNull();
  });
  it('is off when missing', () => expect(validateGrindConfig(undefined)).toBeUndefined());
  it('rejects bad shapes', () => {
    expect(() => validateGrindConfig({ words: [] })).toThrow();
    expect(() => validateGrindConfig({ words: { ['x'.repeat(41)]: [] } })).toThrow();
  });
});

describe('lookupGrind', () => {
  const c = config();
  it('finds exact spellings', () => {
    expect(lookupGrind(c, 'Automatic drip')).toEqual({ grind: 'Drip', kind: 'exact' });
    expect(lookupGrind(c, 'WB')).toEqual({ grind: WHOLE_BEAN, kind: 'exact' });
  });
  it('suggests close spellings without accepting them', () => {
    expect(lookupGrind(c, 'Frnch Press')).toEqual({ grind: 'French Press', kind: 'fuzzy' });
    expect(lookupGrind(c, 'Expresso')).toEqual({ grind: 'Espresso', kind: 'fuzzy' });
    expect(lookupGrind(c, 'Press French')).toEqual({ grind: 'French Press', kind: 'fuzzy' });
  });
  it('leaves strangers and ignored words alone', () => {
    expect(lookupGrind(c, 'Turkish').kind).toBe('unknown');
    expect(lookupGrind({ ...c, notGrinds: ['turkish'] }, 'Turkish').kind).toBe('ignored');
  });
});

describe('candidates', () => {
  it('splits names on separators and keeps the rest intact', () => {
    expect(nameCandidates('Sure Thing - 12oz - Espresso')).toContainEqual({ raw: 'Espresso', rest: 'Sure Thing - 12oz' });
    expect(nameCandidates('Sure Thing - 2lb Espresso')).toContainEqual({ raw: 'Espresso', rest: 'Sure Thing - 2lb' });
    expect(nameCandidates('Sure Thing - 12oz Grind: Espresso')).toContainEqual({ raw: 'Espresso', rest: 'Sure Thing - 12oz', labelled: true });
  });
  it('reads variant columns', () => {
    expect(columnCandidates('12oz / Grind: Espresso')).toEqual([{ text: 'Espresso', labelled: true }]);
    expect(columnCandidates('Size: 12oz / Automatic drip')).toEqual([{ text: 'Automatic drip', labelled: false }]);
  });
});

describe('detectGrind', () => {
  const c = config();
  it('takes the grind off the name and matches what is left', () => {
    expect(detectGrind(c, 'Sure Thing - 2lb Espresso', '', known))
      .toMatchObject({ productName: 'Sure Thing - 2lb', grind: 'Espresso', source: 'name', questions: [] });
    expect(detectGrind(c, 'Sure Thing 12oz Espresso', '', known))
      .toMatchObject({ productName: 'Sure Thing 12oz', grind: 'Espresso', source: 'name' });
  });
  it('never splits a name that is already a product', () => {
    expect(detectGrind(c, 'Espresso Blend - 12oz', '', known)).toMatchObject({ productName: 'Espresso Blend - 12oz', grind: null, source: null });
  });
  it('treats no grind word as Whole Bean', () => {
    expect(detectGrind(c, 'Sure Thing - 12oz', '', known)).toMatchObject({ grind: null, source: null, questions: [] });
    expect(detectGrind(c, 'Sure Thing - 12oz', '12oz / Whole bean', known)).toMatchObject({ grind: null, source: 'column' });
  });
  it('lets the column win and flags a disagreement', () => {
    expect(detectGrind(c, 'Sure Thing - 2lb - Espresso', '2lb / Pour over', known))
      .toMatchObject({ productName: 'Sure Thing - 2lb', grind: 'Pour Over', source: 'column', conflict: { name: 'Espresso', column: 'Pour Over' } });
  });
  it('asks about a near miss', () => {
    expect(detectGrind(c, 'Sure Thing - 12oz', '12oz / Frnch Press', known).questions)
      .toEqual([{ kind: 'fuzzy', raw: 'Frnch Press', suggestion: 'French Press', source: 'column' }]);
  });
  it('asks about an unknown word only when the product matches without it', () => {
    const r = detectGrind(c, 'Ethiopia Guji - 12oz - Turkish', '', known);
    // The name stays whole until the roaster answers.
    expect(r.productName).toBe('Ethiopia Guji - 12oz - Turkish');
    expect(r.questions).toEqual([{ kind: 'unknown', raw: 'Turkish', suggestion: null, source: 'name' }]);
    expect(detectGrind(c, 'Kenya AA - 12oz - Turkish', '', known).questions).toEqual([]);
  });
  it('does nothing when the format has grind detection switched off', () => {
    expect(detectGrind({ ...c, fromName: false, column: null }, 'Sure Thing - 2lb Espresso', '', known))
      .toMatchObject({ productName: 'Sure Thing - 2lb Espresso', grind: null });
  });
});

describe('review regressions', () => {
  const c = config();
  const onlyHouse = (n: string) => n.toLowerCase() === 'house';

  it('keeps an uncertain word on the name even when the column sets the grind', () => {
    const r = detectGrind(c, 'House - Decaf', 'Drip', onlyHouse);
    expect(r).toMatchObject({ productName: 'House - Decaf', grind: 'Drip', source: 'column' });
    expect(r.questions).toEqual([{ kind: 'unknown', raw: 'Decaf', suggestion: null, source: 'name' }]);
    // "Not a grind" leaves the full name to match, with the column grind.
    const after = detectGrind(learnGrind(c, 'Decaf', { notGrind: true }), 'House - Decaf', 'Drip', onlyHouse);
    expect(after).toMatchObject({ productName: 'House - Decaf', grind: 'Drip', questions: [] });
    // "Yes, a grind" takes it off.
    const asGrind = detectGrind(learnGrind(c, 'Decaf', { grind: 'Decaf' }), 'House - Decaf', 'Drip', onlyHouse);
    expect(asGrind).toMatchObject({ productName: 'House', grind: 'Drip', questions: [], conflict: { name: 'Decaf', column: 'Drip' } });
  });

  it('prefers a labelled grind wherever it sits', () => {
    for (const text of ['Medium / Grind: Espresso', 'Grind: Espresso / Medium']) {
      expect(detectGrind(c, 'Sure Thing - 12oz', text, known)).toMatchObject({ grind: 'Espresso', source: 'column', questions: [] });
    }
    for (const name of ['Sure Thing - 12oz - Medium - Grind: Espresso', 'Sure Thing - 12oz - Grind: Espresso - Medium']) {
      expect(detectGrind({ ...c, column: null }, name, '', known).grind).toBe('Espresso');
    }
  });

  it('asks about an unfamiliar labelled grind next to other attributes', () => {
    for (const text of ['Grind: Turkish', 'Gift / Grind: Turkish', 'Grind: Turkish / Red', 'Medium / Grind: Turkish']) {
      const r = detectGrind(c, 'Sure Thing - 12oz', text, known);
      expect(r.questions, text).toEqual([{ kind: 'unknown', raw: 'Turkish', suggestion: null, source: 'column' }]);
      expect(r.grind, text).toBeNull();
    }
  });
});

describe('second review', () => {
  it('asks about a rejected label once, not again with the size attached', () => {
    const c = config({ column: null });
    const knowsSize = (n: string) => n.toLowerCase() === 'house - 12oz';
    const first = detectGrind(c, 'House - Grind: Turkish - 12oz', '', knowsSize);
    expect(first.questions).toEqual([{ kind: 'unknown', raw: 'Turkish', suggestion: null, source: 'name' }]);
    const after = detectGrind(learnGrind(c, 'Turkish', { notGrind: true }), 'House - Grind: Turkish - 12oz', '', knowsSize);
    expect(after).toMatchObject({ productName: 'House - Grind: Turkish - 12oz', grind: null, questions: [] });
    expect(nameCandidates('House - Grind: Turkish - 12oz').filter(x => x.labelled).map(x => x.raw)).toEqual(['Turkish']);
  });
});

describe('learnGrind', () => {
  it('adds a spelling, moves it between grinds, and records not-a-grind words', () => {
    let c = learnGrind(config(), 'Frnch Press', { grind: 'French Press' });
    expect(lookupGrind(c, 'frnch press')).toEqual({ grind: 'French Press', kind: 'exact' });
    c = learnGrind(c, 'Frnch Press', { grind: 'Espresso' });
    expect(c.words['French Press']).not.toContain('frnch press');
    c = learnGrind(c, 'Turkish', { grind: grindNameFrom('turkish') });
    expect(c.words.Turkish).toEqual(['turkish']);
    c = learnGrind(c, 'Gift', { notGrind: true });
    expect(lookupGrind(c, 'Gift').kind).toBe('ignored');
    expect(questionKey({ kind: 'fuzzy', source: 'name', raw: 'Grind: Expresso' })).toBe('name:fuzzy:expresso');
  });
});
