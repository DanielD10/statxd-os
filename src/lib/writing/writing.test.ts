import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseCleanCopy } from "./clean";
import { readiness } from "./readiness";
import { checkText } from "./speller";
import { vocabularyFor } from "./vocab";

// The browser loads the dictionary from this site; here it's read from the same files.
beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) => new Response(readFileSync(join(process.cwd(), "public", url))));
});

const flagged = async (text: string, vocabulary: string[] = vocabularyFor("clinic"), clinical = true) =>
  (await checkText(text, { vocabulary, clinical })).map((i) => `${i.kind}: ${text.slice(i.start, i.end)}${i.fixes[0] ? ` → ${i.fixes[0]}` : ""}`);

describe("the spelling check", () => {
  it("catches misspellings and suggests the word", async () => {
    expect(await flagged("The pateint denies fever and recieved her shot.")).toEqual(["spelling: pateint → patient", "spelling: recieved → received"]);
    expect(await flagged("Swelling in the left knee, tendrness over the joint line.")).toEqual(["spelling: tendrness → tenderness"]);
  }, 30_000);

  it("knows clinical words, shorthand and initialisms", async () => {
    expect(await flagged("Pt afebrile, NAD. HEENT atraumatic, TMs clear. Lungs CTAB. Amoxicillin 500 mg PO BID x10 days, f/u in 2 wks prn.")).toEqual([]);
  });

  it("learns a business's own words and names", async () => {
    expect((await flagged("Seen by Dr. Okonkwo in Bexar County.", [])).map((x) => x.split(" →")[0])).toEqual(["spelling: Okonkwo", "spelling: Bexar"]);
    expect(await flagged("Seen by Dr. Okonkwo in Bexar County.", ["Okonkwo", "Bexar"])).toEqual([]);
  });

  it("puts a safety problem ahead of anything else in the same place", async () => {
    expect(await flagged("Lisinopril 10 mg QD. Insulin 10U at night.")).toEqual(["safety: QD → daily", "safety: 10U → 10 units"]);
    expect(await flagged("Aspirin Q.D. with food. Metformin Q.O.D.")).toEqual(["safety: Q.D. → daily", "safety: Q.O.D. → every other day."]);
    expect(await flagged("Lisinopril 10 mg QD.", [], false)).toEqual([]);
  });

  it("passes every shortcut the demos come with", async () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/0016_writing.sql"), "utf8");
    const rows = [...sql.matchAll(/\('(\w+)', '(\w+)', '[^']*', '((?:[^']|'')*)'\)/g)].map((m) => ({ industry: m[1], trigger: m[2], body: m[3].replace(/''/g, "'") }));
    expect(rows.length).toBe(10);
    for (const r of rows) expect([r.trigger, await flagged(r.body, vocabularyFor(r.industry), r.industry === "clinic")]).toEqual([r.trigger, []]);
  });
});

describe("before a note is signed", () => {
  const full = { subjective: "Sore throat for three days, worse at night, no cough.", objective: "Tonsillar exudate, rapid strep positive.", assessment: "Strep pharyngitis", plan: "Amoxicillin 500 mg BID x10 days. Return if not better in 48 hours.", code: "J02.0" };

  it("is quiet when the note is complete", () => {
    expect(readiness(full, "code")).toEqual([]);
  });

  it("says what's missing", () => {
    expect(readiness({}, "code")).toEqual(["No history yet (subjective).", "No exam or results (objective).", "No assessment.", "No plan.", "No diagnosis code yet. The claim needs one."]);
    expect(readiness({ ...full, subjective: "Sore throat." })).toContain("The history is very short. Add what brought them in, when it started and how it's changed.");
    expect(readiness({ ...full, plan: "Amoxicillin 500 mg BID x10 days." })).toEqual(["Say when they should follow up or come back."]);
    expect(readiness({ ...full, assessment: "1. Strep pharyngitis 2. Elevated blood pressure", plan: "Amoxicillin 500 mg BID x10 days, f/u 2 weeks." })).toEqual(["Each problem in the assessment should have its own plan."]);
  });
});

describe("AIDE's clean copy", () => {
  const fields = [
    { name: "plan", label: "Plan", text: "amoxicilin 500mg bid, return if not beter" },
    { name: "assessment", label: "Assessment", text: "strep" },
  ];

  it("takes one corrected text per field", () => {
    expect(parseCleanCopy('Here you go:\n{"plan": "Amoxicillin 500 mg BID. Return if not better.", "assessment": "Strep"}', fields)).toEqual({ plan: "Amoxicillin 500 mg BID. Return if not better.", assessment: "Strep" });
  });

  it("drops what isn't a proofread and refuses what isn't JSON", () => {
    expect(parseCleanCopy(`{"plan": "${"Something much longer ".repeat(20)}", "other": "x"}`, fields)).toEqual({});
    expect(parseCleanCopy("Sorry, I can't do that.", fields)).toBeNull();
  });
});
