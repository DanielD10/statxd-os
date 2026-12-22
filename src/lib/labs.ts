/**
 * Labs: the tests a family practice orders most, by their LOINC codes, and a
 * reader for the results file labs send back (HL7 v2 ORU^R01).
 */

export const COMMON_TESTS: { code: string; name: string }[] = [
  { code: "58410-2", name: "Complete blood count" },
  { code: "24323-8", name: "Comprehensive metabolic panel" },
  { code: "51990-0", name: "Basic metabolic panel" },
  { code: "57698-3", name: "Lipid panel" },
  { code: "4548-4", name: "Hemoglobin A1c" },
  { code: "3016-3", name: "TSH" },
  { code: "24356-8", name: "Urinalysis" },
  { code: "1989-3", name: "Vitamin D, 25-hydroxy" },
  { code: "2857-1", name: "PSA" },
  { code: "24325-3", name: "Hepatic function panel" },
  { code: "2276-4", name: "Ferritin" },
  { code: "2132-9", name: "Vitamin B12" },
  { code: "1988-5", name: "C-reactive protein" },
  { code: "16128-1", name: "Hepatitis C antibody" },
  { code: "56888-1", name: "HIV 1/2 antigen and antibody" },
  { code: "78012-2", name: "Strep A, rapid" },
  { code: "80383-3", name: "Influenza A and B, rapid" },
  { code: "2106-3", name: "Pregnancy test, urine" },
];

export const LAB_STATUS: Record<string, string> = {
  ordered: "Ordered",
  collected: "Collected",
  sent: "At the lab",
  resulted: "Results in",
  reviewed: "Reviewed",
  cancelled: "Cancelled",
};

export const FLAG: Record<string, string> = { H: "High", L: "Low", HH: "Critical high", LL: "Critical low", A: "Abnormal" };

export type LabResultIn = { code: string; name: string; value: string; units: string; ref_range: string; flag: string; final: boolean; observed_at: string | null; note: string };
export type LabReport = { placer: string; accession: string; results: LabResultIn[] };

const hl7Date = (s: string | undefined) => {
  const m = (s ?? "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? "00"}:${m[5] ?? "00"}:00`;
};

/** Reads an ORU^R01 results message: each order (OBR) with its results (OBX) and notes (NTE). */
export function parseOru(text: string): LabReport[] {
  const raw = text.replace(/^\uFEFF/, "").trim();
  if (!raw.startsWith("MSH")) throw new Error("That isn't an HL7 results file: it should start with MSH.");
  const fs = raw[3];
  const cs = raw[4] ?? "^";
  const segs = raw.split(/\r\n|\r|\n/).filter(Boolean).map((s) => s.split(fs));
  if (!segs.some((s) => s[0] === "OBX")) throw new Error("There are no results in that file.");
  const out: LabReport[] = [];
  let cur: LabReport | null = null;
  let last: LabResultIn | null = null;
  for (const s of segs) {
    if (s[0] === "OBR") {
      cur = { placer: (s[2] ?? "").split(cs)[0], accession: (s[3] ?? "").split(cs)[0], results: [] };
      out.push(cur);
      last = null;
    } else if (s[0] === "OBX") {
      if (!cur) {
        cur = { placer: "", accession: "", results: [] };
        out.push(cur);
      }
      const [code = "", name = ""] = (s[3] ?? "").split(cs);
      const units = (s[6] ?? "").split(cs);
      last = {
        code: code.slice(0, 40),
        name: (name || code).slice(0, 120),
        value: (s[5] ?? "").replace(new RegExp(`\\${cs}`, "g"), " ").trim().slice(0, 200),
        units: (units[1] || units[0] || "").slice(0, 40),
        ref_range: (s[7] ?? "").slice(0, 60),
        flag: ["H", "L", "HH", "LL", "A", "N"].includes((s[8] ?? "").toUpperCase()) ? (s[8] ?? "").toUpperCase() : s[8] ? "A" : "",
        final: !["P", "I"].includes((s[11] ?? "F").toUpperCase()),
        observed_at: hl7Date(s[14]),
        note: "",
      };
      if (last.flag === "N") last.flag = "";
      cur.results.push(last);
    } else if (s[0] === "NTE" && last) {
      last.note = `${last.note} ${(s[3] ?? "").trim()}`.trim().slice(0, 500);
    }
  }
  return out.filter((r) => r.results.length);
}
