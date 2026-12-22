/**
 * Reading the values people actually have in spreadsheets: phone numbers
 * with dashes and extensions, dates in three orders, "2:30 PM", "$1,204.50",
 * "(45.00)" for a negative, "1h 30m" for a length.
 */

export type DateOrder = "mdy" | "dmy" | "ymd";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

export function phone10(s: string): string | null {
  // An extension doesn't belong in a texting number.
  const main = s.split(/\s*(?:x|ext\.?|extension|#)\s*\d+\s*$/i)[0];
  let d = main.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : null;
}

export function email(s: string): string | null {
  const e = s.trim().toLowerCase().replace(/^mailto:/, "");
  return /^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$/.test(e) ? e : null;
}

function valid(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

function year(y: string, birthday: boolean, now: Date): number {
  if (y.length === 4) return Number(y);
  const n = Number(y);
  const cur = now.getFullYear() % 100;
  // Two-digit years: birthdays are in the past, bookings and bills are close to now.
  return (birthday ? n > cur : n > cur + 20) ? 1900 + n : 2000 + n;
}

/** Which way round a column's dates are, from the values that can only be one way. */
export function dateOrder(values: string[]): DateOrder {
  let mdy = 0;
  let dmy = 0;
  for (const v of values) {
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(v.trim())) return "ymd";
    const m = v.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy++;
    if (Number(m[2]) > 12) mdy++;
  }
  return dmy > mdy ? "dmy" : "mdy";
}

/** A date as YYYY-MM-DD, or null when it can't be read. */
export function date(raw: string, order: DateOrder = "mdy", opts: { birthday?: boolean; now?: Date } = {}): string | null {
  const s = raw.trim().replace(/(\d)(st|nd|rd|th)\b/gi, "$1").replace(/,/g, " ").replace(/\s+/g, " ");
  if (!s) return null;
  const now = opts.now ?? new Date();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T ])/);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:$| )/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const y = year(m[3], !!opts.birthday, now);
    return order === "dmy" ? valid(y, b, a) : valid(y, a, b);
  }
  // Jan 5 2024 / January 5 2024 / 5 Jan 2024 / Mon Jan 5 2024
  m = s.match(/^(?:[a-z]{3,9} )?([a-z]{3,9})\.? (\d{1,2}) (\d{4})/i);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return valid(Number(m[3]), MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, Number(m[2]));
  m = s.match(/^(\d{1,2}) ([a-z]{3,9})\.? (\d{4})/i);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return valid(Number(m[3]), MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, Number(m[1]));
  // A date Excel saved as its day count.
  if (/^\d{5}$/.test(s) && Number(s) > 20000 && Number(s) < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return valid(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  return null;
}

/** A clock time as HH:MM (24-hour), or null. */
export function time(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");
  if (!s) return null;
  if (s === "noon") return "12:00";
  if (s === "midnight") return "00:00";
  let m = s.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})? ?(am|pm|a|p)$/);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[3].startsWith("p")) h += 12;
    const min = Number(m[2] ?? 0);
    return Number(m[1]) <= 12 && min < 60 ? `${pad(h)}:${pad(min)}` : null;
  }
  m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m) return Number(m[1]) < 24 && Number(m[2]) < 60 ? `${pad(Number(m[1]))}:${m[2]}` : null;
  m = s.match(/^(\d{2})(\d{2})$/);
  if (m) return Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1]}:${m[2]}` : null;
  return null;
}

/** Local date and time in a time zone, for a moment written with an offset or Z. */
function inZone(d: Date, tz: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** A date with a time on it, as exports often write a booking's start. */
export function dateTime(raw: string, order: DateOrder, tz: string, now?: Date): { date: string | null; time: string | null } {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return inZone(d, tz);
  }
  const t = s.match(/(?:^|[ T])(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)? ?(?:[ap]\.?m\.?)?|\d{1,2} ?[ap]\.?m\.?)\s*$/i);
  return { date: date(s, order, { now }), time: t ? time(t[1].replace(/\.\d+/, "")) : null };
}

/** Money as a number: "$1,204.50" → 1204.5, "(45.00)" → -45, "-" → 0. */
export function money(raw: string): number | null {
  let s = raw.trim();
  if (!s) return null;
  if (s === "-" || s === "–") return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$€£\s]|usd/gi, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  if (s.endsWith("-")) {
    neg = !neg;
    s = s.slice(0, -1);
  }
  // 1.234,56 (European) vs 1,234.56
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = Math.round(Number(s) * 100) / 100;
  return neg ? -n : n;
}

export function number(raw: string): number | null {
  const s = raw.trim().replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A length in minutes: "90", "90 min", "1:30", "1h 30m", "1.5 hours". */
export function minutes(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  let m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = s.match(/^(?:(\d+(?:\.\d+)?) ?(?:h|hr|hrs|hour|hours))? ?(?:(\d+) ?(?:m|min|mins|minute|minutes))?$/);
  if (m && (m[1] || m[2])) return Math.round(Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0));
  return null;
}

export function lang(raw: string): "en" | "es" | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^(es|spa|spanish|español|espanol|sp)$/.test(s)) return "es";
  return "en";
}
