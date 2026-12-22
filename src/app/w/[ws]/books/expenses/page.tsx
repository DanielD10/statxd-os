import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { ReceiptReader } from "@/components/card-reader";
import { readReceipt } from "@/lib/act/ai";
import { aiOffered } from "@/lib/aide/gate";
import { addExpense, deleteExpense } from "@/lib/act/books";
import { money, shortDate } from "@/lib/format";
import { period } from "@/lib/period";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Expenses" };

type Acct = { id: string; code: string; name: string; type: string; detail: string; system_key: string | null };

export default async function Expenses({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ p?: string }> }) {
  const { ws: slug } = await params;
  const { p } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today, words } = ctx;
  const per = period(p ?? "quarter", today);
  const [{ data: expenses, error }, { data: accounts }, { data: suppliers }, { data: jobs }] = await Promise.all([
    supabase
      .from("expenses")
      .select("id, spent_on, payee, amount, memo, account:ledger_accounts!expenses_account_id_fkey(id, name), paid:ledger_accounts!expenses_paid_from_fkey(id, name)")
      .eq("workspace_id", ws.id)
      .gte("spent_on", per.from)
      .lte("spent_on", per.to)
      .order("spent_on", { ascending: false })
      .limit(400),
    supabase.from("ledger_accounts").select("id, code, name, type, detail, system_key").eq("workspace_id", ws.id).eq("active", true).order("code"),
    supabase.from("suppliers").select("id, name").eq("workspace_id", ws.id).order("name"),
    words.job ? supabase.from("jobs").select("id, title").eq("workspace_id", ws.id).in("stage", ["scheduled", "in_progress", "punch_list"]).order("title") : Promise.resolve({ data: [] }),
  ]);
  if (error) throw new Error(error.message);
  const ai = await aiOffered(ctx);
  const acc = (accounts ?? []) as Acct[];
  const list = (expenses ?? []) as unknown as { id: string; spent_on: string; payee: string; amount: number; memo: string; account: { id: string; name: string }; paid: { id: string; name: string } }[];
  const costs = acc.filter((a) => a.type === "expense");
  const paying = acc.filter((a) => ["bank", "cash", "credit_card", "equity"].includes(a.detail) && a.system_key !== "opening");
  const owed = acc.filter((a) => ["sales_tax", "payroll", "loan", "credit_card", "other_liability", "fixed_asset", "other_asset", "draws"].includes(a.detail));
  const total = list.reduce((s, x) => s + Number(x.amount), 0);

  return (
    <>
      <div className="head">
        <div>
          <h1>Expenses</h1>
          <p className="lede">
            What the business spent: {money(total)} {per.label.toLowerCase()}. Spending that shows up in the bank feed can be filed there instead, in one click.
          </p>
        </div>
      </div>
      <BooksNav base={base} here="/expenses" />
      <div className="cols">
        <div>
          <nav className="actions" aria-label="Period" style={{ marginBottom: 14 }}>
            {(["month", "last", "quarter", "year"] as const).map((k) => (
              <Link key={k} href={`${base}/books/expenses?p=${k}`} className={`btn small ${per.key === k ? "" : "ghost"}`} aria-current={per.key === k ? "page" : undefined}>
                {period(k, today).label}
              </Link>
            ))}
          </nav>
          {list.length ? (
            <div className="table-wrap">
              <table className="ledger middle">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Paid to</th>
                    <th>For</th>
                    <th>From</th>
                    <th className="num">Amount</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((x) => (
                    <tr key={x.id}>
                      <td style={{ whiteSpace: "nowrap" }}>{shortDate(x.spent_on)}</td>
                      <td>
                        {x.payee || <span className="quiet">No payee</span>}
                        {x.memo ? <span className="small quiet" style={{ display: "block" }}>{x.memo}</span> : null}
                      </td>
                      <td>
                        <Link href={`${base}/books/accounts/${x.account.id}`}>{x.account.name}</Link>
                      </td>
                      <td className="quiet">{x.paid.name}</td>
                      <td className="num">{money(x.amount)}</td>
                      <td className="num">
                        <ActionButton className="btn ghost small" action={deleteExpense.bind(null, ws.slug, x.id)} confirm="Delete this expense?" busy="Deleting">
                          Delete
                        </ActionButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">No expenses in these dates.</p>
          )}
        </div>
        <section className="section panel">
          <div className="section-head">
            <h2>Record an expense</h2>
          </div>
          <ActionForm action={addExpense.bind(null, ws.slug)}>
            {ai ? <ReceiptReader read={readReceipt.bind(null, ws.slug)} /> : null}
            <div className="grid-2">
              <label className="field">
                Date
                <input type="date" name="spent_on" defaultValue={today} max={today} required />
              </label>
              <label className="field">
                Amount
                <input name="amount" inputMode="decimal" required placeholder="0.00" />
              </label>
            </div>
            <label className="field">
              Paid to
              <input name="payee" maxLength={120} placeholder="Home Depot, CPS Energy" list="expense-payees" />
              <datalist id="expense-payees">
                {(suppliers ?? []).map((s) => (
                  <option key={s.id} value={s.name} />
                ))}
              </datalist>
            </label>
            <label className="field">
              What it was for
              <select name="account_id" required defaultValue={acc.find((a) => a.system_key === "supplies")?.id}>
                <optgroup label="Costs">
                  {costs.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Paying down what's owed, or buying equipment">
                  {owed.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            <label className="field">
              Paid from
              <select name="paid_from" required defaultValue={acc.find((a) => a.system_key === "checking")?.id}>
                {paying.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.system_key === "owner_equity" ? "The owner's own money" : a.name}
                  </option>
                ))}
              </select>
            </label>
            {jobs && jobs.length ? (
              <label className="field">
                For a {words.job?.one.toLowerCase() ?? "job"}
                <select name="job_id" defaultValue="">
                  <option value="">None</option>
                  {(jobs as { id: string; title: string }[]).map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="field">
              Note
              <input name="memo" maxLength={300} placeholder="Optional" />
            </label>
            <div className="form-foot">
              <Submit>Record it</Submit>
            </div>
          </ActionForm>
        </section>
      </div>
    </>
  );
}
