import { describe, expect, it } from "vitest";
import { answerText, cleanFields, enoughInk, keyFor } from "@/lib/forms";

describe("form templates", () => {
  it("keeps keys when a question is reworded, and makes new ones from labels", () => {
    const out = cleanFields([
      { key: "allergies", label: "Any allergies?", type: "long", required: true },
      { label: "Emergency contact", type: "text" },
      { label: "Emergency contact", type: "phone" },
    ]);
    expect(out.map((f) => f.key)).toEqual(["allergies", "emergency_contact", "emergency_contact_2"]);
    expect(out[0]).toEqual({ key: "allergies", label: "Any allergies?", type: "long", required: true });
  });

  it("refuses a question without a label, an unknown kind, or a choice with one option", () => {
    expect(() => cleanFields([{ label: " ", type: "text" }])).toThrow(/needs a label/);
    expect(() => cleanFields([{ label: "Shoe size", type: "slider" }])).toThrow(/what kind of answer/);
    expect(() => cleanFields([{ label: "Plan", type: "choice", options: "Gold\n\n Gold " }])).toThrow(/at least two choices/);
    expect(cleanFields([{ label: "Plan", type: "choice", options: "Gold\nSilver\nGold" }])[0].options).toEqual(["Gold", "Silver"]);
    expect(() => cleanFields("nope")).toThrow(/didn't come through/);
  });

  it("won't take a key that isn't safe, or one already used", () => {
    const out = cleanFields([
      { key: "x; drop table", label: "Name", type: "text" },
      { key: "name", label: "Other name", type: "text" },
    ]);
    expect(out.map((f) => f.key)).toEqual(["name", "other_name"]);
    expect(keyFor("¿Cómo está?", new Set())).toBe("como_esta");
  });
});

describe("signatures", () => {
  it("counts a few real strokes, not a dot or a scribble of markup", () => {
    expect(enoughInk("M40 120 L60 90 L80 70 L100 90 L120 130 L140 100 L160 80")).toBe(true);
    expect(enoughInk("M40 120 L41 121")).toBe(false);
    expect(enoughInk("M40 120 L42 90 L41 70 L43 90 L40 130 L42 100 L41 80")).toBe(false);
    expect(enoughInk('<svg onload="x">')).toBe(false);
  });

  it("reads answers back the way people wrote them", () => {
    expect(answerText({ key: "p", label: "Phone", type: "phone" }, "2105550142")).toBe("(210) 555-0142");
    expect(answerText({ key: "d", label: "Born", type: "date" }, "1984-05-02")).toBe("May 2, 1984");
    expect(answerText({ key: "c", label: "Agree", type: "check" }, "yes")).toBe("Checked");
    expect(answerText({ key: "t", label: "Notes", type: "text" }, undefined)).toBe("");
  });
});
