import { parseOfx } from "@/lib/books";
import { readSheet } from "@/lib/import/csv";
import { norm } from "@/lib/import/map";
import { date, dateOrder, money } from "@/lib/import/values";

export type BankRow = { date: string; description: string; amount: number; ref: string };
export type BankFile = { rows: BankRow[]; skipped: number; format: string };

const find = (headers: string[], names: string[]) => {
  const h = headers.map(norm);
  for (const n of names) {
    const i = h.indexOf(norm(n));
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = h.findIndex((x) => x.includes(norm(n)));
    if (i >= 0) return i;
  }
  return -1;
};

/**
 * A bank or card download, CSV or OFX/QFX, into dated lines with money in as
 * positive. Columns are found by their names: Chase, Wells Fargo, Bank of
 * America, Frost, USAA, Amex and most others name them one of these ways.
 */
export function parseBankFile(text: string, name: string): BankFile {
  if (/\.(ofx|qfx|qbo)$/i.test(name) || /<OFX>|OFXHEADER/i.test(text.slice(0, 2000))) {
    const rows = parseOfx(text);
    return { rows, skipped: 0, format: "OFX" };
  }
  const sheet = readSheet(text);
  let { headers, rows: raw } = sheet;
  // Some banks (Wells Fargo) send no header row: date, amount, *, *, description.
  if (headers.length && date(headers[0]) && money(headers[1] ?? "") != null) {
    raw = [headers, ...raw];
    headers = headers.map((_, i) => (i === 0 ? "Date" : i === 1 ? "Amount" : i === headers.length - 1 ? "Description" : `Column ${i + 1}`));
  }
  const iDate = find(headers, ["posting date", "post date", "posted date", "transaction date", "trans date", "date"]);
  const iDesc = find(headers, ["description", "payee", "name", "details", "merchant", "memo", "transaction description"]);
  const iAmt = find(headers, ["amount", "transaction amount", "amount (usd)", "net amount"]);
  const iDebit = find(headers, ["debit", "withdrawal", "withdrawals", "debits", "money out", "charges", "payments and debits"]);
  const iCredit = find(headers, ["credit", "deposit", "deposits", "credits", "money in", "payments and credits"]);
  const iRef = find(headers, ["reference", "ref", "transaction id", "check or slip #", "check number", "check #", "fitid", "id"]);
  const iMemo = headers.map(norm).indexOf("memo");
  if (iDate < 0 || iDesc < 0 || (iAmt < 0 && iDebit < 0 && iCredit < 0)) {
    throw new Error("That file needs a date, a description and an amount (or debit and credit) column. Download it as CSV or OFX from your bank's website.");
  }
  const order = dateOrder(raw.slice(0, 200).map((r) => r[iDate] ?? ""));
  let skipped = 0;
  const rows: BankRow[] = [];
  for (const r of raw) {
    const d = date(r[iDate] ?? "", order);
    let amt: number | null = null;
    if (iAmt >= 0 && (r[iAmt] ?? "").trim()) amt = money(r[iAmt]);
    else {
      const out = iDebit >= 0 ? money(r[iDebit] ?? "") : null;
      const inn = iCredit >= 0 ? money(r[iCredit] ?? "") : null;
      if (out != null || inn != null) amt = (inn ?? 0) - Math.abs(out ?? 0);
    }
    const desc = [r[iDesc], iMemo >= 0 && iMemo !== iDesc ? r[iMemo] : ""].filter((x) => x && x.trim()).join(" ").trim();
    if (!d || amt == null || amt === 0 || !desc) {
      skipped++;
      continue;
    }
    rows.push({ date: d, description: desc.slice(0, 300), amount: amt, ref: iRef >= 0 ? (r[iRef] ?? "").trim().slice(0, 120) : "" });
  }
  return { rows, skipped, format: "CSV" };
}
