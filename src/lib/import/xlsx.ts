import { strFromU8, unzipSync } from "fflate";

/**
 * The first sheet of an Excel file as rows of text, read in the browser.
 * An .xlsx is a zip of XML; this reads just enough of it: shared strings,
 * inline strings, numbers, and dates (stored as day counts with a date format).
 */

const unescape = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;

/** All the text runs inside a string item, rich text included; phonetic hints left out. */
const textOf = (xml: string) =>
  unescape(
    [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => m[1] ?? "").join(""),
  );

const col = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const pad = (n: number) => String(n).padStart(2, "0");

function serial(v: number, base1904: boolean): string {
  const ms = Math.round((v + (base1904 ? 1462 : 0)) * 86400000) + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const clock = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (v < 1) return clock;
  return Number.isInteger(v) ? day : `${day} ${clock}`;
}

export function readXlsx(data: Uint8Array): string[][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, { filter: (f) => f.name.startsWith("xl/") && /\.(xml|rels)$/.test(f.name) });
  } catch {
    throw new Error("That file couldn't be opened as an Excel workbook. Save it as a CSV and try again.");
  }
  const read = (name: string) => (files[name] ? strFromU8(files[name]) : "");
  const book = read("xl/workbook.xml");
  if (!book) throw new Error("That file isn't an Excel workbook (.xlsx). Older .xls files need saving as .xlsx or CSV first.");
  const base1904 = /date1904="(1|true)"/.test(book);

  // The first sheet's file, through the workbook's relationships.
  const firstSheet = book.match(/<sheet\b[^>]*>/)?.[0] ?? "";
  const rid = attr(firstSheet, "r:id");
  const rels = read("xl/_rels/workbook.xml.rels");
  const target = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => attr(r, "Id") === rid);
  let path = target ? attr(target, "Target") ?? "" : "worksheets/sheet1.xml";
  path = path.startsWith("/") ? path.slice(1) : `xl/${path.replace(/^\.\//, "")}`;
  const sheet = read(path) || read("xl/worksheets/sheet1.xml");
  if (!sheet) throw new Error("That workbook has no sheet to read.");

  const shared = [...read("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  // Which cell styles are dates.
  const styles = read("xl/styles.xml");
  const custom = new Map<number, string>([...styles.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [Number(attr(m[0], "numFmtId")), unescape(attr(m[0], "formatCode") ?? "")]));
  const xfs = (styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "").match(/<xf\b[^>]*>/g) ?? [];
  const dated = xfs.map((xf) => {
    const id = Number(attr(xf, "numFmtId") ?? 0);
    if (DATE_IDS.has(id)) return true;
    const code = custom.get(id);
    return !!code && /[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""));
  });

  const rows: string[][] = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const r = Number(attr(rm[0], "r") ?? rows.length + 1) - 1;
    const out: string[] = [];
    let next = 0;
    for (const cm of (rm[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = `<c${cm[1]}>`;
      const ref = attr(tag, "r");
      const at = ref ? col(ref) : next;
      next = at + 1;
      const t = attr(tag, "t");
      const inner = cm[2] ?? "";
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let s = "";
      if (t === "s") s = shared[Number(v)] ?? "";
      else if (t === "inlineStr") s = textOf(inner.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "");
      else if (t === "str") s = unescape(v ?? "");
      else if (t === "b") s = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
      else if (t === "e") s = "";
      else if (v != null) {
        const n = Number(v);
        const style = Number(attr(tag, "s") ?? 0);
        s = dated[style] && Number.isFinite(n) ? serial(n, base1904) : v;
      }
      while (out.length < at) out.push("");
      out[at] = s;
    }
    while (rows.length < r) rows.push([]);
    rows[r] = out;
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}
