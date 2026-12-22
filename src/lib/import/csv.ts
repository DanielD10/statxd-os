/**
 * Spreadsheet text in, rows out. Handles what real exports throw at you:
 * a byte-order mark, quoted fields with commas and line breaks inside,
 * doubled quotes, Windows line endings, and files saved with semicolons or
 * tabs instead of commas (Excel does that in some regions).
 */

export type Sheet = { headers: string[]; rows: string[][]; delimiter: string };

export function guessDelimiter(text: string): string {
  const head = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (d: string) => {
    let n = 0;
    let quoted = false;
    for (const ch of head) {
      if (ch === '"') quoted = !quoted;
      else if (!quoted && ch === d) n++;
    }
    return n;
  };
  const [best, n] = [",", ";", "\t", "|"].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ",";
}

export function parseCsv(input: string, delimiter = guessDelimiter(input)): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * The header row is the first row that looks like one: reports from
 * QuickBooks and others put a title, the business name and a date range on
 * top before the real columns start.
 */
export function sheetFrom(all: string[][], delimiter = ","): Sheet {
  if (!all.length) return { headers: [], rows: [], delimiter };
  const width = Math.max(...all.slice(0, 30).map((r) => r.filter((c) => c.trim()).length));
  const at = Math.max(
    0,
    all.findIndex((r) => r.filter((c) => c.trim()).length >= Math.max(2, Math.ceil(width * 0.6)) && r.every((c) => c.length < 80)),
  );
  const headers = all[at].map((h, i) => h.trim() || `Column ${i + 1}`);
  const rows = all
    .slice(at + 1)
    .map((r) => headers.map((_, i) => (r[i] ?? "").trim()))
    // Report footers: "TOTAL", page counts, generated-on lines.
    .filter((r) => !/^(total|grand total|totals)\b/i.test(r[0] ?? "") && r.some((c) => c));
  return { headers, rows, delimiter };
}

export function readSheet(input: string): Sheet {
  const delimiter = guessDelimiter(input);
  return sheetFrom(parseCsv(input, delimiter), delimiter);
}

/** A spreadsheet back out: for templates and the "what didn't go in" download. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    let s = v == null ? "" : String(v);
    // A cell starting with = + - @ runs as a formula when opened in Excel; numbers are fine.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
