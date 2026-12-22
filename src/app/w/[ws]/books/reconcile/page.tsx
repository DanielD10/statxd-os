import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { ReconcileForm } from "@/components/reconcile-form";
import { reconcileUndo } from "@/lib/act/books";
import { longDate, money, shortDate } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Reconcile" };

type View = {
  account: { id: string; name: string; detail: string; last4: string | null };
  last: { date: string; balance: number } | null;
  reconciled_balance: number;
  lines: { id: string; date: string; number: number; memo: string; amount: number; cleared: boolean; from_bank: boolean }[];
};

/** The last day of the month before the one a date is in. */
const monthEnd = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
/** A date in the month after next, so monthEnd of it is the end of the following month. */
const addMonth = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) + 1, 1)).toISOString().slice(0, 10);

export default async function Reconcile({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ account?: string; date?: string; balance?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today, role } = ctx;
  const { data: accounts } = await supabase.from("ledger_accounts").select("id, name, detail, last4").eq("workspace_id", ws.id).eq("active", true).in("detail", ["bank", "credit_card"]).order("code");
  const current = (accounts ?? []).find((a) => a.id === sp.account) ?? accounts?.[0];
  if (!current) return <p className="empty">Add a bank account in the chart of accounts first.</p>;
  const { data: history } = await supabase
    .from("reconciliations")
    .select("id, statement_date, statement_balance, cleared_count, done_at")
    .eq("account_id", current.id)
    .order("statement_date", { ascending: false })
    .limit(12);
  const lastDone = history?.[0]?.statement_date ?? null;
  // The next statement: the month after the last one reconciled, or last month the first time.
  const next = lastDone ? monthEnd(addMonth(lastDone)) : monthEnd(today);
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : next < today ? next : today;
  const balance = sp.balance != null && sp.balance !== "" && Number.isFinite(Number(sp.balance.replace(/[$,]/g, ""))) ? Number(sp.balance.replace(/[$,]/g, "")) : null;
  const { data, error } = await supabase.rpc("reconcile_view", { p_ws: ws.id, p_account: current.id, p_date: date });
  if (error) throw new Error(error.message);
  const tooEarly = !!lastDone && date <= lastDone;
  const v = data as unknown as View;
  const card = current.detail === "credit_card";

  return (
    <>
      <div className="head">
        <div>
          <h1>Reconcile {current.name}</h1>
          <p className="lede">
            Check the books against the statement: tick what&apos;s on it until the difference is zero.{" "}
            {v.last ? `Last reconciled through ${longDate(v.last.date)} at ${money(v.last.balance)}.` : "Never reconciled."}
          </p>
        </div>
      </div>
      <BooksNav base={base} here="/bank" />
      <nav className="actions" aria-label="Account" style={{ marginBottom: 16 }}>
        {(accounts ?? []).map((a) => (
          <Link key={a.id} href={`${base}/books/reconcile?account=${a.id}`} className={`btn small ${a.id === current.id ? "" : "ghost"}`} aria-current={a.id === current.id ? "page" : undefined}>
            {a.name}
          </Link>
        ))}
      </nav>
      <form className="inline reconcile-start" action={`${base}/books/reconcile`}>
        <input type="hidden" name="account" value={current.id} />
        <label className="field">
          Statement date
          <input type="date" name="date" defaultValue={date} max={today} required />
        </label>
        <label className="field">
          {card ? "Balance owed on the statement" : "Ending balance on the statement"}
          <input name="balance" inputMode="decimal" defaultValue={balance ?? ""} required placeholder="0.00" />
        </label>
        <button className="btn">{balance == null ? "Start" : "Update"}</button>
      </form>
      {tooEarly ? (
        <p className="notice">
          <strong>Already reconciled through {longDate(lastDone!)}.</strong> Pick a later statement date.
        </p>
      ) : balance != null ? (
        v.lines.length || v.reconciled_balance ? (
          <ReconcileForm
            key={`${date}:${balance}`}
            slug={ws.slug}
            accountId={current.id}
            date={date}
            balance={balance}
            start={Number(v.reconciled_balance)}
            lines={v.lines}
            card={card}
          />
        ) : (
          <p className="empty">Nothing on this account through {shortDate(date)} yet.</p>
        )
      ) : (
        <p className="small quiet">Enter the date and balance from the statement to start. Lines matched in the bank feed come pre-ticked.</p>
      )}
      {history?.length ? (
        <section className="section">
          <div className="section-head">
            <h2>Done before</h2>
          </div>
          <div className="table-wrap">
            <table className="ledger middle">
              <tbody>
                {history.map((h, i) => (
                  <tr key={h.id}>
                    <td>Through {longDate(h.statement_date)}</td>
                    <td className="quiet">{h.cleared_count} lines</td>
                    <td className="num">{money(h.statement_balance)}</td>
                    <td className="num">
                      {i === 0 && (role === "owner" || role === "manager") ? (
                        <ActionButton className="btn ghost small" action={reconcileUndo.bind(null, ws.slug, h.id)} confirm="Undo this reconciliation? Its lines go back to unreconciled." busy="Undoing">
                          Undo
                        </ActionButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}
