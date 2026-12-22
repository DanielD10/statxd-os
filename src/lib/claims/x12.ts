/**
 * The two files billing runs on, in the HIPAA X12 5010 formats:
 * the 837P that sends professional claims to a clearinghouse, and the 835
 * that comes back with what each insurer paid, adjusted and denied.
 */

export type ExportClaim = {
  number: number;
  service_date: string;
  pos: string;
  frequency: string;
  payer_claim_number: string;
  diagnoses: string[];
  charge: number;
  payer: { name: string; code: string; kind: string };
  policy: { member_id: string; group_no: string; relationship: string; subscriber_name: string; subscriber_dob: string | null };
  patient: { first_name: string; last_name: string; dob: string | null; sex: string; address: string | null; city: string | null; state: string | null; zip: string | null; phone: string | null };
  provider: { name: string; npi: string | null; taxonomy: string | null };
  lines: { line_no: number; code: string; modifiers: string[]; pointers: number[]; units: number; charge: number; ndc: string }[];
};

export type ExportData = {
  batch: { id: string; number: number; created_at: string };
  practice: {
    legal_name: string;
    npi: string | null;
    tin: string | null;
    taxonomy: string | null;
    address: string;
    city: string;
    state: string;
    zip: string;
    phone: string | null;
    submitter_id: string;
    receiver_id: string;
    receiver_name: string;
    test_mode: boolean;
  };
  claims: ExportClaim[];
};

/** Upper case, and nothing X12 uses as a separator. */
const clean = (s: string | null | undefined, max = 60) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[~*:^]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const ymd = (iso: string) => iso.slice(0, 10).replace(/-/g, "");
/** X12 amounts: no trailing zeros, no thousands separators. */
export const amount = (n: number) => String(Math.round(n * 100) / 100);
const pad = (s: string, n: number) => s.slice(0, n).padEnd(n, " ");

/** "Dr. Elena Ruiz" or "Jamie Cole, NP" → last and first, for NM1. */
export function personName(full: string): { last: string; first: string } {
  const bare = full.replace(/^(dr|mr|mrs|ms)\.?\s+/i, "").replace(/,\s*[A-Z.\s-]+$/, "").trim();
  const parts = bare.split(/\s+/);
  return { last: clean(parts.pop() ?? "", 60), first: clean(parts.join(" "), 35) };
}

/** Claim filing indicator (SBR09) for the kind of insurer. */
export function filingCode(kind: string, name: string): string {
  if (kind === "medicare") return "MB";
  if (kind === "medicaid") return "MC";
  if (kind === "tricare") return "CH";
  if (kind === "workers_comp") return "WC";
  if (/blue cross|blue shield|bcbs/i.test(name)) return "BL";
  return kind === "commercial" ? "CI" : "ZZ";
}

const RELATION: Record<string, string> = { spouse: "01", child: "19", other: "G8" };

