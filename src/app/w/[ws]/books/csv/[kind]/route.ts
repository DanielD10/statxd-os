import { balanceSections, pnlSections, type Balance, type Ledger, type Pnl } from "@/lib/books";
import { csv, period } from "@/lib/period";
import { loadWorkspace } from "@/lib/workspace";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const f2 = (n: number) => Number(n).toFixed(2);

/** The books as spreadsheets, for the accountant: P&L, balance sheet, trial balance, an account's detail, the whole general ledger. */
export async function GET(req: Request, { params }: { params: Promise<{ ws: string; kind: string }> }) {
  const { ws: slug, kind } = await params;
  const { supabase, ws, role, today } = await loadWorkspace(slug);
  if (!["owner", "manager", "billing"].includes(role)) return new Response("Not allowed", { status: 403 });
  const url = new URL(req.url);
  const def = period("month", today);
  const from = DATE.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : def.from;
  const to = DATE.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : def.to;
  const at = DATE.test(url.searchParams.get("at") ?? "") ? url.searchParams.get("at")! : today;
  let rows: unknown[][] = [];
  let name = kind;

  switch (kind) {
    case "pnl": {
      const { data, error } = await supabase.rpc("books_pnl", { p_ws: ws.id, p_from: from, p_to: to });
      if (error) return new Response(error.message, { status: 400 });
      const p = data as unknown as Pnl;
      const s = pnlSections(p);
      rows = [["Account", `${p.from} to ${p.to}`, `${p.prior_from} to ${p.prior_to}`]];
      for (const sec of [s.income, s.cogs, s.expenses, s.otherIncome, s.otherExpense]) {
        if (!sec.rows.length) continue;
        rows.push([sec.title]);
        for (const r of sec.rows) rows.push([`${r.code} ${r.name}`, f2(r.amount), f2(r.prior)]);
        rows.push([`Total ${sec.title.toLowerCase()}`, f2(sec.total), f2(sec.prior)]);
      }
      rows.push(["Net profit", f2(s.net.total), f2(s.net.prior)]);
      name = `profit-and-loss-${p.from}-to-${p.to}`;
      break;
    }
    case "balance": {
      const { data, error } = await supabase.rpc("books_balance", { p_ws: ws.id, p_at: at });
      if (error) return new Response(error.message, { status: 400 });
      const b = data as unknown as Balance;
      const s = balanceSections(b);
      rows = [["Account", `As of ${b.at}`]];
      rows.push(["Assets"], ...s.assets.map((r) => [`${r.code} ${r.name}`, f2(r.amount)]), ["Total assets", f2(s.totalAssets)]);
      rows.push(["Liabilities"], ...s.liabilities.map((r) => [`${r.code} ${r.name}`, f2(r.amount)]), ["Total liabilities", f2(s.totalLiabilities)]);
      rows.push(["Equity"], ...s.equity.map((r) => [`${r.code} ${r.name}`, f2(r.amount)]), ["Retained earnings", f2(b.retained)], ["Net income this year", f2(b.net_income)], ["Total equity", f2(s.totalEquity)]);
      name = `balance-sheet-${b.at}`;
      break;
    }
    case "trial": {
      const { data, error } = await supabase.rpc("books_trial", { p_ws: ws.id, p_at: at });
      if (error) return new Response(error.message, { status: 400 });
      const t = data as unknown as { at: string; rows: { code: string; name: string; debit: number; credit: number }[]; retained: number };
      rows = [["Code", "Account", "Debit", "Credit"], ...t.rows.map((r) => [r.code, r.name, f2(r.debit), f2(r.credit)])];
      if (Number(t.retained)) rows.push(["", "Retained earnings", Number(t.retained) < 0 ? f2(-t.retained) : "", Number(t.retained) > 0 ? f2(t.retained) : ""]);
      name = `trial-balance-${t.at}`;
      break;
    }
    case "ledger": {
      const account = url.searchParams.get("account") ?? "";
      const { data, error } = await supabase.rpc("books_ledger", { p_ws: ws.id, p_account: account, p_from: from, p_to: to });
      if (error) return new Response(error.message, { status: 400 });
      const l = data as unknown as Ledger;
      rows = [["Date", "Entry", "Memo", "Customer or vendor", "Debit", "Credit"], ["", "", "Opening balance", "", Number(l.opening) > 0 ? f2(l.opening) : "", Number(l.opening) < 0 ? f2(-l.opening) : ""]];
      for (const x of l.lines) rows.push([x.date, x.number, [x.memo, x.line_memo].filter(Boolean).join(": "), x.contact ?? x.supplier ?? "", Number(x.debit) ? f2(x.debit) : "", Number(x.credit) ? f2(x.credit) : ""]);
      name = `${l.account.code}-${l.account.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${from}-to-${to}`;
      break;
    }
    case "journal": {
      // Every line of every entry, for import into the accountant's own software.
      const { data, error } = await supabase.rpc("books_lines", { p_ws: ws.id, p_from: from, p_to: to });
      if (error) return new Response(error.message, { status: 400 });
      const lines = (data ?? []) as unknown as { date: string; number: number; source: string; code: string; account: string; debit: number; credit: number; memo: string }[];
      rows = [["Date", "Entry", "Source", "Account code", "Account", "Debit", "Credit", "Memo"]];
      for (const x of lines) rows.push([x.date, x.number, x.source, x.code, x.account, Number(x.debit) ? f2(x.debit) : "", Number(x.credit) ? f2(x.credit) : "", x.memo]);
      name = `general-ledger-${from}-to-${to}`;
      break;
    }
    default:
      return new Response("Unknown report", { status: 404 });
  }
  return new Response(csv(rows), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"`, "cache-control": "no-store" },
  });
}
