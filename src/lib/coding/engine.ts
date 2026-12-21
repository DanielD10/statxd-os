/**
 * Suggests the codes for a signed visit from what the note says, and says why.
 *
 * Office visits follow the 2021 office E/M rules: the level comes from medical
 * decision making (two of three: problems addressed, data reviewed, risk of
 * the management), or from total time on the day when that's higher.
 * Preventive visits go by age and whether the patient is new. In-office
 * tests and vaccines become their own lines, with the modifiers insurers
 * expect. A coder reviews every suggestion before a claim is made.
 */
import {
  DATA_NAME,
  DESCRIPTION,
  EM_EST,
  EM_NEW,
  isChronic,
  isPreventiveDx,
  isSymptom,
  MDM_NAME,
  NEEDS_25,
  OVER_THE_COUNTER,
  PRESCRIPTION,
  preventiveCode,
  PROBLEMS_NAME,
  RISK_NAME,
  TESTS,
  TIME_EST,
  TIME_NEW,
  VACCINES,
  WAIVED,
} from "./codes";

export type PayerKind = "commercial" | "medicare" | "medicaid" | "tricare" | "workers_comp" | "other" | "self";

export type CodingContext = {
  encounter: { id: string; visit_type: string; reason: string; status: string; billing: string; started_at: string; service_date: string; provider_id: string | null };
  note: { subjective: string; objective: string; assessment: string; plan: string; codes: { code: string; label: string }[] } | null;
  patient: { id: string; name: string; dob: string | null; sex: string | null; age: number | null; new_patient: boolean };
  problems: { icd10: string | null; description: string; status: string }[];
  medications: { name: string; dose: string; status: string }[];
  immunizations: { vaccine: string; sku: string | null }[];
  policy: { id: string; payer: string; payer_id: string | null; kind: string; member_id: string; copay: number; eligibility: string; checked_at: string | null } | null;
  fees: Record<string, { charge: number; description: string }>;
  rates: Record<string, number>;
  claim_id: string | null;
};

export type Level = 0 | 1 | 2 | 3;
export type Element = { level: Level; why: string };

export type SuggestedLine = {
  code: string;
  modifiers: string[];
  pointers: number[];
  units: number;
  charge: number;
  description: string;
  why: string;
  /** What the insurer's contract says it allows, when the practice has the rate. */
  allowed: number | null;
};

export type Suggestion = {
  pos: "11" | "10";
  diagnoses: { code: string; label: string; why: string }[];
  lines: SuggestedLine[];
  mdm: { problems: Element; data: Element; risk: Element; level: Level } | null;
  minutes: number | null;
  em: { code: string; basis: "mdm" | "time" | "preventive" | "wellness"; why: string } | null;
  notes: string[];
  expected: { insurer: number; patient: number } | null;
};

const lc = (s: string) => s.toLowerCase();

/** True when the words just before a match turn it around ("no", "denies", "without"). */
function negated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 30), index).toLowerCase();
  return /\b(no|not|without|denies|negative for|never)\b[^.;:]*$/.test(before);
}

function firstMention(text: string, words: string[]): string | null {
  const t = lc(text);
  let best: { word: string; at: number } | null = null;
  for (const w of words) {
    const m = new RegExp(`\\b${w.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`, "i").exec(t);
    if (m && !negated(t, m.index) && (!best || m.index < best.at)) best = { word: w, at: m.index };
  }
  return best?.word ?? null;
}

function middle(a: Level, b: Level, c: Level): Level {
  return [a, b, c].sort((x, y) => y - x)[1] as Level;
}

