/** The scribe's words: how AIDE is asked to draft a note from a visit, how its draft is read back, and the demo's sample visits. */

export type NoteDraft = {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  instructions: string;
  codes: { code: string; label: string }[];
  /** What the provider should look at before signing. */
  check: string[];
};

export const NOTE_PARTS = ["subjective", "objective", "assessment", "plan", "instructions"] as const;

// ICD-10-CM: a letter, two characters, then up to four after the dot.
const ICD10 = /^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/;

export function scribeSystem(lang: string | null | undefined): string {
  return `You write a clinical note from a recorded visit, for the provider to review, change and sign. Nothing you write reaches the chart until the provider saves it.

Rules:
- Use only what was said in the visit and the chart facts you're given. Never invent exam findings, vital signs, test results, doses or history. If something a note usually has wasn't said, leave it out and list it under "check".
- The transcript is labeled by speaker number. One speaker is the provider, one is the patient, and there may be others, like a parent or an interpreter. Work out who is who from what they say. Speaker numbers restart in each part of the recording, so the same person can have a different number from part to part.
- Write the way clinicians write: short, plain and specific. Subjective: the patient's account (onset, duration, severity, what helps, what was ruled out). Objective: the exam, results and vital signs that were said aloud or are in the chart for this visit. Assessment: the diagnosis or impression, with the reasoning in a sentence. Plan: tests, medicines with dose and length as said, follow-up and when to come back sooner.
- Instructions: what the patient should do, in plain words they can follow, in ${lang === "es" ? "Spanish" : "English"}. Under 600 characters.
- Codes: up to three ICD-10-CM codes that fit the assessment, most important first, each with its short name. Only codes you're sure of.
- "check": short items for the provider to look at before signing: anything the note usually needs that wasn't said, anything that conflicts with the chart (allergies, current medicines), and any dose that looks unusual. An empty list if there's nothing.

Reply with JSON only, nothing before or after it:
{"subjective": "", "objective": "", "assessment": "", "plan": "", "instructions": "", "codes": [{"code": "", "label": ""}], "check": []}`;
}

export type ScribeContext = {
  status: string;
  encounter_status: string;
  sample: boolean;
  transcript: string;
  visit_type: string;
  reason: string;
  patient: { age: number | null; sex: string | null; lang: string | null };
  note: Partial<Record<(typeof NOTE_PARTS)[number], string | null>>;
  vitals: Record<string, string | number> | null;
  allergies: string[];
  medications: string[];
};

const SEX: Record<string, string> = { F: "female", M: "male", female: "female", male: "male" };

