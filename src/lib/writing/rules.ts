/**
 * Grammar and safety checks that run where the text is (the browser), with
 * nothing sent anywhere. Each finding points at a span of the text and,
 * where there's one obvious fix, offers it.
 */

export type Issue = { start: number; end: number; kind: "spelling" | "grammar" | "safety" | "style"; message: string; fixes: string[] };

const issue = (m: RegExpExecArray, kind: Issue["kind"], message: string, fixes: string[] = [], offset = 0, length?: number): Issue => ({
  start: m.index + offset,
  end: m.index + offset + (length ?? m[0].length - offset),
  kind,
  message,
  fixes,
});

function each(re: RegExp, text: string, fn: (m: RegExpExecArray) => Issue | null, out: Issue[]) {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const i = fn(m);
    if (i) out.push(i);
    if (m[0].length === 0) re.lastIndex++;
  }
}

/** Abbreviations that end in a period without ending the sentence. */
const ABBR_DOT = new Set(["dr", "mr", "mrs", "ms", "pt", "pts", "vs", "approx", "etc", "e.g", "i.e", "no", "st", "ave", "sr", "jr", "inc", "co", "hx", "dx", "tx", "rx", "sx", "fx", "min", "hr", "hrs", "wk", "wks", "mo", "yr", "yrs"]);

// "an" goes before a vowel sound, "a" before a consonant sound.
const AN_EXCEPT = /^(one|once|uni(?!n)|use|usu|ura|ure|euro|eu|ewe|u[bkst]i?[a-z]*al)/i;
const A_EXCEPT = /^(hour|honest|honor|honour|heir|herb)/i;
const VOWEL_LETTER_SOUND = /^[AEFHILMNORSX]/; // initialisms read letter by letter: an MRI, an HIV test, an X-ray

function articleFix(article: string, word: string): string | null {
  const lower = article.toLowerCase();
  const initialism = /^[A-Z]{2,6}s?\b/.test(word) || /^[A-Z]-/.test(word);
  let wantsAn: boolean;
  if (initialism) wantsAn = VOWEL_LETTER_SOUND.test(word);
  else if (/^\d/.test(word)) wantsAn = /^(8|11|18|80)/.test(word);
  else if (/^[aeiou]/i.test(word)) wantsAn = !AN_EXCEPT.test(word);
  else wantsAn = A_EXCEPT.test(word);
  if (lower === "a" && wantsAn) return article === "A" ? "An" : "an";
  if (lower === "an" && !wantsAn) return article === "An" ? "A" : "a";
  return null;
}

const CONFUSED: [RegExp, string, string][] = [
  [/\balot\b/gi, "“A lot” is two words.", "a lot"],
  [/\b(could|should|would|must) of\b/gi, "Write “have” here.", "$1 have"],
  [/\b(more|less|better|worse|greater|fewer|rather|higher|lower|other) then\b/gi, "Comparisons take “than”.", "$1 than"],
  [/\byour welcome\b/gi, "This one is “you're welcome”.", "you're welcome"],
  [/\bthier\b/gi, "Spelled “their”.", "their"],
  [/\brecieve/gi, "“I before E, except after C.”", "receive"],
  [/\bseperate/gi, "Spelled “separate”.", "separate"],
];

