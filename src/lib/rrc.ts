/**
 * The Railroad Commission of Texas's Form PR, as its EDI upload file: an identifying record, then a
 * PR record for each lease or gas well, tab-delimited, as the RRC's EDI filing requirements lay out.
 */

export const DISTRICTS = ["01", "02", "03", "04", "05", "06", "6E", "7B", "7C", "08", "8A", "09", "10"] as const;

export const GAS_CODES: { code: string; label: string }[] = [
  { code: "1", label: "Lease or field fuel" },
  { code: "2", label: "Transmission line" },
  { code: "3", label: "Processing plant" },
  { code: "5", label: "Gas lift" },
  { code: "6", label: "Pressure maintenance" },
  { code: "8", label: "Underground storage" },
  { code: "10", label: "Flared" },
  { code: "11", label: "Vented" },
];

export const LIQ_CODES: { code: string; label: string }[] = [
  { code: "0", label: "Pipeline" },
  { code: "1", label: "Truck" },
  { code: "2", label: "Tank car or barge" },
  { code: "5", label: "Lost" },
  { code: "6", label: "Sediment" },
  { code: "73", label: "Lease use" },
  { code: "75", label: "Other" },
];

/** Why gas was flared or vented, by the RRC's two-letter codes. */
export const FLARE_REMARKS: Record<string, string> = { AR: "Authorized by rule", AE: "Authorized by exception", EP: "Exception pending", EX: "Exempt" };

export type PrSettings = { rrc_operator: string; rrc_agent_id: string; rrc_agent_name: string; rrc_agent_email: string; rrc_agent_phone: string };
export type PrLease = { name: string; rrc_number: string; district: string };
export type PrReport = {
  lease: PrLease;
  lease_type: "O" | "G";
  gas_produced: number;
  liq_produced: number;
  gas_disp: Record<string, number | string>;
  liq_disp: Record<string, number | string>;
  remarks: Record<string, string>;
  beginning_storage: number;
  ending_storage: number;
  checked: boolean;
};

const n = (v: unknown) => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? Math.round(x) : 0;
};
const total = (d: Record<string, number | string>) => Object.values(d).reduce<number>((s, v) => s + n(v), 0);
const clean = (s: string, len: number) => s.replace(/[\t}\r\n]/g, " ").trim().slice(0, len);

/** What has to be fixed before the file can go: settings, each lease's numbers, and the balances. */
export function prProblems(settings: PrSettings | null, reports: PrReport[]): string[] {
  const out: string[] = [];
  if (!settings || !/^\d{6}$/.test(settings.rrc_operator)) out.push("Add the six-digit RRC operator number.");
  if (!settings?.rrc_agent_id) out.push("Add the RRC Online user ID of whoever uploads the file.");
  if (!settings?.rrc_agent_name || !settings.rrc_agent_email) out.push("Add the filer's name and email.");
  if (!settings || !/^\d{10}$/.test(settings.rrc_agent_phone)) out.push("Add the filer's ten-digit phone number.");
  if (!reports.length) out.push("There are no leases with RRC numbers to report.");
  for (const r of reports) {
    const who = r.lease.name;
    if (!DISTRICTS.includes(r.lease.district as (typeof DISTRICTS)[number])) out.push(`${who}: the RRC district isn't one of theirs.`);
    if (r.lease_type === "O" && !/^\d{5}$/.test(r.lease.rrc_number)) out.push(`${who}: an oil lease number is five digits.`);
    if (r.lease_type === "G" && !/^\d{6}$/.test(r.lease.rrc_number)) out.push(`${who}: a gas well ID is six digits.`);
    if (total(r.gas_disp) !== n(r.gas_produced)) out.push(`${who}: gas doesn't balance.`);
    if (n(r.beginning_storage) + n(r.liq_produced) !== total(r.liq_disp) + n(r.ending_storage)) out.push(`${who}: oil doesn't balance.`);
    if (!r.checked) out.push(`${who}: not checked against the tank gauges and run tickets yet.`);
  }
  return out;
}

/** The month before the one we're in, in Texas: the report that's due now. */
export function currentCycle(today: string) {
  const [y, m] = today.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The upload file. `cycle` is YYYY-MM; `current` says whether it's the month now due (not late). */
export function prFile(settings: PrSettings, reports: PrReport[], cycle: string, current: boolean): string {
  const ym = cycle.replace("-", "");
  const rows = reports.map((r) => {
    const g = (c: string) => String(n(r.gas_disp[c]));
    const l = (c: string) => String(n(r.liq_disp[c]));
    const rem = (k: string, len: number) => clean(r.remarks[k] ?? "", len);
    return [
      "PR ",
      `${ym}${r.lease_type}${r.lease.rrc_number}`.slice(0, 20),
      settings.rrc_operator,
      r.lease.district,
      r.lease_type,
      r.lease.rrc_number,
      "", // drilling permit
      "", // API number
      "N", // corrected
      "N", // lease total line
      "", // commingle permit
      "", // commingle remark
      ym,
      String(n(r.gas_produced)),
      g("1"),
      g("2"),
      g("3"),
      "", // code 4, discontinued
      "",
      g("5"),
      g("6"),
      g("7"),
      rem("gas7", 50),
      g("8"),
      String(n(r.liq_produced)),
      l("0"),
      l("1"),
      l("2"),
      l("3"),
      rem("liq3", 50),
      l("4"),
      rem("liq4", 50),
      l("5"),
      l("6"),
      rem("liq6", 50),
      l("71"),
      l("72"),
      l("73"),
      l("74"),
      l("75"),
      rem("liq75", 50),
      l("8"),
      String(n(r.ending_storage)),
      "", // field name: only for pending
      "", // lease name: only for pending
      "", // gas well number: only for pending
      g("10"),
      rem("gas10", 20),
      g("11"),
      rem("gas11", 20),
    ].join("\t");
  });
  const head = ["tab", clean(settings.rrc_agent_id, 9), clean(settings.rrc_agent_name, 50), clean(settings.rrc_agent_email, 50), settings.rrc_agent_phone, String(rows.length), current ? "Y" : "N"].join("\t");
  return [head, ...rows].join("\r\n") + "\r\n";
}
