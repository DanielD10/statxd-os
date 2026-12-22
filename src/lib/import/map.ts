import { ENTITY, SOURCES, type Entity, type Field, type Kind } from "@/lib/import/fields";
import { date, dateOrder, email, minutes, money, number, phone10, time } from "@/lib/import/values";

/** Column names compared the way people write them: case, spacing and punctuation don't matter. */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9#/]+/g, " ")
    .trim();

/** Which system a file came from, when its columns give it away. */
export function detectSource(headers: string[]): string | null {
  const have = new Set(headers.map(norm));
  let best: { name: string; hits: number } | null = null;
  for (const s of SOURCES) {
    const hits = s.marks.filter((m) => have.has(norm(m))).length;
    if (hits >= 2 && (!best || hits > best.hits)) best = { name: s.name, hits };
  }
  return best?.name ?? null;
}

/** How much of a column reads as this kind of value, 0 to 1. Keeps "Due" (a date) off the amount. */
function fits(kind: Kind, values: string[]): number {
  const filled = values.filter((v) => v.trim()).slice(0, 60);
  if (!filled.length) return 1;
  const order = dateOrder(filled);
  const ok: Partial<Record<Kind, (v: string) => boolean>> = {
    phone: (v) => phone10(v) != null,
    email: (v) => email(v) != null,
    date: (v) => date(v, order) != null,
    datetime: (v) => date(v, order) != null,
    time: (v) => time(v) != null || /\d{1,2}:\d{2}/.test(v),
    money: (v) => money(v) != null,
    number: (v) => number(v) != null,
    minutes: (v) => minutes(v) != null,
  };
  const test = ok[kind];
  if (!test) return 1;
  return filled.filter(test).length / filled.length;
}

export type Mapping = (string | null)[];

/**
 * A field for each column, from the column's name (an exact match beats a
 * partial one, and earlier names in a field's list beat later ones) and a
 * look at what's in it.
 */
export function autoMap(entity: Entity, headers: string[], rows: string[][]): Mapping {
  const { fields } = ENTITY[entity];
  const column = (i: number) => rows.slice(0, 60).map((r) => r[i] ?? "");
  const cands: { col: number; field: Field; score: number }[] = [];
  headers.forEach((h, col) => {
    const n = norm(h);
    for (const field of fields) {
      field.aliases.forEach((alias, ai) => {
        const a = norm(alias);
        let score = 0;
        if (n === a) score = 1000 - ai;
        else if (a.length >= 4 && (` ${n} `.includes(` ${a} `) || n.replace(/ /g, "") === a.replace(/ /g, ""))) score = 500 - ai - (n.length - a.length);
        if (score > 0) cands.push({ col, field, score });
      });
    }
  });
  cands.sort((x, y) => y.score - x.score);
  const map: Mapping = headers.map(() => null);
  const taken = new Set<string>();
  const checked = new Map<string, number>();
  for (const c of cands) {
    if (map[c.col] != null) continue;
    if (taken.has(c.field.key) && !c.field.many) continue;
    const key = `${c.col}:${c.field.key}`;
    if (!checked.has(key)) checked.set(key, fits(c.field.kind, column(c.col)));
    // A column named exactly right gets the benefit of the doubt over messy values; a partial name has to prove it.
    if (checked.get(key)! < (c.score >= 900 ? 0.34 : 0.6)) continue;
    map[c.col] = c.field.key;
    taken.add(c.field.key);
  }
  // A full name and first/last both mapped: first and last win, the full name is left out.
  if (taken.has("first_name") && taken.has("name")) map.forEach((k, i) => k === "name" && (map[i] = null));
  return map;
}

/** Which required groups are still missing, as plain words. */
export function missing(entity: Entity, map: Mapping): string[] {
  const info = ENTITY[entity];
  const have = new Set(map.filter(Boolean));
  return info.required
    .filter((group) => !group.some((k) => have.has(k)))
    .map((group) => group.map((k) => info.fields.find((f) => f.key === k)?.label.toLowerCase() ?? k).join(" or "));
}
