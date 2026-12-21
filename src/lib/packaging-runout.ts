/** Weeks of history used to average how many bags are filled each week. */
export const RUNOUT_WINDOW_WEEKS = 4;
export const DEFAULT_LOW_STOCK_WEEKS = 2;

export interface Runout {
  /** Average bags filled per week, or null with no filled history. */
  weekly_use: number | null;
  /** Projected stock divided by weekly use, one decimal. 0 once stock is gone. */
  weeks_left: number | null;
  /** ISO date the stock is expected to run out. */
  runout_date: string | null;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.floor(days));
  return d.toISOString().slice(0, 10);
}

/**
 * How long a bag lasts at its recent pace.
 * @param stock     bags left after the open orders (projected)
 * @param filled    bags filled on completed roast days inside the window
 * @param weeks     weeks of history the window actually covers (1 to 4)
 * @param today     ISO date the projection starts from
 */
export function packagingRunout(stock: number, filled: number, weeks: number, today: string): Runout {
  const span = Math.min(RUNOUT_WINDOW_WEEKS, Math.max(1, weeks));
  if (stock <= 0) return { weekly_use: filled > 0 ? Math.round(filled / span * 10) / 10 : null, weeks_left: 0, runout_date: today };
  if (!(filled > 0)) return { weekly_use: null, weeks_left: null, runout_date: null };
  const weekly = filled / span;
  const left = Math.max(0, stock) / weekly;
  return {
    weekly_use: Math.round(weekly * 10) / 10,
    weeks_left: Math.floor(left * 10) / 10,
    runout_date: addDays(today, left * 7)
  };
}

/** True when a bag runs out within the warning, or is already short. */
export function isLowStock(r: { weeks_left?: number | null }, warningWeeks: number): boolean {
  return r.weeks_left != null && r.weeks_left <= warningWeeks;
}

/** "Jan 16, 2027" */
/** The viewer's own date, so runout counts from their today, not the server's. */
export function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatRunoutDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
