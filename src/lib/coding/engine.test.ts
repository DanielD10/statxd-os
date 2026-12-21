import { describe, expect, it } from "vitest";
import { dataReviewed, documentedMinutes, problemsAddressed, riskOfManagement, suggest, type CodingContext } from "./engine";

const FEES: CodingContext["fees"] = Object.fromEntries(
  ["99202", "99203", "99204", "99205", "99212", "99213", "99214", "99215", "99385", "99386", "99387", "99395", "99396", "99397", "G0438", "G0439", "G2211",
   "87880", "81002", "83036", "36415", "90656", "90715", "90471", "90472", "G0008", "99417"].map((c) => [c, { charge: 100, description: `fee ${c}` }]),
);

function ctx(over: Partial<CodingContext> & { visit?: string; s?: string; o?: string; a?: string; p?: string; dx?: [string, string][]; kind?: string; age?: number; isNew?: boolean }): CodingContext {
  return {
    encounter: { id: "e", visit_type: over.visit ?? "Follow-up visit", reason: "", status: "signed", billing: "pending", started_at: "2026-12-18T16:00:00Z", service_date: "2026-12-18", provider_id: "p" },
    note: { subjective: over.s ?? "", objective: over.o ?? "", assessment: over.a ?? "", plan: over.p ?? "", codes: (over.dx ?? []).map(([code, label]) => ({ code, label })) },
    patient: { id: "c", name: "Pat", dob: "1980-01-01", sex: "F", age: over.age ?? 46, new_patient: over.isNew ?? false },
    problems: [],
    medications: over.medications ?? [],
    immunizations: over.immunizations ?? [],
    policy: over.kind === "self" ? null : { id: "pol", payer: "Payer", payer_id: "py", kind: over.kind ?? "commercial", member_id: "M1", copay: 25, eligibility: "active", checked_at: null },
    fees: FEES,
    rates: over.rates ?? {},
    claim_id: null,
  };
}

const codes = (s: ReturnType<typeof suggest>) => s.lines.map((l) => [l.code, ...l.modifiers].join(" "));

// The demo clinic's notes, and what a coder would bill for each.
const STREP = { a: "Streptococcal pharyngitis.", o: "T 100.9, HR 92. Tonsillar exudate, tender anterior cervical nodes. Rapid strep positive.", p: "Amoxicillin 500 mg twice daily for 10 days. Fluids, rest.", dx: [["J02.0", "Streptococcal pharyngitis"]] as [string, string][] };
const URI = { a: "Acute upper respiratory infection, viral.", o: "T 98.6, SpO2 98%. Clear rhinorrhea, lungs clear.", p: "Supportive care: fluids, saline rinse, honey for the cough. No antibiotic needed. Return if fever or shortness of breath.", dx: [["J06.9", "Acute upper respiratory infection, unspecified"]] as [string, string][] };
const UTI = { a: "Acute cystitis.", o: "T 98.4. No CVA tenderness. Urine dip positive for leukocytes and nitrites.", p: "Nitrofurantoin 100 mg twice daily for 5 days. Urine culture sent. Return if fever or flank pain.", dx: [["N30.00", "Acute cystitis without hematuria"]] as [string, string][] };
const BACK = { a: "Acute low back strain.", o: "Paraspinal tenderness. Strength and reflexes normal.", p: "Ibuprofen 600 mg with food every 8 hours as needed for up to 7 days, heat, gentle walking.", dx: [["S39.012A", "Strain of lower back"]] as [string, string][] };
const HTN = { a: "Essential hypertension, controlled.", o: "BP 128/80, HR 72. Heart regular, no leg swelling.", p: "Continue lisinopril 10 mg daily. Basic metabolic panel today. Recheck in 3 months.", dx: [["I10", "Essential (primary) hypertension"]] as [string, string][] };
const DM = { a: "Type 2 diabetes, improving.", o: "BP 124/78, HR 76. Weight down 4 lb.", p: "Continue metformin 500 mg twice daily. A1c today. Diabetic eye exam referral sent. Recheck in 3 months.", dx: [["E11.9", "Type 2 diabetes mellitus without complications"]] as [string, string][] };
const LIPIDS = { a: "Hyperlipidemia, on a statin.", o: "BP 122/76, HR 70. Exam unremarkable.", p: "Continue atorvastatin 20 mg nightly. Fasting lipid panel before the next visit. Recheck in 6 months.", dx: [["E78.5", "Hyperlipidemia, unspecified"]] as [string, string][] };
const PHYSICAL = { a: "Routine adult exam, no abnormal findings.", o: "BP 118/76, HR 66, BMI 26.", p: "Lipid panel, A1c and metabolic panel ordered. Return in one year.", dx: [["Z00.00", "General adult exam"]] as [string, string][] };

