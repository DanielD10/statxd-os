/** Oil and gas: the words, and what the reports send back. */

export const WELL_STATUS: Record<string, string> = {
  permitted: "Permitted",
  drilling: "Drilling",
  completing: "Completing",
  producing: "Producing",
  shut_in: "Shut in",
  temp_abandoned: "Temporarily abandoned",
  plugged: "Plugged",
};

export const WELL_KIND: Record<string, string> = { oil: "Oil", gas: "Gas", injection: "Injection", disposal: "Saltwater disposal", water_supply: "Water supply" };

export const LIFT: Record<string, string> = { flowing: "Flowing", rod_pump: "Rod pump", esp: "ESP", gas_lift: "Gas lift", plunger: "Plunger lift", none: "None" };
/** The lift as it reads mid-sentence. */
export const LIFT_IN: Record<string, string> = { flowing: "flowing", rod_pump: "rod pump", esp: "ESP", gas_lift: "gas lift", plunger: "plunger lift", none: "" };

/** "1 hour", "3 days", "40 bbl". */
export const unitFor = (unit: string, qty: number) =>
  unit === "hr" ? (Number(qty) === 1 ? "hour" : "hours") : unit === "day" ? (Number(qty) === 1 ? "day" : "days") : unit === "ea" ? "each" : unit;

export const DOWN: Record<string, string> = {
  "": "Running",
  power: "Power",
  pump: "Pump",
  flowline: "Flowline",
  weather: "Weather",
  workover: "Workover",
  market: "No market",
  frozen: "Frozen",
  testing: "Testing",
  other: "Other",
};

export const TICKET_STATUS: Record<string, string> = { draft: "draft", signed: "signed, not billed", invoiced: "invoiced", void: "void" };

export const UNIT: Record<string, string> = { hr: "hours", day: "days", ea: "each", bbl: "bbl", gal: "gal", ft: "ft", job: "job" };

export const EQUIP_STATUS: Record<string, string> = { ready: "ready", in_use: "on a job", down: "down", retired: "retired" };

export type Daily = { day: string; oil: number; gas: number; water: number };

export type ProductionReport = {
  from: string;
  to: string;
  days: number;
  yesterday: string;
  prices: { oil: number; gas: number; oil_tax: number; gas_tax: number; boe_mcf: number };
  totals: { oil: number; gas: number; water: number; boe: number; uptime: number; readings: number; days: number };
  previous: { oil: number; gas: number; water: number; boe: number; days: number };
  disposed: number;
  daily: Daily[];
  wells: {
    id: string;
    name: string;
    kind: string;
    status: string;
    lift: string;
    lease: string;
    field: string | null;
    oil: number;
    gas: number;
    water: number;
    readings: number;
    uptime: number;
    boe_day: number;
    prev_boe_day: number | null;
    water_cut: number | null;
    gor: number | null;
  }[];
  leases: { id: string; name: string; field: string | null; oil: number; gas: number; water: number; gross: number; royalty: number; tax: number; net: number }[];
  fields: { name: string; oil: number; gas: number; water: number }[];
  downtime: { reason: string; hours: number }[];
  flags: { well_id: string; name: string; kind: "missing" | "down" | "drop" | "water" | "pressure"; text: string }[];
  custom: { key: string; label: string; unit: string; total: number; avg: number | null }[];
};

export type FieldReport = {
  tickets: number;
  billed: number;
  unbilled: { count: number; amount: number };
  drafts: number;
  customers: { name: string; tickets: number; amount: number }[];
  equipment: { id: string; name: string; unit_number: string; status: string; hours: number; amount: number; use: number; service_due: boolean; hours_to_service: number | null }[];
  crew: { name: string; hours: number; amount: number }[];
};

const n0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
export const whole = (v: number | null | undefined) => n0.format(Number(v ?? 0));
export const one = (v: number | null | undefined) => n1.format(Number(v ?? 0));
export const pct = (v: number | null | undefined) => (v == null ? "" : `${Math.round(Number(v) * 100)}%`);

/** Percent change, signed, against a previous value; blank when there's nothing to compare. */
export function change(now: number, before: number | null | undefined): { text: string; down: boolean } | null {
  if (!before || before <= 0) return null;
  const c = (now - before) / before;
  return { text: `${c >= 0 ? "+" : "−"}${Math.abs(Math.round(c * 100))}%`, down: c < 0 };
}

export type CustomField = { id: string; entity: string; key: string; label: string; kind: string; unit: string; options: string[] };

/** A custom field's value as text, for reading. */
export function showCustom(f: CustomField, v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (f.kind === "yes_no") return v ? "Yes" : "No";
  if (f.kind === "date") return new Date(`${String(v)}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  return `${String(v)}${f.unit ? ` ${f.unit}` : ""}`;
}

/** The custom fields posted with a form (named custom.<key>), as stored values. */
export function readCustom(fd: FormData, fields: CustomField[]): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const f of fields) {
    const raw = String(fd.get(`custom.${f.key}`) ?? "").trim();
    if (f.kind === "yes_no") out[f.key] = fd.get(`custom.${f.key}`) === "on";
    else if (!raw) out[f.key] = null;
    else if (f.kind === "number") {
      const v = Number(raw.replace(/,/g, ""));
      if (!Number.isFinite(v)) throw new Error(`${f.label} has to be a number.`);
      out[f.key] = v;
    } else if (f.kind === "choice" && f.options.length && !f.options.includes(raw)) throw new Error(`Pick one of the choices for ${f.label}.`);
    else out[f.key] = raw.slice(0, 200);
  }
  return out;
}
