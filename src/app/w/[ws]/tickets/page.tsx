import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { newTicket } from "@/lib/act/oil";
import { TicketTag } from "@/components/bits";
import { CustomInputs } from "@/components/custom-fields";
import { ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { addDays, money, plural } from "@/lib/format";
import { has } from "@/lib/industry";
import type { CustomField, FieldReport } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Field tickets" };

const md = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

export default async function Tickets({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ s?: string }> }) {
  const { ws: slug } = await params;
  const { s } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (!has(ws.industry, "field")) redirect(base);
  const show = ["draft", "signed", "invoiced", "void"].includes(s ?? "") ? s! : null;
  let query = supabase
    .from("field_tickets")
    .select("id, number, work_on, lease_name, well_name, description, status, subtotal, signed_name, contact:contacts(first_name, last_name)")
    .eq("workspace_id", ws.id)
    .order("work_on", { ascending: false })
    .order("number", { ascending: false })
    .limit(80);
  if (show) query = query.eq("status", show);
  const [{ data: tickets }, { data: customers }, { data: rep }, { data: cf }] = await Promise.all([
    query,
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("first_name").limit(500),
    supabase.rpc("field_report", { p_ws: ws.id, p_from: addDays(today, -29), p_to: today }),
    supabase.from("custom_fields").select("id, entity, key, label, kind, unit, options").eq("workspace_id", ws.id).eq("entity", "field_tickets").eq("active", true).order("position"),
  ]);
  const f = rep as unknown as FieldReport | null;
  const FILTERS = [
    { k: null, label: "All" },
    { k: "draft", label: "Drafts" },
    { k: "signed", label: "Signed, not billed" },
    { k: "invoiced", label: "Invoiced" },
  ];

  const writing = await writingSetup(ctx, [...(customers ?? []).map((x) => `${x.first_name} ${x.last_name}`)]);
  return (
    <>
      <div className="head">
        <div>
          <h1>Field tickets</h1>
          <p className="lede">
            The crew writes the ticket on location, the company man signs it, and the office turns it into an invoice. Equipment hours and materials go on the books when it&rsquo;s
            signed.
          </p>
        </div>
      </div>
      {f ? (
        <dl className="figures">
          <div>
            <dt>Billed, last 30 days</dt>
            <dd>{money(f.billed)}</dd>
            <span className="delta">{plural(f.tickets, "ticket")}</span>
          </div>
          <div>
            <dt>Signed, not billed</dt>
            <dd className={f.unbilled.count ? "wait-text" : undefined}>{money(f.unbilled.amount)}</dd>
            <span className="delta">{plural(f.unbilled.count, "ticket")}</span>
          </div>
          <div>
            <dt>Drafts</dt>
            <dd>{f.drafts}</dd>
            <span className="delta">waiting on a signature</span>
          </div>
        </dl>
      ) : null}

      <div className="cols">
        <section className="section" style={{ minWidth: 0 }}>
          <div className="section-head">
            <h2>Tickets</h2>
          </div>
          <nav className="actions" aria-label="Show" style={{ marginBottom: 10 }}>
            {FILTERS.map((x) => (
              <Link key={x.label} href={`${base}/tickets${x.k ? `?s=${x.k}` : ""}`} className={`btn small ${show === x.k ? "" : "ghost"}`} aria-current={show === x.k ? "page" : undefined}>
                {x.label}
              </Link>
            ))}
          </nav>
          {tickets?.length ? (
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Customer</th>
                    <th>Status</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {tickets.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <Link href={`${base}/tickets/${t.id}`}>
                          No. {t.number}, {[t.lease_name, t.well_name].filter(Boolean).join(", ") || "no lease"}
                        </Link>
                        <div className="small quiet">
                          {md(t.work_on)}. {t.description}
                        </div>
                      </td>
                      <td>{t.contact ? `${t.contact.first_name} ${t.contact.last_name}`.trim() : <span className="quiet">Not picked</span>}</td>
                      <td>
                        <TicketTag status={t.status} />
                      </td>
                      <td className="num">{money(t.subtotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">No tickets here yet.</p>
          )}
        </section>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Start a ticket</h2>
            </div>
            <ActionForm action={newTicket.bind(null, slug)}>
              <label className="field">
                Bill to
                <select name="contact_id" defaultValue="">
                  <option value="">Pick later</option>
                  {(customers ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {`${c.first_name} ${c.last_name}`.trim()}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid-2">
                <label className="field">
                  Lease
                  <input name="lease_name" />
                </label>
                <label className="field">
                  Well
                  <input name="well_name" />
                </label>
                <label className="field">
                  Worked on
                  <input type="date" name="work_on" defaultValue={today} max={today} />
                </label>
                <label className="field">
                  PO number
                  <input name="po_number" />
                </label>
              </div>
              <Writing setup={writing}>
                <WritingArea name="description" label="Work done" maxLength={1000} placeholder="Try .pull or .swab and a space" />
              </Writing>
              <label className="field">
                AFE
                <input name="afe" />
                <span className="hint">The customer&rsquo;s authorization for expenditure, if they gave one</span>
              </label>
              <CustomInputs fields={(cf ?? []) as CustomField[]} />
              <div className="form-foot">
                <Submit>Start ticket</Submit>
              </div>
            </ActionForm>
          </section>
          {f?.customers.length ? (
            <section className="section">
              <div className="section-head">
                <h2>By customer, last 30 days</h2>
              </div>
              <ul className="lines">
                {f.customers.map((c) => (
                  <li key={c.name}>
                    <span>
                      {c.name}
                      <span className="sub">{plural(c.tickets, "ticket")}</span>
                    </span>
                    <span className="end">{money(c.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
