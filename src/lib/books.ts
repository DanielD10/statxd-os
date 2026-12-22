/** The books: shapes the database functions return, and the arithmetic the pages share. */

export type Detail =
  | "bank"
  | "cash"
  | "clearing"
  | "receivable"
  | "inventory"
  | "fixed_asset"
  | "other_asset"
  | "credit_card"
  | "payable"
  | "sales_tax"
  | "payroll"
  | "loan"
  | "other_liability"
  | "equity"
  | "draws"
  | "income"
  | "other_income"
  | "cogs"
  | "expense"
  | "other_expense";

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

/** Kinds of account, in the words an owner would use, grouped the way the chart is. */
export const DETAILS: { detail: Detail; label: string; type: AccountType }[] = [
  { detail: "bank", label: "Bank account", type: "asset" },
  { detail: "cash", label: "Cash", type: "asset" },
  { detail: "clearing", label: "Money on its way to the bank", type: "asset" },
  { detail: "receivable", label: "Owed to the business", type: "asset" },
  { detail: "inventory", label: "Inventory", type: "asset" },
  { detail: "fixed_asset", label: "Equipment, vehicles, property", type: "asset" },
  { detail: "other_asset", label: "Other asset", type: "asset" },
  { detail: "credit_card", label: "Credit card", type: "liability" },
  { detail: "payable", label: "Owed to vendors", type: "liability" },
  { detail: "sales_tax", label: "Sales tax owed", type: "liability" },
  { detail: "payroll", label: "Payroll owed", type: "liability" },
  { detail: "loan", label: "Loan", type: "liability" },
  { detail: "other_liability", label: "Other liability", type: "liability" },
  { detail: "equity", label: "Owner's equity", type: "equity" },
  { detail: "draws", label: "Owner's draws", type: "equity" },
  { detail: "income", label: "Income", type: "income" },
  { detail: "other_income", label: "Other income", type: "income" },
  { detail: "cogs", label: "Cost of goods", type: "expense" },
  { detail: "expense", label: "Expense", type: "expense" },
  { detail: "other_expense", label: "Other expense", type: "expense" },
];

