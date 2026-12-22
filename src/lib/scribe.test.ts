import { describe, expect, it } from "vitest";
import { readHeard, transcribe } from "@/lib/deepgram";
import { matchPayer, parseCard, parseReceipt } from "@/lib/photo-read";
import { codeText, parseDraft, sampleVisit, scribeInput, type ScribeContext } from "@/lib/scribe";

describe("the scribe's speech to text", () => {
  it("keeps one speaker's run together and numbers speakers from one", () => {
    const h = readHeard({
      metadata: { duration: 64.6 },
      results: {
        utterances: [
          { speaker: 0, transcript: "What brings you in?" },
          { speaker: 1, transcript: "My throat." },
          { speaker: 1, transcript: "Since Sunday." },
          { speaker: 0, transcript: "" },
          { speaker: 0, transcript: "Any fever?" },
        ],
      },
    });
    expect(h).toEqual({ seconds: 65, text: "Speaker 1: What brings you in?\nSpeaker 2: My throat. Since Sunday.\nSpeaker 1: Any fever?" });
  });

  it("falls back to the plain transcript, and to nothing", () => {
    expect(readHeard({ results: { channels: [{ alternatives: [{ transcript: " Hello there. " }] }] } })).toEqual({ seconds: 0, text: "Hello there." });
    expect(readHeard({})).toEqual({ seconds: 0, text: "" });
  });

  it("sends the audio to the medical model with the key, and says plainly when the key is refused", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    let seen: { url: string; init: RequestInit } | null = null;
    const ok = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ metadata: { duration: 2 }, results: { utterances: [{ speaker: 0, transcript: "Hi." }] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const h = await transcribe(new Blob(["x"], { type: "audio/webm;codecs=opus" }), ok);
    expect(h.text).toBe("Speaker 1: Hi.");
    const url = new URL(seen!.url);
    expect(url.pathname).toBe("/v1/listen");
    expect(url.searchParams.get("model")).toBe("nova-3-medical");
    expect(url.searchParams.get("diarize_model")).toBe("latest");
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe("Token dg-test");
    expect((seen!.init.headers as Record<string, string>)["Content-Type"]).toBe("audio/webm");
    const refused = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(transcribe(new Blob(["x"]), refused)).rejects.toThrow(/key was refused/);
    delete process.env.DEEPGRAM_API_KEY;
    await expect(transcribe(new Blob(["x"]), ok)).rejects.toThrow(/DEEPGRAM_API_KEY/);
  });
});

describe("the scribe's draft", () => {
  it("reads a draft and drops codes that aren't ICD-10", () => {
    const d = parseDraft(
      'Here you go: {"subjective": " Sore throat. ", "objective": "Exudate.", "assessment": "Strep.", "plan": "Amoxicillin.", "instructions": "Take it all.", "codes": [{"code": "j02.0", "label": "Streptococcal pharyngitis"}, {"code": "99213", "label": "Visit"}, {"code": "Z23", "label": "Immunization"}], "check": ["Temperature wasn\'t said.", 4]}',
    );
    expect(d).toEqual({
      subjective: "Sore throat.",
      objective: "Exudate.",
      assessment: "Strep.",
      plan: "Amoxicillin.",
      instructions: "Take it all.",
      codes: [
        { code: "J02.0", label: "Streptococcal pharyngitis" },
        { code: "Z23", label: "Immunization" },
      ],
      check: ["Temperature wasn't said."],
    });
    expect(codeText(d!.codes[0])).toBe("J02.0 Streptococcal pharyngitis");
  });

  it("turns away what isn't a note", () => {
    expect(parseDraft("I can't help with that.")).toBeNull();
    expect(parseDraft('{"codes": []}')).toBeNull();
    expect(parseDraft("[1, 2]")).toBeNull();
  });

  it("picks a sample visit that fits the reason, and a plain follow-up otherwise", () => {
    expect(sampleVisit("Sore throat, fever").join(" ")).toMatch(/rapid strep/);
    expect(sampleVisit("Burning with urination").join(" ")).toMatch(/nitrofurantoin/);
    expect(sampleVisit("Low back pain").join(" ")).toMatch(/Straight leg raise/);
    expect(sampleVisit("Thyroid follow-up").join(" ")).toMatch(/since the last visit/);
    expect(sampleVisit(null).length).toBe(2);
  });

  it("gives AIDE the chart facts, what's already written, and the transcript", () => {
    const c: ScribeContext = {
      status: "recording",
      encounter_status: "open",
      sample: false,
      transcript: "Speaker 1: Hi.",
      visit_type: "Sick visit",
      reason: "Sore throat",
      patient: { age: 34, sex: "F", lang: "es" },
      note: { subjective: "Throat pain x3 days", objective: "", assessment: null },
      vitals: { temp_f: 101.2, bp: "118/76" },
      allergies: ["Penicillin (hives)"],
      medications: [],
    };
    const text = scribeInput(c);
    expect(text).toContain("Visit: Sick visit, for Sore throat. Patient: 34-year-old female.");
    expect(text).toContain("temp f 101.2, bp 118/76");
    expect(text).toContain("Allergies on the chart: Penicillin (hives).");
    expect(text).toContain("Current medicines on the chart: none on file.");
    expect(text).toContain("subjective: Throat pain x3 days");
    expect(text).not.toContain("objective:");
    expect(text.endsWith("The recording:\nSpeaker 1: Hi.")).toBe(true);
  });
});

describe("photos into forms", () => {
  it("reads a card, and never keeps an ID that isn't one", () => {
    const c = parseCard('{"payer": "Aetna", "member_id": "W123 456 789", "group_no": "<script>", "copay": "$30", "subscriber_name": "Maria  Lopez", "unsure": ["group number blurry"]}');
    expect(c).toMatchObject({ payer: "Aetna", member_id: "W123 456 789", group_no: "", copay: 30, subscriber_name: "Maria Lopez", unsure: ["group number blurry"] });
    expect(parseCard('{"plan": "PPO"}')).toBeNull();
    expect(parseCard("no card here")).toBeNull();
  });

  it("reads a receipt into the business's own categories", () => {
    const cats = ["Supplies", "Fuel", "Meals"];
    expect(parseReceipt('{"payee": "Shell", "date": "2026-12-19", "total": "48.10", "tax": null, "category": "fuel", "note": "Diesel"}', cats)).toEqual({
      payee: "Shell",
      date: "2026-12-19",
      total: 48.1,
      tax: null,
      category: "Fuel",
      note: "Diesel",
      unsure: [],
    });
    expect(parseReceipt('{"payee": "Shell", "date": "2026-13-45", "total": -3, "category": "Gas"}', cats)).toMatchObject({ date: "", total: 0, category: "" });
  });

  it("matches the insurer on the card to the practice's list only when it's clear", () => {
    const payers = [
      { id: "a", name: "Aetna" },
      { id: "b", name: "Blue Cross Blue Shield of Texas" },
      { id: "c", name: "UnitedHealthcare" },
      { id: "d", name: "United Healthcare Community Plan" },
    ];
    expect(matchPayer("BlueCross BlueShield of Texas", payers)).toBe("b");
    expect(matchPayer("Blue Cross Blue Shield of Texas", payers)).toBe("b");
    expect(matchPayer("AETNA INC", payers)).toBe("a");
    expect(matchPayer("United", payers)).toBeNull();
    expect(matchPayer("", payers)).toBeNull();
  });
});