export function build837(data: ExportData, opts: { now?: Date; control?: number } = {}): string {
  const now = opts.now ?? new Date();
  const p = data.practice;
  const control = String(opts.control ?? data.batch.number).padStart(9, "0").slice(-9);
  const date8 = now.toISOString().slice(0, 10).replace(/-/g, "");
  const time4 = now.toISOString().slice(11, 16).replace(":", "");
  const sender = clean(p.submitter_id, 15) || "SUBMITTER";
  const receiver = clean(p.receiver_id, 15) || "RECEIVER";
  const segs: string[] = [];
  const add = (...els: (string | number | null | undefined)[]) => {
    const parts = els.map((e) => (e === null || e === undefined ? "" : String(e)));
    while (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
    segs.push(parts.join("*"));
  };

  const isa = [
    "ISA", "00", pad("", 10), "00", pad("", 10), "ZZ", pad(sender, 15), "ZZ", pad(receiver, 15),
    date8.slice(2), time4, "^", "00501", control, "1", p.test_mode ? "T" : "P", ":",
  ].join("*");
  const gs = ["GS", "HC", sender, receiver, date8, time4, String(Number(control)), "X", "005010X222A1"].join("*");

  add("ST", "837", "0001", "005010X222A1");
  add("BHT", "0019", "00", String(data.batch.number), date8, time4, "CH");
  // 1000A submitter, 1000B receiver
  add("NM1", "41", "2", clean(p.legal_name), "", "", "", "", "46", sender);
  add("PER", "IC", "BILLING OFFICE", "TE", digits(p.phone).slice(-10) || "0000000000");
  add("NM1", "40", "2", clean(p.receiver_name) || receiver, "", "", "", "", "46", receiver);
  // 2000A billing provider
  let hl = 1;
  add("HL", hl, "", "20", "1");
  if (p.taxonomy) add("PRV", "BI", "PXC", p.taxonomy);
  add("NM1", "85", "2", clean(p.legal_name), "", "", "", "", "XX", p.npi);
  add("N3", clean(p.address, 55));
  add("N4", clean(p.city, 30), p.state, digits(p.zip));
  add("REF", "EI", digits(p.tin));
  const billingHl = hl;

  for (const c of data.claims) {
    const self = c.policy.relationship === "self" || !c.policy.relationship;
    // 2000B subscriber
    hl += 1;
    const subHl = hl;
    add("HL", subHl, billingHl, "22", self ? "0" : "1");
    add("SBR", "P", self ? "18" : "", clean(c.policy.group_no, 50), "", "", "", "", "", filingCode(c.payer.kind, c.payer.name));
    const sub = self ? { last: clean(c.patient.last_name), first: clean(c.patient.first_name, 35) } : personName(c.policy.subscriber_name);
    add("NM1", "IL", "1", sub.last, sub.first, "", "", "", "MI", clean(c.policy.member_id, 80).replace(/[\s-]/g, ""));
    add("N3", clean(c.patient.address, 55));
    add("N4", clean(c.patient.city, 30), c.patient.state, digits(c.patient.zip));
    const subDob = self ? c.patient.dob : c.policy.subscriber_dob;
    if (subDob) add("DMG", "D8", ymd(subDob), self ? c.patient.sex || "U" : "U");
    add("NM1", "PR", "2", clean(c.payer.name), "", "", "", "", "PI", clean(c.payer.code, 80));
    // 2000C patient, when not the subscriber
    if (!self) {
      hl += 1;
      add("HL", hl, subHl, "23", "0");
      add("PAT", RELATION[c.policy.relationship] ?? "G8");
      add("NM1", "QC", "1", clean(c.patient.last_name), clean(c.patient.first_name, 35));
      add("N3", clean(c.patient.address, 55));
      add("N4", clean(c.patient.city, 30), c.patient.state, digits(c.patient.zip));
      if (c.patient.dob) add("DMG", "D8", ymd(c.patient.dob), c.patient.sex || "U");
    }
    // 2300 claim
    add("CLM", String(c.number), amount(c.charge), "", "", `${c.pos}:B:${c.frequency}`, "Y", "A", "Y", "Y");
    if (c.frequency !== "1" && c.payer_claim_number) add("REF", "F8", clean(c.payer_claim_number, 50));
    add("HI", ...c.diagnoses.slice(0, 12).map((d, i) => `${i === 0 ? "ABK" : "ABF"}:${d.replace(".", "").toUpperCase()}`));
    // 2310B rendering provider
    const rn = personName(c.provider.name);
    add("NM1", "82", "1", rn.last, rn.first, "", "", "", "XX", c.provider.npi);
    if (c.provider.taxonomy) add("PRV", "PE", "PXC", c.provider.taxonomy);
    // 2400 service lines
    for (const l of c.lines) {
      add("LX", l.line_no);
      add("SV1", ["HC", l.code, ...l.modifiers.slice(0, 4)].join(":"), amount(l.charge), "UN", amount(l.units), "", "", l.pointers.slice(0, 4).join(":"));
      add("DTP", "472", "D8", ymd(c.service_date));
      add("REF", "6R", String(l.line_no));
      if (l.ndc) {
        add("LIN", "", "N4", digits(l.ndc));
        add("CTP", "", "", "", amount(l.units), "UN");
      }
    }
  }
  add("SE", segs.length + 1, "0001");
  return [isa, gs, ...segs, ["GE", "1", String(Number(control))].join("*"), ["IEA", "1", control].join("*")].join("~\n") + "~\n";
}

/* ─────────────── reading an 835 ─────────────── */

export type RemitAdjustment = { group: string; reason: string; amount: number };
export type RemitLine = { line_no?: number; code: string; modifiers: string[]; charge: number; paid: number; units: number; allowed?: number; adjustments: RemitAdjustment[] };
export type RemitClaim = {
  claim_number: string;
  status_code: string;
  charge: number;
  paid: number;
  patient_resp: number;
  payer_claim_number: string;
  patient: string;
  adjustments: RemitAdjustment[];
  lines: RemitLine[];
};
export type Remit = {
  payer_name: string;
  payer_code: string;
  trace: string;
  paid_on: string | null;
  amount: number;
  method: string;
  claims: RemitClaim[];
  // Who was paid: the practice's NPI and tax ID, which route a clearinghouse's file to the right practice.
  payee_npi?: string;
  payee_tin?: string;
};

const num = (s: string | undefined) => (s ? Number(s) : 0);
const isoDate = (s: string | undefined) => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);

