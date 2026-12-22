import type { Metadata } from "next";
import Link from "next/link";
import { BooksNav } from "@/components/books-nav";
import { longDate, money } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Trial balance" };

type Trial = { at: string; rows: { id: string; code: string; name: string; type: string; debit: number; credit: number }[]; retained: number };

export default async function TrialBalance({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ at?: string }> }) {
  const { ws: slug } = await params;
  const { at: atParam } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const at = atParam && /^\d{4}-\d{2}-\d{2}$/.test(atParam) ? atParam : today;
  const { data, error } = await supabase.rpc("books_trial", { p_ws: ws.id, p_at: at });
  if (error) throw new Error(error.message);
  const t = data as unknown as Trial;
  const retained = Number(t.retained);
  const debits = t.rows.reduce((s, r) => s + Number(r.debit), 0) + (retained < 0 ? -retained : 0);
  const credits = t.rows.reduce((s, r) => s + Number(r.credit), 0) + (retained > 0 ? retained : 0);

  return (
    <>
      <div className="head">
        <div>
          <h1>Trial balance</h1>
          <p className="lede">Every account on {longDate(t.at)}. Income and expenses count from January 1; earlier years are in retained earnings.</p>
        </div>
        <div className="actions">
          <a className="btn ghost small" href={`${base}/books/csv/trial?at=${t.at}`}>
            Download CSV
          </a>
        </div>
      </div>
      <BooksNav base={base} here="" />
      <form className="inline" action={`${base}/books/trial`} style={{ marginBottom: 18 }}>
        <label htmlFor="tb-at" className="small quiet">
          As of
        </label>
        <input id="tb-at" type="date" name="at" defaultValue={t.at} max={today} />
        <button className="btn small ghost">Show</button>
      </form>
      <div className="table-wrap">
        <table className="ledger">
          <thead>
            <tr>
              <th>Code</th>
              <th>Account</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={r.id}>
                <td className="quiet">{r.code}</td>
                <td>
                  <Link href={`${base}/books/accounts/${r.id}`}>{r.name}</Link>
                </td>
                <td className="num">{Number(r.debit) ? money(r.debit) : ""}</td>
                <td className="num">{Number(r.credit) ? money(r.credit) : ""}</td>
              </tr>
            ))}
            {retained ? (
              <tr>
                <td />
                <td>Retained earnings</td>
                <td className="num">{retained < 0 ? money(-retained) : ""}</td>
                <td className="num">{retained > 0 ? money(retained) : ""}</td>
              </tr>
            ) : null}
            <tr className="pnl-net">
              <td />
              <td>Totals</td>
              <td className="num">{money(debits)}</td>
              <td className="num">{money(credits)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}
