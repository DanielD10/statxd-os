/**
 * When payroll taxes are due. Deposits and returns that land on a weekend or
 * a federal holiday are on time the next business day.
 */

const d = (ymd: string) => new Date(`${ymd}T12:00:00Z`);
const ymd = (x: Date) => x.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => {
  const x = d(s);
  x.setUTCDate(x.getUTCDate() + n);
  return ymd(x);
};
const lastDay = (y: number, m: number) => ymd(new Date(Date.UTC(y, m, 0, 12)));

/** The nth weekday (0 = Sunday) of a month; n = -1 for the last one. */
function nth(y: number, m: number, dow: number, n: number): string {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1, 12));
    const off = (dow - first.getUTCDay() + 7) % 7;
    return ymd(new Date(Date.UTC(y, m - 1, 1 + off + 7 * (n - 1), 12)));
  }
  const last = new Date(Date.UTC(y, m, 0, 12));
  return ymd(new Date(Date.UTC(y, m - 1, last.getUTCDate() - ((last.getUTCDay() - dow + 7) % 7), 12)));
}

/** A fixed-date holiday on a Saturday is observed Friday; on a Sunday, Monday. */
const observed = (s: string) => {
  const w = d(s).getUTCDay();
  return w === 6 ? addDays(s, -1) : w === 0 ? addDays(s, 1) : s;
};

export function federalHolidays(y: number): Set<string> {
  return new Set([
    observed(`${y}-01-01`),
    nth(y, 1, 1, 3),
    nth(y, 2, 1, 3),
    nth(y, 5, 1, -1),
    observed(`${y}-06-19`),
    observed(`${y}-07-04`),
    nth(y, 9, 1, 1),
    nth(y, 10, 1, 2),
    observed(`${y}-11-11`),
    nth(y, 11, 4, 4),
    observed(`${y}-12-25`),
    // Next New Year's Day can be observed on December 31.
    observed(`${y + 1}-01-01`),
  ]);
}

export const businessDay = (s: string) => {
  const w = d(s).getUTCDay();
  return w !== 0 && w !== 6 && !federalHolidays(Number(s.slice(0, 4))).has(s);
};

export function nextBusinessDay(s: string): string {
  let x = s;
  while (!businessDay(x)) x = addDays(x, 1);
  return x;
}

/** Federal income tax, Social Security and Medicare withheld on a payday: when the deposit is due. */
export function depositDue(schedule: "monthly" | "semiweekly", payDate: string): string {
  if (schedule === "monthly") {
    const x = d(payDate);
    return nextBusinessDay(ymd(new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 15, 12))));
  }
  // Semiweekly: a Wednesday-to-Friday payday is due the next Wednesday; Saturday-to-Tuesday, the next Friday.
  const w = d(payDate).getUTCDay();
  const due = w >= 3 && w <= 5 ? addDays(payDate, ((3 - w + 7) % 7) || 7) : addDays(payDate, (5 - w + 7) % 7 || 7);
  // At least three business days after the payday.
  let x = payDate;
  let n = 0;
  while (n < 3) {
    x = addDays(x, 1);
    if (businessDay(x)) n += 1;
  }
  return nextBusinessDay(due < x ? x : due);
}

export const quarterOf = (s: string) => Math.floor((Number(s.slice(5, 7)) - 1) / 3) + 1;

/** Form 941 and the Texas Workforce Commission's quarterly report: the last day of the month after the quarter. */
export const quarterReturnDue = (y: number, q: number) => nextBusinessDay(q === 4 ? lastDay(y + 1, 1) : lastDay(y, q * 3 + 1));

/** Form 940, W-2s (to employees and the SSA) and 1099-NECs: January 31 of the next year. */
export const yearEndDue = (y: number) => nextBusinessDay(`${y + 1}-01-31`);

export const quarterLabel = (y: number, q: number) => `${["January–March", "April–June", "July–September", "October–December"][q - 1]} ${y}`;
