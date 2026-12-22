import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, Submit } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { saveAccount } from "@/lib/act/books";
import { DETAILS, TYPE_LABEL, debitNormal, type Account, type AccountType } from "@/lib/books";
import { money } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Chart of accounts" };

export default async function Accounts({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ all?: string }> }) {
  const { ws: slug } = await params;
  const { all } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const [{ data: accounts, error }, { data: trial }] = await Promise.all([
    supabase.from("ledger_accounts").select("*").eq("workspace_id", ws.id).order("code"),
    supabase.rpc("books_trial", { p_ws: ws.id, p_at: today }),
  ]);
  if (error) throw new Error(error.message);
  const bal = new Map(((trial as unknown as { rows: { id: string; debit: number; credit: number }[] } | null)?.rows ?? []).map((r) => [r.id, Number(r.debit) - Number(r.credit)]));
  const list = (accounts ?? []) as unknown as Account[];
  const shown = list.filter((a) => all || a.active || bal.get(a.id));
  const hidden = list.length - shown.length;

  return (
    <>
      <div className="head">
        <div>
          <h1>Chart of accounts</h1>
          <p className="lede">Where everything is filed. Income and expense balances are for this year so far.</p>
        </div>
      </div>
      <BooksNav base={base} here="/accounts" />
      <div className="cols">
        <div>
          {(Object.keys(TYPE_LABEL) as AccountType[]).map((t) => {
            const rows = shown.filter((a) => a.type === t);
            if (!rows.length) return null;
            return (
              <section className="section" key={t}>
                <div className="section-head">
                  <h2>{TYPE_LABEL[t]}</h2>
                </div>
                <div className="table-wrap">
                  <table className="ledger middle">
                    <tbody>
                      {rows.map((a) => {
                        const v = (bal.get(a.id) ?? 0) * (debitNormal(a.type) ? 1 : -1);
                        return (
                          <tr key={a.id} className={a.active ? "" : "quiet"}>
                            <td className="quiet" style={{ width: 64 }}>
                              {a.code}
                            </td>
                            <td>
                              <Link href={`${base}/books/accounts/${a.id}`}>{a.name}</Link>
                              {a.last4 ? <span className="quiet">, ending {a.last4}</span> : null}
                              {!a.active ? <span className="tag off">Not in use</span> : null}
                              <span className="sub small quiet" style={{ display: "block" }}>
                                {DETAILS.find((d) => d.detail === a.detail)?.label}
                                {a.description ? `. ${a.description}` : ""}
                              </span>
                            </td>
                            <td className={`num${v < 0 ? " error-text" : ""}`}>{v ? money(v) : ""}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
          {hidden ? (
            <p className="small quiet">
              {hidden} account{hidden === 1 ? " isn't" : "s aren't"} in use. <Link href={`${base}/books/accounts?all=1`}>Show them</Link>
            </p>
          ) : null}
        </div>
        <section className="section panel">
          <div className="section-head">
            <h2>Add an account</h2>
          </div>
          <ActionForm action={saveAccount.bind(null, ws.slug, null)}>
            <label className="field">
              Name
              <input name="name" required maxLength={80} placeholder="Truck loan, Savings, Equipment rental" />
            </label>
            <label className="field">
              Kind
              <select name="detail" required defaultValue="expense">
                {(Object.keys(TYPE_LABEL) as AccountType[]).map((t) => (
                  <optgroup key={t} label={TYPE_LABEL[t]}>
                    {DETAILS.filter((d) => d.type === t).map((d) => (
                      <option key={d.detail} value={d.detail}>
                        {d.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <div className="grid-2">
              <label className="field">
                Number
                <input name="code" required inputMode="numeric" pattern="[0-9]{3,6}" placeholder="6460" />
              </label>
              <label className="field">
                Card or account ending
                <input name="last4" inputMode="numeric" pattern="[0-9]{4}" placeholder="Optional" />
              </label>
            </div>
            <label className="field">
              Note
              <input name="description" maxLength={200} placeholder="Optional" />
            </label>
            <div className="form-foot">
              <Submit>Add the account</Submit>
            </div>
          </ActionForm>
          <p className="small quiet">
            Numbers group accounts: 1000s for what the business has, 2000s for what it owes, 3000s equity, 4000s income, 5000s cost of goods, 6000s expenses.
          </p>
        </section>
      </div>
    </>
  );
}