/** Reads an 835 payment file. Separators come from its ISA segment, so any valid file reads. */
export function parse835(text: string): Remit {
  const raw = text.replace(/^\uFEFF/, "").trimStart();
  if (!raw.startsWith("ISA")) throw new Error("That isn't an X12 file: it should start with ISA.");
  const el = raw[3];
  const comp = raw[104];
  const term = raw[105];
  const segs = raw
    .split(term)
    .map((s) => s.replace(/^[\r\n]+/, "").trim())
    .filter(Boolean)
    .map((s) => s.split(el));
  if (!segs.some((s) => s[0] === "ST" && s[1] === "835")) throw new Error("That's an X12 file, but not an 835 payment file.");
  const out: Remit = { payer_name: "", payer_code: "", trace: "", paid_on: null, amount: 0, method: "", claims: [] };
  let claim: RemitClaim | null = null;
  let line: RemitLine | null = null;
  let inPayer = false;
  let inPayee = false;
  const cas = (s: string[]): RemitAdjustment[] => {
    const adj: RemitAdjustment[] = [];
    for (let i = 2; i + 1 < s.length; i += 3) if (s[i]) adj.push({ group: s[1], reason: s[i], amount: num(s[i + 1]) });
    return adj;
  };
  for (const s of segs) {
    switch (s[0]) {
      case "BPR":
        out.amount = num(s[2]);
        out.method = s[4] ?? "";
        out.paid_on = isoDate(s[16]);
        break;
      case "TRN":
        out.trace = s[2] ?? "";
        break;
      case "N1":
        inPayer = s[1] === "PR";
        inPayee = s[1] === "PE";
        if (inPayer) {
          out.payer_name = s[2] ?? "";
          if (s[3] === "XV" || s[3] === "PI") out.payer_code = s[4] ?? "";
        }
        if (inPayee) {
          if (s[3] === "XX") out.payee_npi = s[4] ?? "";
          if (s[3] === "FI") out.payee_tin = s[4] ?? "";
        }
        break;
      case "REF":
        if (inPayer && s[1] === "2U" && !claim) out.payer_code = s[2] ?? out.payer_code;
        if (inPayee && s[1] === "TJ" && !claim) out.payee_tin = s[2] ?? out.payee_tin;
        if (line && s[1] === "6R") line.line_no = Number(s[2]) || undefined;
        break;
      case "CLP":
        inPayer = false;
        inPayee = false;
        line = null;
        claim = { claim_number: s[1] ?? "", status_code: s[2] ?? "", charge: num(s[3]), paid: num(s[4]), patient_resp: num(s[5]), payer_claim_number: s[7] ?? "", patient: "", adjustments: [], lines: [] };
        out.claims.push(claim);
        break;
      case "NM1":
        if (claim && s[1] === "QC") claim.patient = [s[4], s[3]].filter(Boolean).join(" ");
        break;
      case "CAS":
        if (line) line.adjustments.push(...cas(s));
        else if (claim) claim.adjustments.push(...cas(s));
        break;
      case "SVC": {
        if (!claim) break;
        const [, code = "", ...mods] = (s[1] ?? "").split(comp);
        line = { code, modifiers: mods.filter(Boolean), charge: num(s[2]), paid: num(s[3]), units: s[5] ? num(s[5]) : 1, adjustments: [] };
        claim.lines.push(line);
        break;
      }
      case "AMT":
        if (line && s[1] === "B6") line.allowed = num(s[2]);
        break;
      case "SE":
        claim = null;
        line = null;
        break;
    }
  }
  return out;
}

/* ─────────────── a payment file for the demo ─────────────── */

