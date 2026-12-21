/**
 * Formatting for a business's own clock and currency. Every time on screen
 * is shown in the workspace's time zone, not the server's or the browser's.
 */

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdRound = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export const money = (n: number | null | undefined) => usd.format(Number(n ?? 0));
export const moneyRound = (n: number | null | undefined) => usdRound.format(Number(n ?? 0));

/** 12, 12.5, 0.083 — as many decimals as the number needs, up to three. */
export const qty = (n: number | null | undefined) => {
  const v = Number(n ?? 0);
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "1 dose", "12 doses", "3 boxes", "4 lb": a count with its unit, the way people say it. */
const SAME = new Set(["each", "lb", "oz", "gal", "ft", "in", "ml", "l", "kg", "g", "dozen", "pair", "sq ft"]);
export function units(n: number | null | undefined, unit: string | null | undefined) {
  const v = Number(n ?? 0);
  const u = (unit ?? "").trim();
  if (!u || u.toLowerCase() === "each") return qty(v);
  if (v === 1 || SAME.has(u.toLowerCase())) return `${qty(v)} ${u}`;
  if (/(s|x|ch|sh)$/.test(u)) return `${qty(v)} ${u}es`;
  if (/[^aeiou]y$/.test(u)) return `${qty(v)} ${u.slice(0, -1)}ies`;
  return `${qty(v)} ${u}s`;
}

export function phone(p: string | null | undefined) {
  const d = (p ?? "").replace(/\D/g, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : (p ?? "");
}

export const fullName = (c: { first_name: string; last_name?: string | null } | null | undefined) =>
  c ? `${c.first_name} ${c.last_name ?? ""}`.trim() : "";

/** The parts of a moment as a clock in `tz` shows them. */
function parts(d: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(d)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Today's date in the workspace, as YYYY-MM-DD. */
export function todayIn(tz: string, at = new Date()) {
  const p = parts(at, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The instant a wall-clock time happens in `tz` (handles daylight saving). */
export function zoned(ymd: string, minutes: number, tz: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  const p = parts(new Date(guess), tz);
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const first = guess - (shown - guess);
  const p2 = parts(new Date(first), tz);
  const shown2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second);
  return new Date(first - (shown2 - guess));
}

/** Start and end of a local day, as instants. */
export function dayBounds(ymd: string, tz: string) {
  return { start: zoned(ymd, 0, tz), end: zoned(addDays(ymd, 1), 0, tz) };
}

export function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Minutes after local midnight. */
export function minutesIn(iso: string | Date, tz: string) {
  const p = parts(new Date(iso), tz);
  return p.hour * 60 + p.minute;
}

export const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
export const weekdayName = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" });

export function longDate(ymd: string) {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
}

export function shortDate(iso: string | null | undefined, tz?: string) {
  if (!iso) return "";
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
  return d.toLocaleDateString("en-US", { timeZone: iso.length === 10 ? "UTC" : tz, month: "short", day: "numeric" });
}

/** Dec 20, 2026. A plain date stays as written; a moment is shown on the business's own calendar. */
export function dateYear(iso: string | null | undefined, tz = "America/Chicago") {
  if (!iso) return "";
  if (iso.length <= 10) return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  return new Date(iso).toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" });
}

export function time(iso: string | Date, tz: string) {
  return new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
}

/** 9 AM, 1:30 PM — from minutes after midnight. */
export function clock(minutes: number) {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

export function when(iso: string, tz: string, now = new Date()) {
  const d = new Date(iso);
  const mins = Math.round((now.getTime() - d.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (todayIn(tz, d) === todayIn(tz, now)) return time(d, tz);
  if (mins < 60 * 24 * 6) return `${d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short" })} ${time(d, tz)}`;
  return shortDate(iso, tz);
}

/** A moment still ahead: "10:20 AM" today, "Tomorrow 8 AM", "Wed 10:00 AM", or a date. */
export function ahead(iso: string, tz: string, now = new Date()) {
  const d = new Date(iso);
  if (d.getTime() <= now.getTime() + 60_000) return "now";
  const days = daysBetween(todayIn(tz, now), todayIn(tz, d));
  if (days === 0) return time(d, tz);
  if (days === 1) return `Tomorrow ${time(d, tz)}`;
  if (days < 7) return `${d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short" })} ${time(d, tz)}`;
  return shortDate(iso, tz);
}

export function age(dob: string | null | undefined, today: string) {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
}

/** The current instant. Server pages render once per request, so reading the clock there is fine. */
export const nowMs = () => Date.now();
