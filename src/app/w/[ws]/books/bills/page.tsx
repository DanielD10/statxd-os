import type { Metadata } from "next";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { BillForm } from "@/components/bill-form";
import { BooksNav } from "@/components/books-nav";
import { payBill, voidBill } from "@/lib/act/books";
import { daysBetween, money, shortDate } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Bills" };

type Bill = {
  id: string;
  number: number;
  vendor: string;
  bill_date: string;
  due_on: string | null;
  ref: string;
  status: "open" | "paid" | "void";
  total: number;
  paid: number;
  lines: { description: string; amount: number; account: { name: string } }[];
  payments: { paid_on: string; amount: number; method: string }[];
};

const GROUP: Record<string, string> = { expense: "Costs", cogs: "Costs", other_expense: "Costs", inventory: "Stock and equipment", fixed_asset: "Stock and equipment", other_liability: "Stock and equipment" };

export default async function Bills({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const [{ data: bills, error }, { data: accounts }, { data: suppliers }] = await Promise.all([
    supabase
      .from("bills")
      .select("id, number, vendor, bill_date, due_on, ref, status, total, paid, lines:bill_lines(description, amount, account:ledger_accounts(name)), payments:bill_payments(paid_on, amount, method)")
      .eq("workspace_id", ws.id)
      .order("bill_date", { ascending: false })
      .limit(200),
    supabase.from("ledger_accounts").select("id, name, detail, system_key").eq("workspace_id", ws.id).eq("active", true).order("code"),
    supabase.from("suppliers").select("id, name").eq("workspace_id", ws.id).order("name"),
  ]);
  if (error) throw new Error(error.message);
  const list = (bills ?? []) as unknown as Bill[];
  const open = list.filter((b) => b.status === "open").sort((a, b) => (a.due_on ?? a.bill_date).localeCompare(b.due_on ?? b.bill_date));
  const done = list.filter((b) => b.status !== "open").slice(0, 40);
  const acc = (accounts ?? []).filter((a) => GROUP[a.detail]);
  const paying = (accounts ?? []).filter((a) => ["bank", "cash", "credit_card"].includes(a.detail));
  const owed = open.reduce((s, b) => s + Number(b.total) - Number(b.paid), 0);
  const unbilled = acc.find((a) => a.system_key === "received_unbilled")?.id;

  return (
    <>
      <div className="head">
        <div>
          <h1>Bills</h1>
          <p className="lede">
            {open.length ? `${money(owed)} owed to vendors on ${open.length} bill${open.length === 1 ? "" : "s"}.` : "Nothing owed to vendors."} Stock that came in on a purchase order is
            billed against &ldquo;Stock received, not yet billed&rdquo;, so it&apos;s never counted twice.
          </p>
        </div>
      </div>
      <BooksNav base={base} here="/bills" />
      <div className="cols">
        <div>
          <section className="section">
            <div className="section-head">
              <h2>To pay</h2>
            </div>
            {open.length ? (
              <ul className="bills">
                {open.map((b) => {
                  const due = b.due_on ?? b.bill_date;
                  const late = daysBetween(due, today);
                  const left = Number(b.total) - Number(b.paid);
                  return (
                    <li key={b.id} id={`bill-${b.id}`}>
                      <div className="bill-top">
                        <span>
                          <strong>{b.vendor || "Vendor"}</strong>
                          <span className="small quiet" style={{ display: "block" }}>
                            Bill {b.number}
                            {b.ref ? `, their ${b.ref}` : ""}, dated {shortDate(b.bill_date)}. {b.lines.map((l) => l.account?.name).filter(Boolean).join(", ")}
                          </span>
                        </span>
                        <span className="num">
                          <strong>{money(left)}</strong>
                          <span className={`small ${late > 0 ? "error-text" : "quiet"}`} style={{ display: "block" }}>
                            {late > 0 ? `${late} day${late === 1 ? "" : "s"} late` : late === 0 ? "Due today" : `Due ${shortDate(due)}`}
                          </span>
                        </span>
                      </div>
                      <details className="fold">
                        <summary>Pay it</summary>
                        <ActionForm action={payBill.bind(null, ws.slug, b.id)}>
                          <div className="grid-3">
                            <label className="field">
                              Amount
                              <input name="amount" inputMode="decimal" defaultValue={left.toFixed(2)} required />
                            </label>
                            <label className="field">
                              Paid on
                              <input type="date" name="paid_on" defaultValue={today} required />
                            </label>
                            <label className="field">
                              How
                              <select name="method" defaultValue="ach">
                                <option value="ach">Bank transfer</option>
                                <option value="check">Check</option>
                                <option value="card">Card</option>
                                <option value="cash">Cash</option>
                                <option value="other">Other</option>
                              </select>
                            </label>
                          </div>
                          <div className="grid-2">
                            <label className="field">
                              From
                              <select name="paid_from" defaultValue={paying.find((a) => a.system_key === "checking")?.id}>
                                {paying.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="field">
                              Check number or note
                              <input name="ref" maxLength={60} />
                            </label>
                          </div>
                          <div className="form-foot">
                            <Submit>Record the payment</Submit>
                            {Number(b.paid) === 0 ? (
                              <ActionButton className="btn ghost small" action={voidBill.bind(null, ws.slug, b.id)} confirm="Void this bill? It comes out of what's owed." busy="Voiding">
                                Void the bill
                              </ActionButton>
                            ) : null}
                          </div>
                        </ActionForm>
                      </details>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="empty">No open bills.</p>
            )}
          </section>
          {done.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Paid and voided</h2>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <tbody>
                    {done.map((b) => (
                      <tr key={b.id} id={`bill-${b.id}`}>
                        <td style={{ whiteSpace: "nowrap" }}>{shortDate(b.bill_date)}</td>
                        <td>
                          {b.vendor}
                          <span className="small quiet" style={{ display: "block" }}>
                            Bill {b.number}
                            {b.status === "void" ? ", voided" : b.payments.length ? `, paid ${shortDate(b.payments[b.payments.length - 1].paid_on)}` : ""}
                          </span>
                        </td>
                        <td className="num">{money(b.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </div>
        <section className="section panel">
          <div className="section-head">
            <h2>Enter a bill</h2>
          </div>
          <BillForm
            slug={ws.slug}
            today={today}
            suppliers={(suppliers ?? []).map((s) => ({ id: s.id, name: s.name }))}
            accounts={acc.map((a) => ({ id: a.id, name: a.system_key === "received_unbilled" ? "Stock on a purchase order" : a.name, group: GROUP[a.detail] }))}
            defaultAccount={unbilled}
          />
        </section>
      </div>
    </>
  );
}
