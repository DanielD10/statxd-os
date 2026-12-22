import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, Submit } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { saveAccount } from "@/lib/act/books";
import { DETAILS, SOURCE_LABEL, running, type Ledger } from "@/lib/books";
import { money, shortDate } from "@/lib/format";
import { period } from "@/lib/period";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Account" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function AccountDetail({ params, searchParams }: { params: Promise<{ ws: string; id: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const { ws: slug, id } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const def = period("quarter", today);
  const from = sp.from && ISO.test(sp.from) ? sp.from : def.from;
  const to = sp.to && ISO.test(sp.to) ? sp.to : today;
  const { data, error } = await supabase.rpc("books_ledger", { p_ws: ws.id, p_account: id, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  const l = data as unknown as Ledger;
  const r = running(l);
  const a = l.account;
  const bank = a.detail === "bank" || a.detail === "credit_card";

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/books/accounts`}>
            Chart of accounts
          </Link>
          <h1>
            {a.name}
            {a.last4 ? <span className="quiet">, ending {a.last4}</span> : null}
          </h1>
          <p className="lede">
            {a.code}, {DETAILS.find((d) => d.detail === a.detail)?.label.toLowerCase()}. {money(r.opening)} on {shortDate(from)}, {money(r.closing)} on {shortDate(to)}.
          </p>
        </div>
        <div className="actions">
          {bank ? (
            <>
              <Link className="btn ghost small" href={`${base}/books/bank?account=${a.id}`}>
                Bank feed
              </Link>
              <Link className="btn ghost small" href={`${base}/books/reconcile?account=${a.id}`}>
                Reconcile
              </Link>
            </>
          ) : null}
          <a className="btn ghost small" href={`${base}/books/csv/ledger?account=${a.id}&from=${from}&to=${to}`}>
            Download CSV
          </a>
        </div>
      </div>
      <BooksNav base={base} here="/accounts" />
      <form className="inline" action={`${base}/books/accounts/${a.id}`} style={{ marginBottom: 18 }}>
        <label className="small quiet" htmlFor="acct-from">
          From
        </label>
        <input id="acct-from" type="date" name="from" defaultValue={from} />
        <label className="small quiet" htmlFor="acct-to">
          to
        </label>
        <input id="acct-to" type="date" name="to" defaultValue={to} />
        <button className="btn small ghost">Show</button>
      </form>

      <div className="table-wrap">
        <table className="ledger">
          <thead>
            <tr>
              <th>Date</th>
              <th>What</th>
              <th className="num">In</th>
              <th className="num">Out</th>
              <th className="num">Balance</th>
            </tr>
          </thead>
          <tbody>
            <tr className="quiet">
              <td>{shortDate(from)}</td>
              <td>Starting balance</td>
              <td />
              <td />
              <td className="num">{money(r.opening)}</td>
            </tr>
            {r.lines.map((x) => {
              const up = a.type === "asset" || a.type === "expense" ? Number(x.debit) : Number(x.credit);
              const down = a.type === "asset" || a.type === "expense" ? Number(x.credit) : Number(x.debit);
              return (
                <tr key={x.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{shortDate(x.date)}</td>
                  <td>
                    <Link href={`${base}/books/entries/${x.entry}`}>{x.memo || SOURCE_LABEL[x.source]}</Link>
                    <span className="small quiet" style={{ display: "block" }}>
                      {SOURCE_LABEL[x.source] ?? x.source} {x.number}
                      {x.line_memo ? `, ${x.line_memo}` : ""}
                      {x.contact ? `, ${x.contact}` : x.supplier ? `, ${x.supplier}` : ""}
                      {x.reconciliation_id ? ", reconciled" : x.cleared_on ? ", cleared the bank" : ""}
                    </span>
                  </td>
                  <td className="num">{up ? money(up) : ""}</td>
                  <td className="num">{down ? money(down) : ""}</td>
                  <td className={`num${x.balance < 0 ? " error-text" : ""}`}>{money(x.balance)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {r.lines.length >= 3000 ? <p className="small quiet">Showing the first 3,000 lines. Pick a shorter stretch of dates to see the rest.</p> : null}

      <section className="section" style={{ maxWidth: 560 }}>
        <div className="section-head">
          <h2>Account details</h2>
        </div>
        <ActionForm action={saveAccount.bind(null, ws.slug, a.id)} reset={false}>
          <div className="grid-2">
            <label className="field">
              Name
              <input name="name" defaultValue={a.name} maxLength={80} required />
            </label>
            <label className="field">
              Number
              <input name="code" defaultValue={a.code} inputMode="numeric" pattern="[0-9]{3,6}" required />
            </label>
          </div>
          <label className="field">
            Note
            <input name="description" defaultValue={a.description} maxLength={200} />
          </label>
          {bank ? (
            <label className="field">
              Card or account ending
              <input name="last4" defaultValue={a.last4 ?? ""} inputMode="numeric" pattern="[0-9]{4}" />
            </label>
          ) : null}
          {a.system ? (
            <p className="small quiet">The books post to this account by themselves, so it stays in use.</p>
          ) : (
            <label className="check">
              <input type="hidden" name="was_active" value="1" />
              <input type="checkbox" name="active" defaultChecked={a.active} /> In use
            </label>
          )}
          <div className="form-foot">
            <Submit className="btn ghost">Save</Submit>
          </div>
        </ActionForm>
      </section>
    </>
  );
}
