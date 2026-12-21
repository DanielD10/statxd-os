import { describe, expect, it } from "vitest";
import { clinicalSafety, expand, grammar, skipWord, words } from "./rules";

const fixes = (text: string, fn = grammar) => fn(text).map((i) => `${text.slice(i.start, i.end)} → ${i.fixes[0] ?? ""}`);

describe("grammar", () => {
  it("catches doubled words, a/an, a lowercase I and sentence starts", () => {
    expect(fixes("She said the the pump was down.")).toContain("the the → the");
    expect(fixes("Ordered a MRI and an x-ray. Gave an unit of insulin.")).toEqual(expect.arrayContaining(["a → an", "an → a"]));
    expect(fixes("Ordered an MRI, an hour later a CBC.")).toEqual([]);
    expect(fixes("Then i called her back.")).toContain("i → I");
    expect(fixes("Pt seen today. she feels better.")).toContain("s → S");
    expect(fixes("Seen by Dr. Ruiz. Pt. reports less pain.")).toEqual([]);
    expect(fixes("patient reports less pain.")).toEqual(["p → P"]);
    expect(fixes("  iPhone photo attached.")).toEqual([]);
  });

  it("tidies spacing and the common mix-ups", () => {
    expect(fixes("Rods parted  again , no injury;crew safe.")).toEqual(expect.arrayContaining(["   →  ", "  → ", "; → ; "]));
    expect(fixes("Better then last week, could of been worse, alot of rain.")).toEqual(expect.arrayContaining(["Better then → Better than", "could of → could have", "alot → a lot"]));
  });
});

describe("the do-not-use list", () => {
  it("flags U, IU, QD, QOD, trailing and missing zeros, MS", () => {
    const f = fixes("Insulin 10U nightly, vitamin D 1000 IU, lisinopril 10 mg QD, aspirin QOD, warfarin 5.0 mg, colchicine .5 mg, MSO4 2 mg IV", clinicalSafety);
    expect(f).toEqual(
      expect.arrayContaining(["10U → 10 units", "1000 IU → 1000 International Units", "QD → daily", "QOD → every other day", "5.0 mg → 5 mg", " .5 mg →  0.5 mg", "MSO4 → morphine sulfate"]),
    );
  });

  it("leaves ordinary decimals and words alone", () => {
    expect(clinicalSafety("Temp 98.6, weight 81.5 kg, takes 2.5 mg daily. Quick question about the quad strain.")).toEqual([]);
  });
});

describe("words and shortcuts", () => {
  it("skips initialisms, measures, emails and web addresses", () => {
    const t = "HEENT normal, 120mg, mail jo@clinic.com or www.statxd.com today";
    const kept = words(t)
      .filter((w) => !skipWord(t, w))
      .map((w) => w.word);
    expect(kept).toEqual(["normal", "mail", "or", "today"]);
  });

  it("expands a shortcut when followed by a space", () => {
    const s = [{ trigger: "pe", body: "Well appearing, no distress." }];
    expect(expand("Exam: .pe ", 10, s)).toEqual({ value: "Exam: Well appearing, no distress. ", cursor: 35 });
    expect(expand("Exam: .px ", 10, s)).toBeNull();
    expect(expand("1.5 mg", 6, s)).toBeNull();
    // A blank in the shortcut is selected, ready to type over.
    expect(expand(".swab ", 6, [{ trigger: "swab", body: "Fluid level at ___ ft." }])).toEqual({ value: "Fluid level at ___ ft. ", cursor: 15, selectEnd: 18 });
  });
});