export type DemoRemitClaim = {
  number: number;
  charge: number;
  patient: { first_name: string; last_name: string; member_id: string };
  copay: number;
  lines: { line_no: number; code: string; modifiers: string[]; charge: number; units: number; allowed: number | null }[];
};

/**
 * What an insurer would send back for claims it received, paid at the
 * contracted rates: the patient's copay on office visits (commercial) or 20%
 * (Medicare), the rest of the charge written off as contractual (CO-45).
 */
export function demo835(payer: { name: string; code: string; kind: string }, practice: { legal_name: string; npi: string | null }, claims: DemoRemitClaim[], on: Date): string {
  const d8 = on.toISOString().slice(0, 10).replace(/-/g, "");
  const segs: string[] = [];
  const add = (...els: (string | number)[]) => segs.push(els.map(String).join("*").replace(/\*+$/, ""));
  let total = 0;
  const body: string[][] = [];
  const free = /^(9938[1-7]|9939[1-7]|G0438|G0439|90656|90677|90746|G0008|G0009|G0010|90471|90472)$/;
  claims.forEach((c, i) => {
    let paid = 0;
    let pr = 0;
    let copayLeft = payer.kind === "commercial" ? c.copay : 0;
    const lineSegs: string[][] = [];
    for (const l of c.lines) {
      const allowed = Math.min(l.allowed ?? Math.round(l.charge * 60) / 100, l.charge);
      let share = 0;
      let reason = "";
      if (payer.kind === "medicare" && !free.test(l.code)) {
        share = Math.round(allowed * 20) / 100;
        reason = "2";
      } else if (copayLeft > 0 && /^99(20[2-5]|21[2-5])$/.test(l.code)) {
        share = Math.min(copayLeft, allowed);
        copayLeft -= share;
        reason = "3";
      }
      const linePaid = Math.round((allowed - share) * 100) / 100;
      paid += linePaid;
      pr += share;
      lineSegs.push(["SVC", ["HC", l.code, ...l.modifiers].join(":"), amount(l.charge), amount(linePaid), "", amount(l.units)]);
      lineSegs.push(["DTM", "472", d8]);
      const adj = ["CAS", "CO", "45", amount(Math.round((l.charge - allowed) * 100) / 100)];
      if (l.charge - allowed > 0.004) lineSegs.push(adj);
      if (share > 0) lineSegs.push(["CAS", "PR", reason, amount(share)]);
      lineSegs.push(["REF", "6R", String(l.line_no)]);
      lineSegs.push(["AMT", "B6", amount(allowed)]);
    }
    paid = Math.round(paid * 100) / 100;
    total += paid;
    body.push(["LX", String(i + 1)]);
    body.push(["CLP", String(c.number), "1", amount(c.charge), amount(paid), amount(Math.round(pr * 100) / 100), filingCode(payer.kind, payer.name), `${d8.slice(2)}${String(c.number).padStart(7, "0")}`, "11", "1"]);
    body.push(["NM1", "QC", "1", clean(c.patient.last_name), clean(c.patient.first_name, 35), "", "", "", "MI", clean(c.patient.member_id)]);
    body.push(...lineSegs);
  });
  total = Math.round(total * 100) / 100;
  const trace = `EFT${d8}${String(claims[0]?.number ?? 0).padStart(6, "0")}`;
  add("ST", "835", "0001");
  add("BPR", "I", amount(total), "C", "ACH", "CCP", "01", "000000000", "DA", "0000000000", "1" + "0".repeat(9), "", "01", "000000000", "DA", "0000000000", d8);
  add("TRN", "1", trace, "1" + "0".repeat(9));
  add("DTM", "405", d8);
  add("N1", "PR", clean(payer.name), "XV", clean(payer.code) || "UNKNOWN");
  add("N1", "PE", clean(practice.legal_name), "XX", practice.npi ?? "");
  for (const s of body) add(...s);
  add("SE", segs.length + 1, "0001");
  const isa = ["ISA", "00", pad("", 10), "00", pad("", 10), "ZZ", pad(clean(payer.code) || "PAYER", 15), "ZZ", pad("PRACTICE", 15), d8.slice(2), "1200", "^", "00501", "000000001", "0", "T", ":"].join("*");
  return [isa, ["GS", "HP", clean(payer.code) || "PAYER", "PRACTICE", d8, "1200", "1", "X", "005010X221A1"].join("*"), ...segs, "GE*1*1", "IEA*1*000000001"].join("~\n") + "~\n";
}
