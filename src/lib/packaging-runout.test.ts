import { describe, it, expect } from 'vitest';
import { packagingRunout, isLowStock, formatRunoutDate } from './packaging-runout';

describe('packagingRunout', () => {
  it('divides projected stock by the 4 week average', () => {
    // 244 bags over 4 weeks is 61 a week; 356 left lasts 5.8 weeks.
    const r = packagingRunout(356, 244, 4, '2026-12-07');
    expect(r.weekly_use).toBe(61);
    expect(r.weeks_left).toBe(5.8);
    expect(r.runout_date).toBe('2027-01-16');
  });
  it('averages over the history there is when it is under 4 weeks', () => {
    expect(packagingRunout(40, 54, 2, '2026-12-07').weekly_use).toBe(27);
    expect(packagingRunout(40, 10, 0.2, '2026-12-07').weekly_use).toBe(10);
  });
  it('ignores history older than 4 weeks', () => {
    // Six weeks of history still averages over the last four.
    expect(packagingRunout(100, 200, 6, '2026-12-07').weekly_use).toBe(50);
  });
  it('has no runout without filled history', () => {
    expect(packagingRunout(300, 0, 8, '2026-12-07')).toEqual({ weekly_use: null, weeks_left: null, runout_date: null });
  });
  it('treats short stock as already out', () => {
    const r = packagingRunout(-5, 80, 8, '2026-12-07');
    expect(r.weeks_left).toBe(0);
    expect(r.runout_date).toBe('2026-12-07');
  });
  it('flags stock at or under the warning', () => {
    expect(isLowStock({ weeks_left: 2 }, 2)).toBe(true);
    expect(isLowStock({ weeks_left: 2.1 }, 2)).toBe(false);
    expect(isLowStock({ weeks_left: null }, 2)).toBe(false);
  });
  it('formats dates', () => {
    expect(formatRunoutDate('2026-12-17')).toBe('Dec 17, 2026');
  });
});


it('warns for empty or short stock even without usage history', () => {
  for (const stock of [0,-5]) {
    const result=packagingRunout(stock,0,8,'2026-12-08');
    expect(result).toEqual({weekly_use:null,weeks_left:0,runout_date:'2026-12-08'});
    expect(isLowStock(result,0)).toBe(true);
  }
});
