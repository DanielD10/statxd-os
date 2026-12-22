import type { Metadata } from "next";
import Link from "next/link";
import { BooksNav } from "@/components/books-nav";
import { change, pnlSections, type Pnl, type PnlSection } from "@/lib/books";
import { money, shortDate } from "@/lib/format";
import { PERIODS, period } from "@/lib/period";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Profit and loss" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function Pct({ now, before }: { now: number; before: number }) {
  const c = change(now, before);
  return <span className="quiet">{c == null ? "" : `${c > 0 ? "+" : c < 0 ? "−" : ""}${Math.abs(c)}%`}</span>;
}

export default async function ProfitAndLoss({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const custom = sp.from && sp.to && ISO.test(sp.from) && ISO.test(sp.to);
  const per = custom ? { key: "custom", from: sp.from!, to: sp.to!, label: "From" } : period(sp.p, today);
  const { data, error } = await supabase.rpc("books_pnl", { p_ws: ws.id, p_from: per.from, p_to: per.to });
  if (error) throw new Error(error.message);
  const p = data as unknown as Pnl;
  const s = pnlSections(p);
  const range = (a: string, b: string) => `${shortDate(a)} to ${shortDate(b)}`;

  const block = (sec: PnlSection) =>
    sec.rows.length ? (
      <tbody key={sec.key}>
        <tr className="pnl-head">
          <th colSpan={4}>{sec.title}</th>
        </tr>
        {sec.rows.map((r) => (
          <tr key={r.id}>
            <td>
              <Link href={`${base}/books/accounts/${r.id}?from=${p.from}&to=${p.to}`}>{r.name}</Link>
            </td>
            <td className="num">{money(r.amount)}</td>
            <td className="num quiet">{money(r.prior)}</td>
            <td className="num">
              <Pct now={r.amount} before={r.prior} />
            </td>
          </tr>
        ))}
        <tr className="pnl-total">
          <td>Total {sec.title.toLowerCase()}</td>
          <td className="num">{money(sec.total)}</td>
          <td className="num quiet">{money(sec.prior)}</td>
          <td className="num">
            <Pct now={sec.total} before={sec.prior} />
          </td>
        </tr>
      </tbody>
    ) : null;

  const line = (label: string, v: { total: number; prior: number }, strong = false) => (
    <tbody>
      <tr className={strong ? "pnl-net" : "pnl-sub"}>
        <td>{label}</td>
        <td className={`num${v.total < 0 ? " error-text" : ""}`}>{money(v.total)}</td>
        <td className="num quiet">{money(v.prior)}</td>
        <td className="num">
          <Pct now={v.total} before={v.prior} />
        </td>
      </tr>
    </tbody>
  );

  return (
    <>
      <div className="head">
        <div>
          <h1>Profit and loss</h1>
          <p className="lede">
            {range(p.from, p.to)}, beside {range(p.prior_from, p.prior_to)}. Accrual basis: income when it&apos;s billed, costs when they&apos;re owed.
          </p>
        </div>
        <div className="actions">
          <a className="btn ghost small" href={`${base}/books/csv/pnl?from=${p.from}&to=${p.to}`}>
            Download CSV
          </a>
        </div>
      </div>
      <BooksNav base={base} here="/pnl" />
      <nav className="actions" aria-label="Period" style={{ marginBottom: 18 }}>
        {PERIODS.map((x) => (
          <Link key={x.key} href={`${base}/books/pnl?p=${x.key}`} className={`btn small ${per.key === x.key ? "" : "ghost"}`} aria-current={per.key === x.key ? "page" : undefined}>
            {x.label}
          </Link>
        ))}
        <form className="inline" action={`${base}/books/pnl`}>
          <label className="sr-only" htmlFor="pnl-from">
            From
          </label>
          <input id="pnl-from" type="date" name="from" defaultValue={p.from} />
          <label className="sr-only" htmlFor="pnl-to">
            To
          </label>
          <input id="pnl-to" type="date" name="to" defaultValue={p.to} />
          <button className="btn small ghost">Show</button>
        </form>
      </nav>

      {p.rows.length ? (
        <div className="table-wrap">
          <table className="ledger pnl">
            <thead>
              <tr>
                <th />
                <th className="num">{range(p.from, p.to)}</th>
                <th className="num">{range(p.prior_from, p.prior_to)}</th>
                <th className="num">Change</th>
              </tr>
            </thead>
            {block(s.income)}
            {block(s.cogs)}
            {s.cogs.rows.length ? line("Gross profit", s.gross) : null}
            {block(s.expenses)}
            {s.otherIncome.rows.length || s.otherExpense.rows.length ? line("Operating profit", s.operating) : null}
            {block(s.otherIncome)}
            {block(s.otherExpense)}
            {line(s.net.total >= 0 ? "Net profit" : "Net loss", s.net, true)}
          </table>
        </div>
      ) : (
        <p className="empty">Nothing posted in these dates.</p>
      )}
    </>
  );
}
