import { clinicalSafety, grammar, skipWord, words, type Issue } from "./rules";

type Spell = { correct(w: string): boolean; suggest(w: string): string[]; add(w: string): unknown };

let loading: Promise<Spell> | null = null;

/** The English dictionary, loaded once in the browser from this site. Nothing being checked leaves the page. */
function speller(): Promise<Spell> {
  loading ??= (async () => {
    const [{ default: nspell }, aff, dic] = await Promise.all([
      import("nspell"),
      fetch("/dict/en_US.aff").then((r) => r.text()),
      fetch("/dict/en_US.dic").then((r) => r.text()),
    ]);
    return nspell(aff, dic) as Spell;
  })();
  return loading;
}

/** Edits between two words, a swap of neighbors counting as one (Damerau–Levenshtein). */
export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

const letters = (w: string) => [...w.toLowerCase()].sort().join("");

/**
 * The dictionary's suggestions, best first: fewest edits, then the same
 * letters in another order (the usual typo: pateint is patient, not patent),
 * then this business's own words.
 */
export function rank(word: string, suggestions: string[], own: Set<string>): string[] {
  const lower = word.toLowerCase();
  const same = letters(word);
  return suggestions
    .map((s, i) => ({ s, i, d: distance(lower, s.toLowerCase()), anagram: letters(s) === same ? 0 : 1, own: own.has(s) || own.has(s.toLowerCase()) ? 0 : 1 }))
    .sort((x, y) => x.d - y.d || x.anagram - y.anagram || x.own - y.own || x.i - y.i)
    .map((x) => x.s);
}

export type CheckOptions = { vocabulary: string[]; clinical: boolean };

const known = new WeakMap<Spell, Set<string>>();

/** Spelling, grammar and (for clinical notes) the do-not-use abbreviations, in text order. */
export async function checkText(text: string, opts: CheckOptions): Promise<Issue[]> {
  const sp = await speller();
  let seen = known.get(sp);
  if (!seen) {
    seen = new Set();
    known.set(sp, seen);
  }
  for (const w of opts.vocabulary) {
    const k = w.trim();
    if (k && !seen.has(k)) {
      sp.add(k);
      // Names and words are accepted capitalized too.
      sp.add(k[0].toUpperCase() + k.slice(1));
      seen.add(k);
    }
  }
  const out: Issue[] = [];
  for (const w of words(text)) {
    if (w.word.length < 2 || skipWord(text, w)) continue;
    const plain = w.word.replace(/’/g, "'");
    if (sp.correct(plain) || sp.correct(plain.toLowerCase())) continue;
    out.push({ start: w.start, end: w.end, kind: "spelling", message: `“${w.word}” may be misspelled.`, fixes: rank(plain, sp.suggest(plain), seen).slice(0, 4) });
  }
  out.push(...grammar(text));
  if (opts.clinical) out.push(...clinicalSafety(text));
  // One finding per span: the most serious wins.
  const order = { safety: 0, spelling: 1, grammar: 2, style: 3 } as const;
  const sorted = out.sort((a, b) => a.start - b.start || order[a.kind] - order[b.kind]);
  return sorted.filter((x, i) => !sorted.slice(0, i).some((y) => y.start < x.end && x.start < y.end));
}
