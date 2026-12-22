import type { Metadata } from "next";
import Link from "next/link";
import { BooksNav } from "@/components/books-nav";
import { balanceSections, type Balance, type BalanceRow } from "@/lib/books";
import { longDate, money } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Balance sheet" };

export default async function BalanceSheet({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ at?: string }> }) {
  const { ws: slug } = await params;
  const { at: atParam } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const at = atParam && /^\d{4}-\d{2}-\d{2}$/.test(atParam) ? atParam : today;
  const { data, error } = await supabase.rpc("books_balance", { p_ws: ws.id, p_at: at });
  if (error) throw new Error(error.message);
  const b = data as unknown as Balance;
  const s = balanceSections(b);

  const rows = (list: BalanceRow[]) =>
    list.map((r) => (
      <tr key={r.id}>
        <td>
          <Link href={`${base}/books/accounts/${r.id}`}>{r.name}</Link>
        </td>
        <td className={`num${r.amount < 0 ? " error-text" : ""}`}>{money(r.amount)}</td>
      </tr>
    ));

  return (
    <>
      <div className="head">
        <div>
          <h1>Balance sheet</h1>
          <p className="lede">What the business has and owes at the end of {longDate(b.at)}.</p>
        </div>
        <div className="actions">
          <a className="btn ghost small" href={`${base}/books/csv/balance?at=${b.at}`}>
            Download CSV
          </a>
        </div>
      </div>
      <BooksNav base={base} here="/balance" />
      <form className="inline" action={`${base}/books/balance`} style={{ marginBottom: 18 }}>
        <label htmlFor="bs-at" className="small quiet">
          As of
        </label>
        <input id="bs-at" type="date" name="at" defaultValue={b.at} max={today} />
        <button className="btn small ghost">Show</button>
      </form>
      {!s.balanced ? (
        <p className="notice">
          <strong>These don&apos;t balance.</strong> That shouldn&apos;t happen; tell StatXD support.
        </p>
      ) : null}
      <div className="cols even">
        <div className="table-wrap">
          <table className="ledger pnl">
            <tbody>
              <tr className="pnl-head">
                <th colSpan={2}>Assets</th>
              </tr>
              {rows(s.assets)}
              <tr className="pnl-net">
                <td>Total assets</td>
                <td className="num">{money(s.totalAssets)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="table-wrap">
          <table className="ledger pnl">
            <tbody>
              <tr className="pnl-head">
                <th colSpan={2}>Liabilities</th>
              </tr>
              {rows(s.liabilities)}
              <tr className="pnl-total">
                <td>Total liabilities</td>
                <td className="num">{money(s.totalLiabilities)}</td>
              </tr>
            </tbody>
            <tbody>
              <tr className="pnl-head">
                <th colSpan={2}>Equity</th>
              </tr>
              {rows(s.equity)}
              {Number(b.retained) ? (
                <tr>
                  <td>Earlier years&apos; profit</td>
                  <td className="num">{money(b.retained)}</td>
                </tr>
              ) : null}
              <tr>
                <td>
                  <Link href={`${base}/books/pnl?p=year`}>Profit this year</Link>
                </td>
                <td className={`num${b.net_income < 0 ? " error-text" : ""}`}>{money(b.net_income)}</td>
              </tr>
              <tr className="pnl-total">
                <td>Total equity</td>
                <td className="num">{money(s.totalEquity)}</td>
              </tr>
            </tbody>
            <tbody>
              <tr className="pnl-net">
                <td>Liabilities and equity</td>
                <td className="num">{money(s.totalLiabilities + s.totalEquity)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