export const TYPE_LABEL: Record<AccountType, string> = { asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses" };

export const SOURCE_LABEL: Record<string, string> = {
  invoice: "Invoice",
  payment: "Payment",
  claim: "Insurance",
  orders: "Orders",
  stock: "Stock",
  payroll: "Payroll",
  expense: "Expense",
  bill: "Bill",
  bill_payment: "Bill paid",
  bank: "Bank",
  manual: "Journal",
  opening: "Opening",
};

export type Account = {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  detail: Detail;
  system_key: string | null;
  description: string;
  last4: string | null;
  active: boolean;
};

/** Debit-normal accounts read debits as positive; the rest read credits as positive. */
export const debitNormal = (type: AccountType) => type === "asset" || type === "expense";

export type PnlRow = { id: string; code: string; name: string; detail: Detail; amount: number; prior: number };
export type Pnl = { from: string; to: string; prior_from: string; prior_to: string; rows: PnlRow[] };

export type PnlSection = { key: string; title: string; rows: PnlRow[]; total: number; prior: number };

/** Profit and loss, in the order it's read: income, cost of goods, gross profit, expenses, other. */
export function pnlSections(p: Pnl) {
  const pick = (details: Detail[]) => p.rows.filter((r) => details.includes(r.detail));
  const sum = (rows: PnlRow[], k: "amount" | "prior") => Math.round(rows.reduce((t, r) => t + Number(r[k]), 0) * 100) / 100;
  const make = (key: string, title: string, details: Detail[]): PnlSection => {
    const rows = pick(details);
    return { key, title, rows, total: sum(rows, "amount"), prior: sum(rows, "prior") };
  };
  const income = make("income", "Income", ["income"]);
  const cogs = make("cogs", "Cost of goods", ["cogs"]);
  const expenses = make("expenses", "Expenses", ["expense"]);
  const otherIncome = make("other_income", "Other income", ["other_income"]);
  const otherExpense = make("other_expense", "Other expenses", ["other_expense"]);
  const gross = { total: income.total - cogs.total, prior: income.prior - cogs.prior };
  const operating = { total: gross.total - expenses.total, prior: gross.prior - expenses.prior };
  const net = {
    total: Math.round((operating.total + otherIncome.total - otherExpense.total) * 100) / 100,
    prior: Math.round((operating.prior + otherIncome.prior - otherExpense.prior) * 100) / 100,
  };
  return { income, cogs, gross, expenses, operating, otherIncome, otherExpense, net };
}

/** Change from one period to the next, as a whole percent, or null when there's nothing to compare. */
export function change(now: number, before: number): number | null {
  if (!before) return null;
  return Math.round(((now - before) / Math.abs(before)) * 100);
}

export type BalanceRow = { id: string; code: string; name: string; type: AccountType; detail: Detail; amount: number };
export type Balance = { at: string; rows: BalanceRow[]; net_income: number; retained: number };

export function balanceSections(b: Balance) {
  const of = (t: AccountType) => b.rows.filter((r) => r.type === t);
  const sum = (rows: { amount: number }[]) => Math.round(rows.reduce((t, r) => t + Number(r.amount), 0) * 100) / 100;
  const assets = of("asset");
  const liabilities = of("liability");
  const equity = of("equity");
  const totalAssets = sum(assets);
  const totalLiabilities = sum(liabilities);
  const totalEquity = Math.round((sum(equity) + Number(b.retained) + Number(b.net_income)) * 100) / 100;
  return { assets, liabilities, equity, totalAssets, totalLiabilities, totalEquity, balanced: Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.005 };
}

export type LedgerLine = {
  id: string;
  date: string;
  number: number;
  entry: string;
  source: string;
  source_id: string | null;
  memo: string;
  line_memo: string;
  debit: number;
  credit: number;
  cleared_on: string | null;
  reconciliation_id: string | null;
  contact: string | null;
  supplier: string | null;
};

export type Ledger = {
  account: Pick<Account, "id" | "code" | "name" | "type" | "detail" | "description" | "active" | "last4"> & { system: boolean };
  from: string;
  to: string;
  opening: number;
  lines: LedgerLine[];
};

/** Each line with the account's balance after it, in the account's own sign. */
export function running(l: Ledger) {
  const sign = debitNormal(l.account.type) ? 1 : -1;
  let bal = Number(l.opening) * sign;
  const lines = l.lines.map((x) => {
    bal = Math.round((bal + (Number(x.debit) - Number(x.credit)) * sign) * 100) / 100;
    return { ...x, balance: bal };
  });
  return { opening: Number(l.opening) * sign, lines, closing: bal };
}

/** Where a journal entry came from, as a link into the rest of the app. */
export function sourceHref(base: string, source: string, id: string | null): string | null {
  if (!id) return null;
  switch (source) {
    case "invoice":
      return `${base}/billing/${id}`;
    case "claim":
      return `${base}/claims/${id}`;
    case "payroll":
      return `${base}/payroll/${id}`;
    case "bill":
      return `${base}/books/bills#bill-${id}`;
    default:
      return null;
  }
}

export type BankSuggestion =
  | { kind: "match"; lines: string[]; memo: string; date: string; number: number }
  | { kind: "add" | "transfer"; account: string; name: string; payee?: string; why: "rule" | "guess" };

export type BankLine = {
  id: string;
  posted_on: string;
  description: string;
  amount: number;
  status: "new" | "matched" | "added" | "excluded";
  entry_id: string | null;
  done_as: string | null;
  suggestion: BankSuggestion | null;
};

/** Bank downloads: OFX/QFX (what "Download for Quicken" or "for QuickBooks" gives) read without a library. */
export function parseOfx(text: string): { date: string; description: string; amount: number; ref: string }[] {
  const out: { date: string; description: string; amount: number; ref: string }[] = [];
  const tag = (block: string, name: string) => block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, "i"))?.[1]?.trim() ?? "";
  for (const m of text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)) {
    const b = m[1];
    const dt = tag(b, "DTPOSTED");
    const amount = Number(tag(b, "TRNAMT").replace(/,/g, ""));
    if (!/^\d{8}/.test(dt) || !Number.isFinite(amount) || amount === 0) continue;
    const name = tag(b, "NAME");
    const memo = tag(b, "MEMO");
    const description = [name, memo && memo !== name ? memo : ""].filter(Boolean).join(" ").replace(/&amp;/g, "&").slice(0, 300) || tag(b, "TRNTYPE");
    out.push({ date: `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}`, description, amount: Math.round(amount * 100) / 100, ref: tag(b, "FITID") });
  }
  return out;
}