/** What AIDE is given: the visit, the chart facts that matter, what the provider already wrote, and the transcript. */
export function scribeInput(c: ScribeContext): string {
  const who = [c.patient.age != null ? `${c.patient.age}-year-old` : "", SEX[c.patient.sex ?? ""] ?? "patient"].filter(Boolean).join(" ");
  const vitals = c.vitals && Object.keys(c.vitals).length ? Object.entries(c.vitals).map(([k, v]) => `${k.replace("_", " ")} ${v}`).join(", ") : "none recorded";
  const written = NOTE_PARTS.map((k) => [k, (c.note[k] ?? "").trim()] as const).filter(([, v]) => v);
  return [
    `Visit: ${c.visit_type}${c.reason ? `, for ${c.reason}` : ""}. Patient: ${who}.`,
    `Vital signs recorded for this visit: ${vitals}.`,
    `Allergies on the chart: ${c.allergies.length ? c.allergies.join("; ") : "none on file"}.`,
    `Current medicines on the chart: ${c.medications.length ? c.medications.join("; ") : "none on file"}.`,
    written.length ? `What the provider has already written in the note:\n${written.map(([k, v]) => `${k}: ${v}`).join("\n")}` : "The provider hasn't written anything in the note yet.",
    `The recording:\n${c.transcript.trim()}`,
  ].join("\n\n");
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** AIDE's draft, or null when what came back isn't a note. */
export function parseDraft(raw: string): NoteDraft | null {
  const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const d: NoteDraft = {
    subjective: str(p.subjective, 4000),
    objective: str(p.objective, 4000),
    assessment: str(p.assessment, 2000),
    plan: str(p.plan, 4000),
    instructions: str(p.instructions, 1200),
    codes: (Array.isArray(p.codes) ? p.codes : [])
      .map((c) => ({ code: str((c as Record<string, unknown>)?.code, 10).toUpperCase(), label: str((c as Record<string, unknown>)?.label, 120) }))
      .filter((c) => ICD10.test(c.code))
      .slice(0, 3),
    check: (Array.isArray(p.check) ? p.check : []).map((x) => str(x, 300)).filter(Boolean).slice(0, 8),
  };
  return d.subjective || d.assessment || d.plan ? d : null;
}

/** A draft as the form's code box wants it: "J02.0 Streptococcal pharyngitis". */
export const codeText = (c: { code: string; label: string } | undefined) => (c ? `${c.code} ${c.label}`.trim() : "");

/* ── The demo's sample visits: a short, believable conversation for each kind of demo visit ── */

const P = "Speaker 1";
const Q = "Speaker 2";
const lines = (...l: [string, string][]) => l.map(([who, t]) => `${who}: ${t}`).join("\n");

const SAMPLES: { match: RegExp; parts: string[] }[] = [
  {
    match: /throat/i,
    parts: [
      lines(
        [P, "Hi, I'm Dr. Ruiz. What brings you in today?"],
        [Q, "My throat has been killing me since Sunday. It hurts to swallow, and I had a fever last night, about 101."],
        [P, "Any cough or runny nose?"],
        [Q, "No cough, no runny nose. Just the throat, and I feel achy all over."],
        [P, "Anyone sick at home?"],
        [Q, "My son had strep last week."],
        [P, "Any trouble breathing, drooling, or trouble opening your mouth?"],
        [Q, "No, nothing like that."],
      ),
      lines(
        [P, "Let me take a look. Your tonsils are swollen with white patches, and the glands in your neck are tender. Ears look fine, lungs are clear. We'll do a rapid strep."],
        [P, "The rapid strep is positive. I'm starting amoxicillin, 500 milligrams twice a day for ten days. Finish all of it, even once you feel better."],
        [Q, "Can I go to work tomorrow?"],
        [P, "Stay home until you've had a full day of antibiotics and no fever. Ibuprofen or Tylenol for the pain, warm salt water gargles, plenty of fluids. Come back if you can't keep liquids down, have trouble breathing, or you're not better in two or three days."],
      ),
    ],
  },
  {
    match: /cough|congestion/i,
    parts: [
      lines(
        [P, "What's going on?"],
        [Q, "I've had a cough and a stuffy nose for about five days. Now my ears feel full."],
        [P, "Any fever?"],
        [Q, "Maybe 99 the first day. Not since."],
        [P, "Are you coughing anything up?"],
        [Q, "Some clear mucus, mostly in the morning."],
        [P, "Shortness of breath, wheezing, chest pain?"],
        [Q, "No. And I don't smoke."],
      ),
      lines(
        [P, "Ears look normal, your nose is congested, throat a little red, lungs are clear. This is a viral cold, so an antibiotic won't help."],
        [Q, "What can I take for it?"],
        [P, "Saline spray, honey for the cough, rest and fluids. Mucinex is fine if it helps. It can take ten days to two weeks to clear. Come back if you get a high fever, trouble breathing, or it's getting worse after ten days."],
      ),
    ],
  },
  {
    match: /urinat|urine|bladder/i,
    parts: [
      lines(
        [P, "Tell me what's going on."],
        [Q, "It burns when I pee, since yesterday, and I keep feeling like I have to go."],
        [P, "Any blood in the urine?"],
        [Q, "Maybe a little pink this morning."],
        [P, "Fever, chills, pain in your back or side?"],
        [Q, "No fever. No back pain."],
      ),
      lines(
        [P, "Your urine dip shows leukocytes and nitrites, and you're not tender over your kidneys. This is a bladder infection. I'm sending nitrofurantoin, 100 milligrams twice a day for five days, and the urine goes out for culture."],
        [Q, "Okay. Anything else I should do?"],
        [P, "Drink plenty of water. Call us if you get a fever, back pain or vomiting, or you're not better in two days. If the culture says a different antibiotic would work better, we'll call you."],
      ),
    ],
  },
  {
    match: /back/i,
    parts: [
      lines(
        [P, "What brings you in?"],
        [Q, "My lower back. I was moving furniture Saturday and felt it pull. It's been sore since, worse when I bend over."],
        [P, "Does the pain go down either leg?"],
        [Q, "No, it stays in my back, more on the right."],
        [P, "Any numbness, weakness, or trouble controlling your bladder or bowels?"],
        [Q, "No, nothing like that."],
        [P, "What have you tried?"],
        [Q, "Ibuprofen helps some."],
      ),
      lines(
        [P, "You're tender over the muscles on the right side of your lower back. Straight leg raise is negative on both sides, and your strength and reflexes are normal. This is a muscle strain."],
        [P, "Keep moving and skip bed rest. Ibuprofen 600 milligrams with food up to three times a day, heat, and the stretches on this sheet. Most people are better in two to four weeks. If you get leg weakness, numbness between your legs, or trouble with your bladder, go to the emergency room."],
      ),
    ],
  },
  {
    match: /blood pressure/i,
    parts: [
      lines(
        [P, "How have the home blood pressure readings been?"],
        [Q, "Mostly around 135 over 85. A couple higher when work was stressful."],
        [P, "Taking the lisinopril every morning?"],
        [Q, "Every morning. No cough or anything from it."],
        [P, "Headaches, chest pain, shortness of breath, swelling in your legs?"],
        [Q, "No."],
        [P, "How are the walking and the salt going?"],
        [Q, "Walking three days a week now. I still eat out a lot."],
      ),
      lines(
        [P, "Your pressure today is about where your home readings are. Heart and lungs sound good and there's no swelling. You're close to goal."],
        [P, "Let's keep the lisinopril at 10 milligrams, walk five days a week, and cut back on the salty takeout. We'll check kidney function and potassium today, and I'll see you in three months."],
      ),
    ],
  },
  {
    match: /diabet/i,
    parts: [
      lines(
        [P, "How have the sugars been?"],
        [Q, "Fasting mostly in the 130s. I've cut way back on soda."],
        [P, "Taking the metformin twice a day?"],
        [Q, "With breakfast and dinner. My stomach's fine with it now."],
        [P, "Any lows, shakiness or sweating?"],
        [Q, "No."],
        [P, "Numbness or tingling in your feet? Any sores?"],
        [Q, "No. My last eye exam was over a year ago, though."],
      ),
      lines(
        [P, "Your A1c came back at 7.4, down from 8.1. Your feet look good and feeling is normal with the monofilament."],
        [P, "Keep the metformin at 1000 milligrams twice a day. Get that eye exam scheduled, and we'll recheck the A1c in three months. Keep up the walking and the no-soda."],
      ),
    ],
  },
];

const FALLBACK = [
  lines(
    [P, "How have you been since the last visit?"],
    [Q, "Pretty good. I've been taking everything the way you said."],
    [P, "Any side effects from the medicine?"],
    [Q, "None."],
    [P, "Anything new? Chest pain, shortness of breath, trouble sleeping?"],
    [Q, "Just tired some afternoons. I only get about six hours because I go to bed late."],
  ),
  lines(
    [P, "Your exam is normal today, and the labs from last week are stable. Let's keep your medicine the same."],
    [P, "Try for seven to eight hours of sleep, and we'll recheck labs in six months. If the tiredness gets worse, tell me and we'll look into it."],
  ),
];

/** The demo's scripted conversation for a visit, picked by its reason. */
export function sampleVisit(reason: string | null | undefined): string[] {
  return SAMPLES.find((s) => s.match.test(reason ?? ""))?.parts ?? FALLBACK;
}
