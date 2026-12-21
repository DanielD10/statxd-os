import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { acceptEstimate, addLine, recordPayment, removeLine, setInvoiceStatus } from "@/lib/act/billing";
import { MONEY } from "@/lib/act/run";
import { InvoiceTag } from "@/components/bits";
import { textPayLink } from "@/lib/act/collections";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { dateYear, fullName, money, qty, when } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Invoice" };

const KIND_LABEL: Record<string, string> = { invoice: "Invoice", estimate: "Estimate", sale: "Sale" };

export default async function InvoicePage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, MONEY);
  const { supabase, ws, base, today, words } = ctx;
  const { data: inv } = await supabase
    .from("invoices")
    .select("*, contact:contacts(id, first_name, last_name, phone, email), job:jobs(id, title, number)")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (!inv) notFound();
  const [{ data: lines }, { data: payments }, { data: items }] = await Promise.all([
    supabase.from("invoice_lines").select("*").eq("invoice_id", id).order("id"),
    supabase.from("payments").select("*").eq("invoice_id", id).order("received_at"),
    supabase.from("items").select("id, name, price, cost, unit, sellable").eq("workspace_id", ws.id).eq("active", true).order("name"),
  ]);
  const editable = inv.status === "open" || inv.status === "draft";
  const owed = Number(inv.total) - Number(inv.paid);
  const isEstimate = inv.kind === "estimate";
  const overdue = !!inv.due_on && inv.due_on < today && inv.status === "open" && !isEstimate;

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/billing${isEstimate ? "?show=estimates" : ""}`}>
            {words.billing}
          </Link>
          <h1>
            {KIND_LABEL[inv.kind]} {inv.number}
          </h1>
          <p className="lede">
            {inv.contact ? (
              <>
                For <Link href={`${base}/people/${inv.contact.id}`}>{fullName(inv.contact)}</Link>
              </>
            ) : (
              "Walk-in"
            )}
            {inv.job ? (
              <>
                {", "}
                <Link href={`${base}/jobs/${inv.job.id}`}>{inv.job.title}</Link>
              </>
            ) : null}
            . Dated {dateYear(inv.issued_on)}
            {inv.due_on && !isEstimate ? `, due ${dateYear(inv.due_on)}` : ""}.{" "}
            <InvoiceTag status={inv.status} kind={inv.kind} overdue={overdue} />
          </p>
        </div>
        <div className="actions">
          {isEstimate && inv.status === "open" ? (
            <>
              <ActionButton action={acceptEstimate.bind(null, slug, id)} className="btn" busy="Making the invoice…">
                Accept and invoice
              </ActionButton>
              <ActionButton action={setInvoiceStatus.bind(null, slug, id, "declined")} className="btn ghost">
                Declined
              </ActionButton>
            </>
          ) : null}
          {!isEstimate && inv.status === "open" && Number(inv.paid) === 0 ? (
            <ActionButton action={setInvoiceStatus.bind(null, slug, id, "void")} className="btn danger" confirm="Void this invoice? It stays on file, marked void.">
              Void
            </ActionButton>
          ) : null}
          {inv.status === "void" || inv.status === "declined" ? (
            <ActionButton action={setInvoiceStatus.bind(null, slug, id, "open")} className="btn ghost">
              Reopen
            </ActionButton>
          ) : null}
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Description</th>
                  <th className="num">Qty</th>
                  <th className="num">Price</th>
                  <th className="num">Amount</th>
                  {editable ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {(lines ?? []).map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.description}
                      {l.taxable ? <span className="quiet small"> (taxed)</span> : null}
                    </td>
                    <td className="num">{qty(l.qty)}</td>
                    <td className="num">{money(l.unit_price)}</td>
                    <td className="num">{money(Number(l.qty) * Number(l.unit_price))}</td>
                    {editable ? (
                      <td className="num">
                        <ActionButton action={removeLine.bind(null, slug, l.id)} className="linkish small">
                          Remove
                        </ActionButton>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {!lines?.length ? (
                  <tr>
                    <td colSpan={5} className="quiet">
                      No lines yet. Add the first one.
                    </td>
                  </tr>
                ) : null}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>Subtotal</td>
                  <td className="num">{money(inv.subtotal)}</td>
                  {editable ? <td /> : null}
                </tr>
                {Number(inv.tax) > 0 ? (
                  <tr>
                    <td colSpan={3}>Sales tax at {(Number(inv.tax_rate) * 100).toFixed(2).replace(/\.?0+$/, "")}%</td>
                    <td className="num">{money(inv.tax)}</td>
                    {editable ? <td /> : null}
                  </tr>
                ) : null}
                <tr>
                  <td colSpan={3}>Total</td>
                  <td className="num">{money(inv.total)}</td>
                  {editable ? <td /> : null}
                </tr>
                {Number(inv.paid) > 0 ? (
                  <tr>
                    <td colSpan={3}>Paid</td>
                    <td className="num">{money(inv.paid)}</td>
                    {editable ? <td /> : null}
                  </tr>
                ) : null}
                {!isEstimate && inv.status === "open" ? (
                  <tr>
                    <td colSpan={3}>{overdue ? <span className="mark">Still owed</span> : "Still owed"}</td>
                    <td className="num">{money(owed)}</td>
                    {editable ? <td /> : null}
                  </tr>
                ) : null}
              </tfoot>
            </table>
          </div>

          {editable ? (
            <section className="section">
              <div className="section-head">
                <h2>Add a line</h2>
              </div>
              <ActionForm action={addLine.bind(null, slug, id)}>
                <div className="grid-2">
                  <label className="field">
                    From inventory
                    <select name="item_id" defaultValue="">
                      <option value="">Nothing, I&apos;ll describe it</option>
                      {(items ?? []).map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.name}, {money(it.price ?? it.cost)} per {it.unit}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Kind
                    <select name="kind" defaultValue={has(ws.industry, "jobs") ? "labor" : "service"}>
                      <option value="service">Service</option>
                      <option value="labor">Labor</option>
                      <option value="material">Material</option>
                      <option value="item">Item</option>
                      <option value="fee">Fee</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  Description
                  <input name="description" maxLength={200} placeholder="Leave blank to use the item's name" />
                </label>
                <div className="grid-3">
                  <label className="field">
                    Qty
                    <input name="qty" type="number" min="0.001" step="any" defaultValue={1} required />
                  </label>
                  <label className="field">
                    Price
                    <input name="unit_price" type="number" step="0.01" min="0" placeholder="Item price" />
                  </label>
                  <label className="check" style={{ alignSelf: "end", paddingBottom: 9 }}>
                    <input type="checkbox" name="taxable" /> Taxed
                  </label>
                </div>
                <div className="form-foot">
                  <Submit busy="Adding…">Add line</Submit>
                </div>
              </ActionForm>
            </section>
          ) : null}
        </div>

        <aside>
          {!isEstimate ? (
            <section className="section">
              <div className="section-head">
                <h2>Payments</h2>
              </div>
              <ul className="lines">
                {(payments ?? []).map((p) => (
                  <li key={p.id}>
                    <span>
                      {p.method === "write_off" ? "Written off" : p.ref ? "Paid online" : p.method[0].toUpperCase() + p.method.slice(1)}
                      <span className="sub">
                        {when(p.received_at, ws.timezone)}
                        {p.method === "write_off" && p.note ? `. ${p.note}` : ""}
                      </span>
                    </span>
                    <span className="end">{money(p.amount)}</span>
                  </li>
                ))}
                {!payments?.length ? <li className="quiet">No payments yet.</li> : null}
              </ul>
              {inv.status === "open" && owed > 0 ? (
                <ActionForm action={recordPayment.bind(null, slug, id)} className="form" reset={false}>
                  <div className="grid-2">
                    <label className="field">
                      Amount
                      <input name="amount" type="number" step="0.01" min="0.01" defaultValue={owed.toFixed(2)} required />
                    </label>
                    <label className="field">
                      Paid by
                      <select name="method" defaultValue="card">
                        <option value="card">Card</option>
                        <option value="cash">Cash</option>
                        <option value="check">Check</option>
                        {ws.industry === "clinic" ? <option value="insurance">Insurance</option> : null}
                        <option value="other">Other</option>
                      </select>
                    </label>
                  </div>
                  <div className="form-foot">
                    <Submit busy="Recording…">Record payment</Submit>
                  </div>
                </ActionForm>
              ) : null}
            </section>
          ) : (
            <section className="section">
              <div className="section-head">
                <h2>What happens next</h2>
              </div>
              <p className="quiet">When the client says yes, accept it. The estimate becomes an invoice line for line, and it shows on the job.</p>
            </section>
          )}
          {inv.contact && !isEstimate && inv.status === "open" && owed > 0 ? (
            <section className="section">
              <div className="section-head">
                <h2>Get it paid</h2>
              </div>
              <p className="small" style={{ marginTop: 0 }}>
                {fullName(inv.contact)} has one pay link for everything they owe. Text it, print a statement with it, or see their reminders and history.
              </p>
              <div className="actions">
                {inv.contact.phone ? (
                  <ActionButton action={textPayLink.bind(null, slug, inv.contact.id)} className="btn small" busy="Texting…">
                    Text the pay link
                  </ActionButton>
                ) : null}
                <Link className="btn ghost small" href={`${base}/collections/${inv.contact.id}`}>
                  Their account
                </Link>
              </div>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