describe("office visits by medical decision making", () => {
  it("codes strep with an antibiotic as low complexity, with the rapid test", () => {
    expect(codes(suggest(ctx(STREP)))).toEqual(["99213", "87880 QW"]);
  });
  it("codes a viral cold with over-the-counter care as straightforward", () => {
    const s = suggest(ctx(URI));
    expect(codes(s)).toEqual(["99212"]);
    expect(s.mdm?.problems.why).toMatch(/self-limited/);
  });
  it("counts two tests as limited data, and bills the dipstick", () => {
    const s = suggest(ctx(UTI));
    expect(s.mdm?.data.level).toBe(1);
    expect(codes(s)).toEqual(["99213", "81002"]);
  });
  it("treats prescription-strength ibuprofen as a prescription", () => {
    expect(suggest(ctx(BACK)).mdm?.risk.why).toMatch(/prescription-strength/);
  });
  it("bills the blood draw for labs sent out today, and the A1c run in the office", () => {
    expect(codes(suggest(ctx(HTN)))).toEqual(["99213", "36415"]);
    expect(codes(suggest(ctx(DM)))).toEqual(["99213", "83036 QW"]);
    expect(codes(suggest(ctx(LIPIDS)))).toEqual(["99213"]);
  });
  it("adds Medicare's add-on for ongoing care of a chronic condition", () => {
    expect(codes(suggest(ctx({ ...HTN, kind: "medicare" })))).toEqual(["99213", "36415", "G2211"]);
    expect(codes(suggest(ctx({ ...STREP, kind: "medicare" })))).toEqual(["99213", "87880 QW"]);
  });
  it("uses new-patient codes when there's been no visit in three years", () => {
    const s = suggest(ctx({ ...HTN, isNew: true, visit: "New patient visit", p: "Continue lisinopril 10 mg. Records release signed. Routine labs ordered." }));
    expect(codes(s)).toEqual(["99203"]);
  });
  it("reads 'continue current medications' against the medication list", () => {
    const r = riskOfManagement("Continue current medications. Recheck in 3 months.", "", [{ name: "Lisinopril", status: "active" }]);
    expect(r).toEqual({ level: 2, why: "prescription drug management (continuing lisinopril)" });
  });
  it("moves up a level for two stable chronic illnesses, or one that's worse", () => {
    expect(problemsAddressed([{ code: "I10", label: "" }, { code: "E78.5", label: "" }], "Both stable.").level).toBe(2);
    expect(problemsAddressed([{ code: "E11.9", label: "" }], "Diabetes, not at goal.").level).toBe(2);
    expect(problemsAddressed([{ code: "E11.9", label: "" }], "Diabetes, no side effects from metformin.").level).toBe(1);
  });
  it("counts each unique test once and needs three for moderate data", () => {
    expect(dataReviewed("CBC, TSH and a basic metabolic panel ordered.").level).toBe(2);
    expect(dataReviewed("Basic metabolic panel today.").tests).toEqual(["basic metabolic panel"]);
  });
  it("codes by time when the documented minutes reach a higher level, and adds prolonged time", () => {
    expect(documentedMinutes("Total time today 42 minutes, most in counseling.")).toBe(42);
    expect(codes(suggest(ctx({ ...LIPIDS, p: LIPIDS.p + " Total time 42 minutes." })))).toEqual(["99215"]);
    expect(codes(suggest(ctx({ ...LIPIDS, p: LIPIDS.p + " Total time 72 minutes." })))).toEqual(["99215", "99417"]);
  });
});

describe("preventive and wellness visits", () => {
  it("codes a physical by age and new or established", () => {
    expect(codes(suggest(ctx({ ...PHYSICAL, visit: "Annual physical", age: 46 })))).toEqual(["99396"]);
    expect(codes(suggest(ctx({ ...PHYSICAL, visit: "New patient visit", age: 30, isNew: true })))).toEqual(["99385"]);
  });
  it("gives Medicare the wellness visit instead", () => {
    const s = suggest(ctx({ ...PHYSICAL, visit: "Annual physical", age: 70, kind: "medicare" }));
    expect(codes(s)).toEqual(["G0439"]);
    expect(s.notes.join(" ")).toMatch(/physical exam part/);
  });
});

describe("vaccines and modifiers", () => {
  it("adds the vaccine, its administration, Z23, and modifier 25 on the visit", () => {
    const s = suggest(ctx({ ...HTN, immunizations: [{ vaccine: "Influenza vaccine, trivalent", sku: "VAC-FLU" }] }));
    expect(codes(s)).toEqual(["99213 25", "36415", "90656", "90471"]);
    expect(s.diagnoses.map((d) => d.code)).toEqual(["I10", "Z23"]);
    expect(s.lines.find((l) => l.code === "90656")?.pointers).toEqual([2]);
  });
  it("uses G0008 for a Medicare flu shot, and keeps the add-on", () => {
    expect(codes(suggest(ctx({ ...HTN, kind: "medicare", immunizations: [{ vaccine: "Flu", sku: "VAC-FLU" }] })))).toEqual(["99213 25", "36415", "90656", "G0008", "G2211"]);
  });
  it("puts a video visit at home with modifier 95, and bills nothing done in a room", () => {
    const s = suggest(ctx({ ...HTN, visit: "Telehealth visit", o: "Video visit. Alert, in no distress." }));
    expect(s.pos).toBe("10");
    expect(codes(s)).toEqual(["99213 95"]);
  });
});

describe("what it expects to be paid", () => {
  it("splits the contracted rate between the insurer and the copay", () => {
    const s = suggest(ctx({ ...STREP, rates: { "99213": 118.3, "87880": 20.8 } }));
    expect(s.expected).toEqual({ insurer: 114.1, patient: 25 });
  });
  it("leaves the estimate out when a rate is missing", () => {
    expect(suggest(ctx({ ...STREP, rates: { "99213": 118.3 } })).expected).toBeNull();
  });
});
