import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { acceptEstimate, addLine, recordPayment, removeLine, setInvoiceStatus } from "@/lib/act/billing";
import { MONEY } from "@/lib/act/run";
import { InvoiceTag } from "@/components/bits";
import { textPayLink } from "@/lib/act/collections";
import { sendEstimate } from "@/lib/act/forms";
import { chargeCardOnFile, readerCancel, readerCharge, readerPoll, readerRetry, readerTestCard } from "@/lib/act/cards";
import { ReaderCharge } from "@/components/reader-charge";
import { cardName } from "@/lib/card-text";
import { REQUEST_STATUS } from "@/lib/forms";
import { ScheduleEditor } from "@/components/schedule-editor";
import { DUE_LABEL } from "@/components/job-contract";
import { setSchedule } from "@/lib/act/jobs";
import { spendGiftCard } from "@/lib/act/desk";
import { stripeTestMode } from "@/lib/stripe";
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
  const [{ data: lines }, { data: payments }, { data: items }, { data: signing }] = await Promise.all([
    supabase.from("invoice_lines").select("*").eq("invoice_id", id).order("id"),
    supabase.from("payments").select("*").eq("invoice_id", id).order("received_at"),
    supabase.from("items").select("id, name, price, cost, unit, sellable").eq("workspace_id", ws.id).eq("active", true).order("name"),
    inv.kind === "estimate"
      ? supabase.from("form_requests").select("id, status, viewed_at, completed_at, signer_name, created_at, expires_at").eq("invoice_id", id).neq("status", "void").order("created_at", { ascending: false }).limit(1)
      : Promise.resolve({ data: null }),
  ]);
  const signReq = signing?.[0] ?? null;
  // An estimate's payment schedule; a change order's place in the contract.
  const [{ data: parts }, { data: agreedRows }] =
    inv.kind === "estimate"
      ? await Promise.all([
          supabase.from("payment_milestones").select("id, position, title, due, percent, invoice_id").eq("estimate_id", id).order("position"),
          inv.change_order && inv.job_id
            ? supabase.from("invoices").select("total").eq("job_id", inv.job_id).eq("kind", "estimate").eq("status", "accepted").neq("id", id)
            : Promise.resolve({ data: null }),
        ])
      : [{ data: null }, { data: null }];
  const agreed = (agreedRows ?? []).reduce((s, r) => s + Number(r.total), 0);
  const takesCards = inv.kind !== "estimate" && inv.status === "open" && Number(inv.total) - Number(inv.paid) > 0;
  const [{ data: readers }, { data: card }] = takesCards
    ? await Promise.all([
        supabase.from("card_readers").select("id, label, simulated").eq("workspace_id", ws.id).eq("active", true).order("label"),
        inv.contact
          ? supabase.from("saved_cards").select("id, brand, last4, exp_month, exp_year, status").eq("contact_id", inv.contact.id).in("status", ["active", "failing"]).maybeSingle()
          : Promise.resolve({ data: null }),
      ])
    : [{ data: null }, { data: null }];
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
            {inv.change_order ? "Change order" : KIND_LABEL[inv.kind]} {inv.number}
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

          {isEstimate && !inv.change_order && (editable || parts?.length) ? (
            <section className="section" id="schedule">
              <div className="section-head">
                <h2>How it&rsquo;s paid</h2>
                <span className="aside">{editable ? "Part of what they sign" : "As agreed"}</span>
              </div>
              {editable ? (
                <ScheduleEditor
                  save={setSchedule.bind(null, slug, id)}
                  total={Number(inv.total)}
                  initial={(parts ?? []).map((p) => ({ title: p.title, due: p.due, percent: String(Number(p.percent)) }))}
                  retainage={Number(inv.retainage_pct)}
                />
              ) : (
                <>
                  <ol className="lines schedule-list">
                    {(parts ?? []).map((p) => (
                      <li key={p.id}>
                        <span>
                          {p.title}
                          <span className="sub">{DUE_LABEL[p.due]}</span>
                        </span>
                        <span className="end">
                          {Number(p.percent)}%{" "}
                          {p.invoice_id ? (
                            <Link className="small" href={`${base}/billing/${p.invoice_id}`}>
                              billed
                            </Link>
                          ) : (
                            <span className="small quiet">not billed yet</span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ol>
                  {Number(inv.retainage_pct) ? <p className="small quiet">{Number(inv.retainage_pct)}% of each part is held back as retainage until the end.</p> : null}
                  {inv.job ? (
                    <p className="small">
                      <Link href={`${base}/jobs/${inv.job.id}#contract`}>Bill the next part from the job</Link>
                    </p>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          {isEstimate && inv.change_order && inv.job ? (
            <p className="small change-note">
              A change order is billed in full when it&rsquo;s accepted. The contract is {money(agreed)} now
              {inv.status === "accepted" ? `, ${money(agreed)} with this change in it` : `; this makes it ${money(agreed + Number(inv.total))}`}.
            </p>
          ) : null}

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
                      {p.method === "write_off"
                        ? "Written off"
                        : p.method === "gift_card"
                          ? p.note || "Gift card"
                          : p.ref
                            ? p.note?.replace(/, more than the balance$/, "") || "Paid online"
                            : p.method[0].toUpperCase() + p.method.slice(1)}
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
              {has(ws.industry, "gifts") && inv.status === "open" && owed > 0.004 && !(lines ?? []).some((l) => l.kind === "gift_card") ? (
                <details className="fold" style={{ marginTop: 12 }}>
                  <summary>Pay with a gift card</summary>
                  <ActionForm action={spendGiftCard.bind(null, slug, id)} className="form tight">
                    <label className="field">
                      Code on the card
                      <input name="code" autoComplete="off" placeholder="ABCD-EFGH-JKMN" required />
                    </label>
                    <div className="form-foot">
                      <Submit className="btn small" busy="Applying…">
                        Use it
                      </Submit>
                    </div>
                  </ActionForm>
                </details>
              ) : null}
            </section>
          ) : (
            <section className="section">
              <div className="section-head">
                <h2>Get it signed</h2>
              </div>
              {signReq ? (
                <p className="small" style={{ marginTop: 0 }}>
                  <Link href={`${base}/forms/${signReq.id}`}>
                    {signReq.status === "completed"
                      ? `Signed by ${signReq.signer_name} ${when(signReq.completed_at!, ws.timezone)}`
                      : signReq.status === "declined"
                        ? `Declined ${when(signReq.completed_at ?? signReq.created_at, ws.timezone)}`
                        : signReq.status === "viewed"
                          ? `Sent for signature. They opened it ${when(signReq.viewed_at!, ws.timezone)}`
                          : `Sent for signature ${when(signReq.created_at, ws.timezone)}. Not opened yet`}
                  </Link>
                  {signReq.status === "completed" || signReq.status === "declined" ? null : <span className="quiet"> ({REQUEST_STATUS[signReq.status]})</span>}
                </p>
              ) : null}
              {inv.status === "open" && inv.contact && Number(inv.total) > 0 ? (
                <ActionForm action={sendEstimate.bind(null, slug, id)} className="form tight">
                  <p className="small quiet" style={{ margin: 0 }}>
                    {fullName(inv.contact)} reads it on their phone and signs to accept. Signing makes the invoice, line for line, and it shows on the job.
                  </p>
                  {inv.contact.phone ? (
                    <label className="check">
                      <input type="checkbox" name="text" value="yes" defaultChecked />
                      <span>Text them the link</span>
                    </label>
                  ) : null}
                  <div>
                    <Submit className="btn small" busy="Sending…">
                      {signReq && signReq.status !== "declined" ? "Send it again" : "Send it to sign"}
                    </Submit>
                  </div>
                </ActionForm>
              ) : inv.status === "open" ? (
                <p className="quiet">{inv.contact ? "Add lines first, then send it to sign." : "Pick who it's for, then send it to sign."} Or accept it here when they say yes in person.</p>
              ) : null}
            </section>
          )}
          {takesCards && (readers?.length || card) ? (
            <section className="section">
              <div className="section-head">
                <h2>Take a card</h2>
              </div>
              {readers?.length ? (
                <ReaderCharge
                  readers={readers}
                  owed={owed}
                  testMode={stripeTestMode()}
                  start={readerCharge.bind(null, slug, id)}
                  poll={readerPoll.bind(null, slug)}
                  cancel={readerCancel.bind(null, slug)}
                  retry={readerRetry.bind(null, slug)}
                  testCard={readerTestCard.bind(null, slug)}
                />
              ) : null}
              {card && inv.contact ? (
                <details className="fold card-on-file-fold" open={!readers?.length}>
                  <summary>Charge {cardName(card, false)} on file</summary>
                  <ActionForm action={chargeCardOnFile.bind(null, slug, inv.contact.id)} className="form tight">
                    {card.status === "failing" ? <p className="small bad-text">The last charge to this card was declined.</p> : null}
                    <div className="inline">
                      <label className="field">
                        Amount
                        <input name="amount" type="number" inputMode="decimal" step="0.01" min="0.50" defaultValue={owed.toFixed(2)} required />
                      </label>
                    </div>
                    <label className="check">
                      <input type="checkbox" name="ok" value="yes" required />
                      <span>{inv.contact.first_name} said yes to this charge</span>
                    </label>
                    <div>
                      <Submit className="btn small" busy="Charging…">
                        Charge the card
                      </Submit>
                    </div>
                  </ActionForm>
                </details>
              ) : null}
            </section>
          ) : null}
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
