import type { Metadata } from "next";
import Link from "next/link";
import { newInvoice, quickSale } from "@/lib/act/billing";
import { MONEY } from "@/lib/act/run";
import { InvoiceTag } from "@/components/bits";
import { ActionForm, Submit } from "@/components/forms";
import { dayBounds, fullName, money, moneyRound, shortDate } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Billing" };

const VIEWS = [
  { key: "open", label: "Open" },
  { key: "paid", label: "Paid" },
  { key: "estimates", label: "Estimates" },
  { key: "all", label: "Everything" },
] as const;

export default async function Billing({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ show?: string }> }) {
  const { ws: slug } = await params;
  const { show = "open" } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, MONEY);
  const { supabase, ws, base, words, today } = ctx;
  const monthStart = dayBounds(`${today.slice(0, 8)}01`, ws.timezone).start.toISOString();

  let q = supabase
    .from("invoices")
    .select("id, number, kind, status, total, paid, issued_on, due_on, change_order, contact:contacts(id, first_name, last_name), job:jobs(id, title)")
    .eq("workspace_id", ws.id)
    .order("issued_on", { ascending: false })
    .order("number", { ascending: false })
    .limit(200);
  if (show === "open") q = q.eq("status", "open").neq("kind", "estimate");
  else if (show === "paid") q = q.eq("status", "paid");
  else if (show === "estimates") q = q.eq("kind", "estimate");

  const [{ data: invoices }, { data: openAll }, { data: paidMonth }, { data: people }, { data: items }] = await Promise.all([
    q,
    supabase.from("invoices").select("total, paid, due_on").eq("workspace_id", ws.id).eq("status", "open").neq("kind", "estimate"),
    supabase.from("payments").select("amount").eq("workspace_id", ws.id).not("method", "in", "(write_off,gift_card)").gte("received_at", monthStart),
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("first_name").limit(1000),
    supabase.from("items").select("id, name, price, on_hand, unit").eq("workspace_id", ws.id).eq("sellable", true).eq("active", true).order("name"),
  ]);
  const owed = (openAll ?? []).reduce((s, i) => s + Number(i.total) - Number(i.paid), 0);
  const late = (openAll ?? []).filter((i) => i.due_on && i.due_on < today);
  const lateTotal = late.reduce((s, i) => s + Number(i.total) - Number(i.paid), 0);
  const collected = (paidMonth ?? []).reduce((s, p) => s + Number(p.amount), 0);
  const list = invoices ?? [];

  return (
    <>
      <div className="head">
        <div>
          <h1>{words.billing}</h1>
          <p className="lede">
            {moneyRound(owed)} is owed to you{late.length ? `, ${moneyRound(lateTotal)} of it late` : ""}. {moneyRound(collected)} has come in this month.
          </p>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Owed</dt>
          <dd>{money(owed)}</dd>
        </div>
        <div>
          <dt>Late</dt>
          <dd>{money(lateTotal)}</dd>
        </div>
        <div>
          <dt>Collected this month</dt>
          <dd>{money(collected)}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <nav className="actions" aria-label="Show" style={{ marginBottom: 12 }}>
            {VIEWS.map((v) => (
              <Link key={v.key} href={`${base}/billing?show=${v.key}`} className={`btn small ${show === v.key ? "" : "ghost"}`} aria-current={show === v.key ? "page" : undefined}>
                {v.label}
              </Link>
            ))}
          </nav>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Number</th>
                  <th>For</th>
                  <th>Date</th>
                  <th className="num">Total</th>
                  <th className="num">Still owed</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((i) => {
                  const due = Number(i.total) - Number(i.paid);
                  return (
                    <tr key={i.id}>
                      <td>
                        <Link href={`${base}/billing/${i.id}`}>
                          {i.change_order ? "Change order" : i.kind === "estimate" ? "Estimate" : i.kind === "sale" ? "Sale" : "Invoice"} {i.number}
                        </Link>
                      </td>
                      <td>
                        {fullName(i.contact) || <span className="quiet">Walk-in</span>}
                        {i.job ? <span className="quiet small"> for {i.job.title}</span> : null}
                      </td>
                      <td className="num" style={{ textAlign: "left" }}>
                        {shortDate(i.issued_on)}
                      </td>
                      <td className="num">{money(i.total)}</td>
                      <td className="num">{i.status === "open" && i.kind !== "estimate" ? money(due) : ""}</td>
                      <td className="num">
                        <InvoiceTag status={i.status} kind={i.kind} overdue={!!i.due_on && i.due_on < today && i.status === "open"} />
                      </td>
                    </tr>
                  );
                })}
                {!list.length ? (
                  <tr>
                    <td colSpan={6} className="quiet">
                      {show === "open" ? "Nothing open. Everyone's paid up." : "Nothing here yet."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Start one</h2>
            </div>
            <ActionForm action={newInvoice.bind(null, slug)}>
              <label className="field">
                What
                <select name="kind" defaultValue={has(ws.industry, "jobs") ? "estimate" : "invoice"}>
                  <option value="invoice">Invoice</option>
                  <option value="estimate">Estimate</option>
                </select>
              </label>
              <label className="field">
                For
                <select name="contact_id" required defaultValue="">
                  <option value="" disabled>
                    Choose…
                  </option>
                  {(people ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {fullName(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Due
                <input type="date" name="due_on" />
              </label>
              <div className="form-foot">
                <Submit busy="Starting…">Start and add lines</Submit>
              </div>
            </ActionForm>
          </section>

          {items?.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Sell off the shelf</h2>
              </div>
              <ActionForm action={quickSale.bind(null, slug)}>
                {[0, 1, 2].map((n) => (
                  <div className="grid-2" key={n} style={{ gridTemplateColumns: "minmax(0,1fr) 80px" }}>
                    <label className="field">
                      <span className={n ? "sr-only" : undefined}>Item</span>
                      <select name="item_id" defaultValue="" required={n === 0}>
                        <option value="">{n ? "Another item (optional)" : "Choose…"}</option>
                        {items.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.name}, {money(it.price)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span className={n ? "sr-only" : undefined}>How many</span>
                      <input name="qty" type="number" min={0} step={1} defaultValue={n ? 0 : 1} />
                    </label>
                  </div>
                ))}
                <label className="field">
                  Paid by
                  <select name="method" defaultValue="card">
                    <option value="card">Card</option>
                    <option value="cash">Cash</option>
                  </select>
                </label>
                <div className="form-foot">
                  <Submit busy="Ringing up…">Ring it up</Submit>
                </div>
              </ActionForm>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