function listWords(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

const COUNT = ["no", "one", "two", "three", "four", "five", "six"];
const count = (n: number) => COUNT[n] ?? String(n);

/* ─────────────── the three parts of medical decision making ─────────────── */

export function problemsAddressed(dx: { code: string; label: string }[], assessment: string): Element {
  const a = lc(assessment);
  const chronic = dx.filter((d) => isChronic(d.code));
  const acute = dx.filter((d) => !isChronic(d.code) && !/^Z/i.test(d.code));
  if (/severe exacerbation|threat to (life|bodily function)|admit(ted|ting)? to (the )?hospital|sent to the (er|emergency)/.test(a)) {
    return { level: 3, why: "an illness that's a threat to life or function, or severely worse" };
  }
  const worse = /(exacerbat|worsen|flare|uncontrolled|not controlled|poorly controlled|not at goal|above goal|progressi|side effect)/.exec(a);
  if (chronic.length && worse && !negated(a, worse.index)) return { level: 2, why: "a chronic illness that's worse or not at goal" };
  if (chronic.length >= 2) return { level: 2, why: `${count(chronic.length)} stable chronic illnesses (${listWords(chronic.map((d) => d.code))})` };
  if (dx.some((d) => isSymptom(d.code)) && /uncertain|work-?up|evaluat|rule out/.test(a)) {
    return { level: 2, why: "a new problem not yet diagnosed, with an uncertain outcome" };
  }
  if (chronic.length === 1) return { level: 1, why: `one stable chronic illness (${chronic[0].label || chronic[0].code})` };
  if (acute.length) {
    const minor = /\bviral\b|self-limit|common cold|\bminor\b/.test(a);
    if (minor) {
      return acute.length >= 2 ? { level: 1, why: "two or more minor problems" } : { level: 0, why: `one self-limited problem (${acute[0].label || acute[0].code})` };
    }
    return { level: 1, why: `an acute, uncomplicated illness or injury (${acute[0].label || acute[0].code})` };
  }
  return { level: 0, why: dx.length ? "a minor problem" : "no problem coded in the note" };
}

export function dataReviewed(text: string): Element & { tests: string[] } {
  const tests: string[] = [];
  for (const [re, name] of TESTS) {
    const m = re.exec(text);
    if (m && !negated(text, m.index) && !tests.includes(name)) tests.push(name);
  }
  // "Metabolic panel" also matches the basic one; count it once.
  if (tests.includes("basic metabolic panel")) tests.splice(tests.indexOf("metabolic panel"), tests.includes("metabolic panel") ? 1 : 0);
  const docs = /(reviewed|went over) (the )?(outside|prior|external|old|hospital|er|specialist'?s?) (records|notes|labs|results)/i.test(text) ? 1 : 0;
  const historian = /independent historian|history (obtained|given|provided) (by|from)|per (his|her|their) (mother|father|parent|wife|husband|spouse|daughter|son|caregiver)/i.test(text);
  const interp = /independent(ly)? (interpret|review)(ed)? (the |his |her )?(x-?ray|ecg|ekg|ct|mri|image|imaging|tracing)|my (own )?(read|interpretation) of/i.test(text);
  const talked = /discussed (the )?(case|management|plan )?with (dr\.?|the )?\s?(cardiolog|surgeon|specialist|oncolog|nephrolog|endocrinolog|radiolog|hospitalist)/i.test(text);
  const cat1 = tests.length + docs + (historian ? 1 : 0);
  const testWords = tests.length ? `${count(tests.length)} ${tests.length === 1 ? "test" : "tests"} (${listWords(tests)})` : "";
  const parts = [testWords, docs ? "outside records reviewed" : "", historian ? "an independent historian" : ""].filter(Boolean);
  const cats = [cat1 >= 3, interp, talked].filter(Boolean).length;
  if (cats >= 2) return { level: 3, tests, why: `extensive: ${[...parts, interp ? "an independent reading of a test" : "", talked ? "management discussed with another physician" : ""].filter(Boolean).join("; ")}` };
  if (cat1 >= 3) return { level: 2, tests, why: listWords(parts) };
  if (interp) return { level: 2, tests, why: "an independent reading of a test" };
  if (talked) return { level: 2, tests, why: "management discussed with another physician" };
  if (cat1 >= 2 || historian) return { level: 1, tests, why: listWords(parts) };
  return { level: 0, tests, why: tests.length ? `${testWords}, short of the two that count` : "no tests or outside records" };
}

export function riskOfManagement(plan: string, assessment: string, meds: { name: string; status: string }[]): Element {
  const all = `${assessment}\n${plan}`;
  if (/decision (about|on|regarding) hospital|admit(ted|ting)? (to|into) (the )?hospital|sent (to|into) the (er|emergency)|to the emergency department|intensive monitoring for toxicity|\bDNR\b/i.test(all)) {
    return { level: 3, why: "a decision about hospital care" };
  }
  const rx = firstMention(plan, PRESCRIPTION);
  if (rx) return { level: 2, why: `prescription drug management (${rx})` };
  const strong = /ibuprofen (6|8)00 ?mg/i.exec(plan);
  if (strong) return { level: 2, why: "prescription drug management (prescription-strength ibuprofen)" };
  if (/continue (current|all|her|his|their|home) (medications?|meds)/i.test(all)) {
    const named = meds.filter((m) => m.status === "active" && PRESCRIPTION.some((p) => lc(m.name).includes(p))).map((m) => lc(m.name));
    if (named.length) return { level: 2, why: `prescription drug management (continuing ${listWords(named)})` };
  }
  if (/can'?t afford|cannot afford|unable to afford|no transportation/i.test(all)) return { level: 2, why: "treatment limited by the patient's circumstances" };
  const otc = firstMention(plan, ["ibuprofen", ...OVER_THE_COUNTER]);
  if (otc) return { level: 1, why: `over-the-counter treatment (${otc})` };
  return { level: 0, why: "no treatment that carries risk" };
}

/** Total minutes on the day, when the note documents them. */
export function documentedMinutes(text: string): number | null {
  const m = /total time[^0-9.]{0,25}(\d{1,3})\s*min/i.exec(text) ?? /(\d{1,3})\s*min(ute)?s?\s+(total|spent)/i.exec(text) ?? /spent\s+(\d{1,3})\s*min/i.exec(text);
  return m ? Number(m[1]) : null;
}

/* ─────────────── in-office services the note shows were done ─────────────── */

type Found = { code: string; modifiers: string[]; why: string; dx?: RegExp };

function servicesDone(objective: string, plan: string): Found[] {
  const o = objective;
  const p = plan;
  const both = `${o}\n${p}`;
  const out: Found[] = [];
  if (/rapid strep (test )?(positive|negative|done|performed|today)/i.test(both)) out.push({ code: "87880", modifiers: ["QW"], why: "The rapid strep test was run here. QW marks a CLIA-waived test.", dx: /^J0[23]|^R07/ });
  if (/rapid flu|influenza (a\/b )?test (positive|negative|done)/i.test(both)) out.push({ code: "87804", modifiers: ["QW"], why: "The rapid flu test was run here. QW marks a CLIA-waived test." });
  if (/covid (antigen|test|swab) (positive|negative|done)/i.test(both)) out.push({ code: "87811", modifiers: ["QW"], why: "The rapid COVID-19 test was run here. QW marks a CLIA-waived test." });
  if (/urine (dip|dipstick)|ua dip/i.test(o)) out.push({ code: "81002", modifiers: [], why: "The urine was dipped here, without a microscope.", dx: /^N3|^R3/ });
  if (/\bA1c (today|in (the )?office|point of care|done)/i.test(both)) out.push({ code: "83036", modifiers: ["QW"], why: "The A1c was run here today. QW marks a CLIA-waived test.", dx: /^E1[01]|^R73/ });
  if (/(metabolic panel|\bBMP\b|\bCMP\b|\bTSH\b|lipid panel|\bCBC\b|blood count)[^.]{0,30}\btoday\b|\bdrawn today\b|blood drawn/i.test(both)) {
    out.push({ code: "36415", modifiers: [], why: "Blood was drawn here for labs sent out today. The lab bills the tests; the practice bills the draw." });
  }
  if (/\b(ECG|EKG)\b[^.]{0,40}(shows|normal|sinus|done|performed)/i.test(both)) out.push({ code: "93000", modifiers: [], why: "An ECG was done and read here." });
  if (/nebuli[sz]er (treatment )?(given|in (the )?office)|neb treatment given|duoneb given/i.test(both)) out.push({ code: "94640", modifiers: [], why: "A nebulizer treatment was given here." });
  if (/(cerumen|earwax|ear wax)[^.]{0,40}(removed|removal)[^.]{0,30}(curette|instrument|loop)/i.test(both)) out.push({ code: "69210", modifiers: [], why: "Earwax was removed with instruments." });
  else if (/(cerumen|earwax|ear wax)[^.]{0,40}(irrigat|lavage)/i.test(both)) out.push({ code: "69209", modifiers: [], why: "Earwax was removed by irrigation." });
  if (/(injected|injection)[^.]{0,30}(knee|shoulder|hip) joint|(knee|shoulder|hip) (joint )?injection (given|done|performed)/i.test(both)) out.push({ code: "20610", modifiers: [], why: "A large joint was injected." });
  else if (/\b(IM|intramuscular|subcutaneous) (injection|shot)[^.]{0,30}given|given (IM|intramuscular)/i.test(both)) out.push({ code: "96372", modifiers: [], why: "A drug was injected here." });
  if (/methylprednisolone 40 ?mg|depo-?medrol 40/i.test(both) && out.some((f) => f.code === "20610" || f.code === "96372")) out.push({ code: "J1030", modifiers: [], why: "The drug itself: methylprednisolone 40 mg." });
  const screens = [/PHQ-?9/i, /GAD-?7/i, /PHQ-?2/i, /AUDIT-?C/i].filter((re) => re.test(both)).length;
  if (screens && /score|scored/i.test(both)) out.push({ code: "96127", modifiers: [], why: `${screens === 1 ? "A standardized screen was" : `${count(screens)} standardized screens were`} scored.` });
  return out;
}

/* ─────────────── the suggestion ─────────────── */

export function suggest(ctx: CodingContext): Suggestion {
  const note = ctx.note;
  const kind = (ctx.policy?.kind ?? "self") as PayerKind;
  const medicare = kind === "medicare";
  const isNew = ctx.patient.new_patient;
  const age = ctx.patient.age ?? 40;
  const tele = /telehealth|video/i.test(ctx.encounter.visit_type) || /^video visit/i.test(note?.objective ?? "");
  const notes: string[] = [];
  const dx = (note?.codes ?? []).filter((c) => c.code).map((c) => ({ code: c.code.toUpperCase(), label: c.label, why: "From the signed note." }));
  if (!dx.length) notes.push("The note has no diagnosis code. Add one before the claim goes out.");
  const lines: Omit<SuggestedLine, "charge" | "description" | "allowed">[] = [];
  const preventive = /annual physical|wellness|preventive/i.test(ctx.encounter.visit_type) || (dx.length > 0 && dx.every((d) => isPreventiveDx(d.code) || /^Z/.test(d.code)) && dx.some((d) => isPreventiveDx(d.code)));
  let mdm: Suggestion["mdm"] = null;
  let em: Suggestion["em"] = null;
  const all = note ? `${note.subjective}\n${note.objective}\n${note.assessment}\n${note.plan}` : "";
  const minutes = documentedMinutes(all);

  if (preventive) {
    if (medicare) {
      const code = isNew ? "G0438" : "G0439";
      em = { code, basis: "wellness", why: `Medicare pays an annual wellness visit, not a routine physical. ${isNew ? "First visit with the practice: the first wellness visit" : "They've been seen before: the yearly wellness visit"} (${code}).` };
      notes.push(isNew ? "G0438 is once in a lifetime. If they've had a wellness visit anywhere before, use G0439." : "A wellness visit is paid once every 12 months.");
      notes.push("Medicare doesn't pay for the physical exam part of a physical. If the patient wants it, they sign a notice first and pay for it.");
    } else {
      const code = preventiveCode(age, isNew);
      em = { code, basis: "preventive", why: `A preventive visit is coded by age and whether the patient is new: ${age}, ${isNew ? "new (no visit here in 3 years)" : "established"} (${code}).` };
    }
    lines.push({ code: em.code, modifiers: [], pointers: [1], units: 1, why: em.why });
  } else if (note) {
    const problems = problemsAddressed(dx, `${note.assessment}\n${note.plan}`);
    const data = dataReviewed(`${note.objective}\n${note.assessment}\n${note.plan}`);
    const risk = riskOfManagement(note.plan, note.assessment, ctx.medications);
    const level = middle(problems.level, data.level, risk.level);
    mdm = { problems, data: { level: data.level, why: data.why }, risk, level };
    const table = isNew ? EM_NEW : EM_EST;
    const times = isNew ? TIME_NEW : TIME_EST;
    let code: string = table[level];
    let basis: "mdm" | "time" = "mdm";
    let why = `${MDM_NAME[level][0].toUpperCase()}${MDM_NAME[level].slice(1)} decision making, ${isNew ? "new patient (no visit here in 3 years)" : "established patient"}. Problems: ${problems.why} (${PROBLEMS_NAME[problems.level]}). Data: ${data.why} (${DATA_NAME[data.level]}). Risk: ${risk.why} (${RISK_NAME[risk.level]}). Two of the three set the level.`;
    if (minutes !== null) {
      let byTime = -1;
      times.forEach((t, i) => {
        if (minutes >= t) byTime = i;
      });
      if (byTime > level) {
        code = table[byTime];
        basis = "time";
        why = `${minutes} minutes on the day, documented in the note, reaches ${code}; decision making alone was ${MDM_NAME[level]}.`;
      }
      const prolongedAt = medicare ? (isNew ? 89 : 69) : isNew ? 75 : 55;
      if (minutes >= prolongedAt) {
        const units = Math.floor((minutes - prolongedAt) / 15) + 1;
        code = table[3];
        basis = "time";
        lines.push({ code: medicare ? "G2212" : "99417", modifiers: [], pointers: [1], units, why: `${minutes} minutes: ${units} × 15 minutes past ${table[3]}.` });
      }
    }
    em = { code, basis, why };
    const pointers = dx.filter((d) => !/^Z23$/.test(d.code)).slice(0, 4).map((_, i) => i + 1);
    const lineWhy = basis === "time" ? `Coded by time: ${minutes} minutes on the day.` : `${MDM_NAME[level][0].toUpperCase()}${MDM_NAME[level].slice(1)} decision making, ${isNew ? "new" : "established"} patient.`;
    lines.unshift({ code, modifiers: [], pointers: pointers.length ? pointers : [1], units: 1, why: lineWhy });
  }

  // Tests and procedures done in the room. A video visit has none.
  if (note && !tele) {
    for (const f of servicesDone(note.objective, note.plan)) {
      const at = f.dx ? dx.findIndex((d) => f.dx!.test(d.code)) : -1;
      lines.push({ code: f.code, modifiers: f.modifiers, pointers: [at >= 0 ? at + 1 : 1], units: 1, why: f.why });
    }
  }

  // Vaccines given that day.
  const given = ctx.immunizations
    .map((im) => VACCINES.find((v) => v.match.test(im.sku ?? "") || v.match.test(im.vaccine)) ?? null)
    .filter((v): v is (typeof VACCINES)[number] => v !== null);
  if (given.length) {
    if (!dx.some((d) => d.code === "Z23")) dx.push({ code: "Z23", label: "Encounter for immunization", why: "Added for the vaccine given today." });
    const z = dx.findIndex((d) => d.code === "Z23") + 1;
    let admins = 0;
    for (const v of given) {
      lines.push({ code: v.code, modifiers: [], pointers: [z], units: 1, why: "The vaccine itself, from the dose recorded in the chart today." });
      if (medicare && v.medicareAdmin) {
        lines.push({ code: v.medicareAdmin, modifiers: [], pointers: [z], units: 1, why: "Medicare pays this vaccine's administration under its own code." });
      } else {
        admins += 1;
      }
      if (medicare && v.partD) notes.push(`Medicare Part B pays for ${DESCRIPTION[v.code]?.replace(/ vaccine.*/, "") ?? v.code} only after an injury. Otherwise it's billed to the patient's Part D drug plan.`);
    }
    if (admins) lines.push({ code: "90471", modifiers: [], pointers: [z], units: 1, why: "Giving the first vaccine." });
    if (admins > 1) lines.push({ code: "90472", modifiers: [], pointers: [z], units: admins - 1, why: "Giving each vaccine after the first." });
  }

  // Modifiers on the visit line.
  const visit = lines.find((l) => /^99(20[2-5]|21[2-5])$/.test(l.code));
  if (visit) {
    const procs = lines.filter((l) => NEEDS_25.has(l.code));
    if (procs.length) {
      visit.modifiers.push("25");
      visit.why += ` Modifier 25: the visit was separate from the ${procs.some((l) => /^(90471|90472|G00(08|09|10))$/.test(l.code)) ? "vaccine" : "procedure"} done the same day.`;
    }
    if (tele && !medicare) {
      visit.modifiers.push("95");
      visit.why += " Modifier 95: done by live video.";
    }
    // Medicare's add-on for being the patient's ongoing care for a chronic condition.
    const onlyVaccines25 = procs.every((l) => /^(90471|90472|G00(08|09|10))$/.test(l.code));
    if (medicare && !isNew && dx.some((d) => isChronic(d.code)) && onlyVaccines25) {
      lines.push({ code: "G2211", modifiers: [], pointers: [1], units: 1, why: "Medicare add-on for being the patient's ongoing care for a chronic condition. Leave it off if this was a one-time visit." });
    }
  }
  for (const l of lines) if (WAIVED.has(l.code) && !l.modifiers.includes("QW")) l.modifiers.push("QW");

  if (tele) notes.push(medicare ? "Place of service 10: the patient was at home on video." : "Place of service 10: the patient was at home on video. Some insurers want 02 instead; check their policy.");
  if (!ctx.policy) notes.push("No insurance on file. Bill the patient at the self-pay price, or add their insurance first.");
  else if (ctx.policy.eligibility === "inactive") notes.push(`Coverage with ${ctx.policy.payer} was inactive at the last check. Check it again before sending.`);

  const full: SuggestedLine[] = lines.map((l) => {
    const fee = ctx.fees[l.code];
    if (!fee) notes.push(`${l.code} isn't on the fee schedule yet. Add a charge for it in Billing setup.`);
    const rate = ctx.rates[l.code];
    return { ...l, charge: fee ? Math.round(fee.charge * l.units * 100) / 100 : 0, description: fee?.description ?? DESCRIPTION[l.code] ?? l.code, allowed: rate === undefined ? null : Math.round(rate * l.units * 100) / 100 };
  });

  return { pos: tele ? "10" : "11", diagnoses: dx, lines: full, mdm, minutes, em, notes: [...new Set(notes)], expected: estimate(full, kind, ctx.policy?.copay ?? 0) };
}

/** What the insurer and the patient will likely pay, from the contracted rates, before any deductible. */
export function estimate(lines: SuggestedLine[], kind: PayerKind, copay: number): Suggestion["expected"] {
  if (kind === "self" || lines.some((l) => l.allowed === null)) return null;
  const free = /^(99381|99382|99383|99384|99385|99386|99387|9939[1-7]|G0438|G0439|90656|90677|90746|G0008|G0009|G0010|90471|90472|90715|90750)$/;
  let patient = 0;
  let total = 0;
  let copayUsed = false;
  for (const l of lines) {
    const allowed = l.allowed ?? 0;
    total += allowed;
    if (kind === "medicare") {
      if (!free.test(l.code)) patient += allowed * 0.2;
    } else if (kind === "commercial" && /^99(20[2-5]|21[2-5])$/.test(l.code) && !copayUsed) {
      patient += Math.min(copay, allowed);
      copayUsed = true;
    }
  }
  const p = Math.round(patient * 100) / 100;
  return { insurer: Math.round((total - p) * 100) / 100, patient: p };
}
