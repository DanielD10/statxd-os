/** Report periods, in the business's own calendar. Dates are YYYY-MM-DD. */
export const PERIODS = [
  { key: "month", label: "This month" },
  { key: "last", label: "Last month" },
  { key: "quarter", label: "This quarter" },
  { key: "year", label: "This year" },
] as const;

export type PeriodKey = (typeof PERIODS)[number]["key"];

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function period(key: string | undefined, today: string): { key: PeriodKey; from: string; to: string; label: string } {
  const [y, m] = today.split("-").map(Number);
  const k = (PERIODS.some((p) => p.key === key) ? key : "month") as PeriodKey;
  const label = PERIODS.find((p) => p.key === k)!.label;
  if (k === "last") {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    return { key: k, from: ymd(ly, lm, 1), to: ymd(ly, lm, lastDay(ly, lm)), label };
  }
  if (k === "quarter") return { key: k, from: ymd(y, Math.floor((m - 1) / 3) * 3 + 1, 1), to: today, label };
  if (k === "year") return { key: k, from: ymd(y, 1, 1), to: today, label };
  return { key: k, from: ymd(y, m, 1), to: today, label };
}

/** A CSV cell: quoted when it needs to be, and never read as a formula by a spreadsheet. */
export function cell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csv = (rows: unknown[][]) => rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
