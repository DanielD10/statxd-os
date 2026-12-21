/**
 * Direct deposit as a NACHA (ACH) file: the format every US bank takes for
 * payroll. The business uploads it to its bank's ACH screen; the bank moves
 * each net check into the employee's account on the pay date.
 *
 * Records are 94 characters; a file is blocked in tens, padded with 9s.
 */

export type AchEntry = { id: string; name: string; routing: string; account: string; type: "checking" | "savings"; cents: number };

export type AchFile = {
  /** The business's bank (the ODFI): its routing number and name. */
  bankRouting: string;
  bankName: string;
  /** The company ID the bank assigned (often "1" + the EIN). */
  companyId: string;
  companyName: string;
  /** YYYY-MM-DD: the day the money lands. */
  effective: string;
  entries: AchEntry[];
  /** Some banks want the file to carry its own offsetting debit from the business's account. */
  offset?: { routing: string; account: string; type: "checking" | "savings" };
  description?: string;
  created?: Date;
  modifier?: string;
};

/** ABA routing number check digit: 3-7-1 weights. */
export function routingOk(r: string): boolean {
  if (!/^\d{9}$/.test(r)) return false;
  const d = r.split("").map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0 && r !== "000000000";
}

/** NACHA text fields: uppercase, plain letters and digits. */
export function achText(s: string, n: number): string {
  const plain = s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 &.,/'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, n).padEnd(n, " ");
}

const num = (v: number | string, n: number) => {
  const s = String(v);
  if (s.length > n) throw new Error(`${s} doesn't fit in ${n} digits.`);
  return s.padStart(n, "0");
};

const yymmdd = (ymd: string) => ymd.slice(2, 4) + ymd.slice(5, 7) + ymd.slice(8, 10);

function record(parts: string[]): string {
  const r = parts.join("");
  if (r.length !== 94) throw new Error(`ACH record is ${r.length} characters, not 94: ${r}`);
  return r;
}

export function buildNacha(f: AchFile): string {
  if (!routingOk(f.bankRouting)) throw new Error("The business's bank routing number isn't valid.");
  if (!f.entries.length) throw new Error("Nobody on this run is paid by direct deposit.");
  const made = f.created ?? new Date();
  const createdDate = made.toISOString().slice(0, 10);
  const odfi = f.bankRouting.slice(0, 8);
  const companyId = f.companyId.replace(/\W/g, "").slice(0, 10).padEnd(10, " ");

  const lines: string[] = [];
  lines.push(
    record([
      "1",
      "01",
      ` ${f.bankRouting}`,
      companyId.trim().padStart(10, " "),
      yymmdd(createdDate),
      made.toISOString().slice(11, 13) + made.toISOString().slice(14, 16),
      (f.modifier ?? "A").slice(0, 1),
      "094",
      "10",
      "1",
      achText(f.bankName, 23),
      achText(f.companyName, 23),
      " ".repeat(8),
    ]),
  );
  const credits = f.entries.reduce((s, e) => s + e.cents, 0);
  const service = f.offset ? "200" : "220";
  lines.push(
    record([
      "5",
      service,
      achText(f.companyName, 16),
      " ".repeat(20),
      companyId,
      "PPD",
      achText(f.description ?? "PAYROLL", 10),
      achText(new Date(`${f.effective}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "2-digit" }), 6),
      yymmdd(f.effective),
      "   ",
      "1",
      odfi,
      num(1, 7),
    ]),
  );

  let seq = 0;
  let hash = 0;
  const entry = (code: string, routing: string, account: string, cents: number, id: string, name: string) => {
    if (!routingOk(routing)) throw new Error(`${name}: the routing number isn't valid.`);
    if (!/^[0-9A-Za-z-]{1,17}$/.test(account)) throw new Error(`${name}: the account number isn't valid.`);
    seq += 1;
    hash += Number(routing.slice(0, 8));
    lines.push(
      record([
        "6",
        code,
        routing.slice(0, 8),
        routing.slice(8),
        account.padEnd(17, " "),
        num(cents, 10),
        achText(id, 15),
        achText(name, 22),
        "  ",
        "0",
        odfi,
        num(seq, 7),
      ]),
    );
  };
  for (const e of f.entries) {
    if (!Number.isInteger(e.cents) || e.cents <= 0) throw new Error(`${e.name}: nothing to deposit.`);
    entry(e.type === "savings" ? "32" : "22", e.routing, e.account, e.cents, e.id, e.name);
  }
  const debits = f.offset ? credits : 0;
  if (f.offset) entry(f.offset.type === "savings" ? "37" : "27", f.offset.routing, f.offset.account, credits, "PAYROLL", f.companyName);

  const entryHash = num(hash % 10_000_000_000, 10);
  lines.push(
    record(["8", service, num(seq, 6), entryHash, num(debits, 12), num(credits, 12), companyId, " ".repeat(19), " ".repeat(6), odfi, num(1, 7)]),
  );
  const blocks = Math.ceil((lines.length + 1) / 10);
  lines.push(record(["9", num(1, 6), num(blocks, 6), num(seq, 8), entryHash, num(debits, 12), num(credits, 12), " ".repeat(39)]));
  while (lines.length % 10) lines.push("9".repeat(94));
  return lines.join("\r\n") + "\r\n";
}