/** Grammar and punctuation. */
export function grammar(text: string): Issue[] {
  const out: Issue[] = [];
  // The same word twice in a row.
  each(/\b(\w+)(\s+)\1\b/gi, text, (m) => (/^\d+$/.test(m[1]) || ["had", "that"].includes(m[1].toLowerCase()) ? null : issue(m, "grammar", `“${m[1]}” twice in a row.`, [m[1]])), out);
  // a / an.
  each(/\b(a|an|A|An)\s+([A-Za-z0-9][\w-]*)/g, text, (m) => {
    const fix = articleFix(m[1], m[2]);
    return fix ? { start: m.index, end: m.index + m[1].length, kind: "grammar", message: `Use “${fix.toLowerCase()}” before “${m[2]}”.`, fixes: [fix] } : null;
  }, out);
  // A lone lowercase i.
  each(/(^|[\s(])i(?=[\s,.;:!?)'’]|$)(?!\.e)/g, text, (m) => ({ start: m.index + m[1].length, end: m.index + m[1].length + 1, kind: "grammar", message: "Capitalize “I”.", fixes: ["I"] }), out);
  // A sentence starting lowercase, after a full stop that isn't an abbreviation.
  each(/([A-Za-z.]+)([.!?])(\s+)([a-z])/g, text, (m) => {
    if (m[2] === "." && ABBR_DOT.has(m[1].toLowerCase().replace(/\.$/, ""))) return null;
    if (/\.[a-z]$/i.test(m[1])) return null;
    const at = m.index + m[1].length + m[2].length + m[3].length;
    return { start: at, end: at + 1, kind: "grammar", message: "Start the sentence with a capital letter.", fixes: [m[4].toUpperCase()] };
  }, out);
  // The first word of the whole text.
  each(/^(\s*)([a-z])(?![A-Z])/g, text, (m) => (m[0].length === m[1].length ? null : { start: m.index + m[1].length, end: m.index + m[1].length + 1, kind: "grammar", message: "Start with a capital letter.", fixes: [m[2].toUpperCase()] }), out);
  // Spacing.
  each(/(\S)( {2,})(?=\S)/g, text, (m) => ({ start: m.index + 1, end: m.index + 1 + m[2].length, kind: "style", message: "Extra space.", fixes: [" "] }), out);
  each(/(\w)(\s+)([,;:!?])(?!\))/g, text, (m) => ({ start: m.index + 1, end: m.index + 1 + m[2].length, kind: "style", message: `No space before “${m[3]}”.`, fixes: [""] }), out);
  each(/([,;])([A-Za-z])/g, text, (m) => ({ start: m.index, end: m.index + 1, kind: "style", message: `Add a space after “${m[1]}”.`, fixes: [`${m[1]} `] }), out);
  for (const [re, message, fix] of CONFUSED) each(re, text, (m) => ({ ...issue(m, "grammar", message), fixes: [m[0].replace(new RegExp(re.source, "i"), fix)] }), out);
  return out;
}

/**
 * QD, Q.D., QD. at the end of a sentence: a period after an undotted
 * abbreviation ends the sentence and stays; a dotted one keeps its period
 * only where the sentence ends.
 */
function dotted(m: RegExpExecArray, text: string, message: string, word: string): Issue {
  const inner = m[1] === ".";
  const last = m[2] === ".";
  if (last && !inner) return issue(m, "safety", message, [word], 0, m[0].length - 1);
  const rest = text.slice(m.index + m[0].length);
  const ends = last && (rest.trim() === "" || /^\s+[A-Z]/.test(rest));
  return issue(m, "safety", message, [ends ? `${word}.` : word]);
}

/**
 * The Joint Commission's "Do Not Use" list, for anything clinical: each one
 * has caused medication errors, so each gets the safe way to write it.
 */
export function clinicalSafety(text: string): Issue[] {
  const out: Issue[] = [];
  const dose = "(?:mg|mcg|g|mL|ml|L|units?|tabs?|tablets?|caps?|capsules?|puffs?|drops?|gtts?|meq|mEq|mmol)";
  each(/\b(\d+(?:\.\d+)?)\s?([Uu])\b(?!\.)/g, text, (m) => issue(m, "safety", "“U” can be misread as 0 or 4. Write “units”.", [`${m[1]} units`]), out);
  each(/\b(\d+(?:\.\d+)?)\s?IU\b/g, text, (m) => issue(m, "safety", "“IU” can be misread as IV or 10. Write “International Units”.", [`${m[1]} International Units`]), out);
  each(/\b[Qq](\.?)[Dd](\.?)(?=[\s,;)]|$)/g, text, (m) => dotted(m, text, "“QD” is on the do-not-use list. Write “daily”.", "daily"), out);
  each(/\b[Qq](\.?)[Oo]\.?[Dd](\.?)(?=[\s,;)]|$)/g, text, (m) => dotted(m, text, "“QOD” is on the do-not-use list. Write “every other day”.", "every other day"), out);
  each(new RegExp(`\\b(\\d+)\\.0\\s?(${dose})\\b`, "g"), text, (m) => issue(m, "safety", "A trailing zero can be misread as ten times the dose.", [`${m[1]} ${m[2]}`]), out);
  each(new RegExp(`(^|[^\\d.])\\.(\\d+)\\s?(${dose})\\b`, "g"), text, (m) => issue(m, "safety", "Put a zero before the decimal point.", [`${m[1]}0.${m[2]} ${m[3]}`]), out);
  each(/\bMSO4\b|\bMS\b(?=\s+\d|\s+(?:IV|PO|IM)\b)/g, text, (m) => issue(m, "safety", "“MS” and “MSO4” can mean morphine or magnesium. Write it out.", ["morphine sulfate"]), out);
  each(/\bMgSO4\b/g, text, (m) => issue(m, "safety", "“MgSO4” can be confused with morphine. Write it out.", ["magnesium sulfate"]), out);
  return out;
}

/** Split text into words with their positions, for the speller. */
export function words(text: string): { word: string; start: number; end: number }[] {
  const out: { word: string; start: number; end: number }[] = [];
  const re = /[A-Za-zÀ-ÿ]+(?:['’][A-Za-z]+)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ word: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/** Words the speller should leave alone: initialisms (NAD, HEENT), anything touching a digit, web addresses and emails. */
export function skipWord(text: string, w: { word: string; start: number; end: number }): boolean {
  if (/^[A-Z]{2,7}s?$/.test(w.word)) return true;
  const before = text[w.start - 1] ?? "";
  const after = text[w.end] ?? "";
  if (/[\d@_\\]/.test(before) || /[\d@_\\]/.test(after)) return true;
  // The whole run of non-space characters the word sits in.
  let a = w.start;
  let b = w.end;
  while (a > 0 && !/\s/.test(text[a - 1])) a--;
  while (b < text.length && !/\s/.test(text[b])) b++;
  const chunk = text.slice(a, b);
  return chunk.includes("@") || chunk.includes("://") || /^www\./i.test(chunk) || /\.(com|org|net|gov|edu|io)\b/i.test(chunk);
}

/**
 * Note shortcuts: ".pe " expands to its text. Returns the new value and where
 * the cursor goes: after the text, or selecting its first blank (___) to type over.
 */
export function expand(value: string, cursor: number, snippets: { trigger: string; body: string }[]): { value: string; cursor: number; selectEnd?: number } | null {
  const before = value.slice(0, cursor);
  const m = /(^|\s)\.([a-z0-9]{1,20})([ \n])$/.exec(before);
  if (!m) return null;
  const s = snippets.find((x) => x.trigger === m[2]);
  if (!s) return null;
  const start = before.length - m[2].length - 2;
  const next = value.slice(0, start) + s.body + m[3] + value.slice(cursor);
  const blank = s.body.indexOf("___");
  if (blank >= 0) return { value: next, cursor: start + blank, selectEnd: start + blank + 3 };
  return { value: next, cursor: start + s.body.length + 1 };
}
