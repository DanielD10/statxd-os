import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addLine, removeLine, saveTicket, ticketAction } from "@/lib/act/oil";
import { TicketTag } from "@/components/bits";
import { CustomInputs } from "@/components/custom-fields";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { PrintButton } from "@/components/print";
import { money } from "@/lib/format";
import { showCustom, unitFor, type CustomField } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Field ticket" };

const long = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
const qty = (n: number) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });

export default async function Ticket({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, role } = ctx;
  const { data: t } = await supabase.from("field_tickets").select("*, contact:contacts(first_name, last_name, phone, email)").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!t) notFound();
  const [{ data: lines }, { data: staff }, { data: units }, { data: items }, { data: customers }, { data: cf }] = await Promise.all([
    supabase.from("field_ticket_lines").select("*").eq("ticket_id", t.id).order("kind").order("description"),
    supabase.from("staff").select("id, name, title").eq("workspace_id", ws.id).eq("active", true).order("name"),
    supabase.from("equipment").select("id, name, unit_number, rate_hour, rate_day, status").eq("workspace_id", ws.id).neq("status", "retired").order("name"),
    supabase.from("items").select("id, name, unit, price, on_hand").eq("workspace_id", ws.id).eq("active", true).order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("first_name").limit(500),
    supabase.from("custom_fields").select("id, entity, key, label, kind, unit, options").eq("workspace_id", ws.id).eq("entity", "field_tickets").eq("active", true).order("position"),
  ]);
  const draft = t.status === "draft";
  const fields = (cf ?? []) as CustomField[];
  const values = (t.custom as Record<string, unknown>) ?? {};
  const who = t.contact ? `${t.contact.first_name} ${t.contact.last_name}`.trim() : null;
  const KIND: Record<string, string> = { labor: "Crew", equipment: "Equipment", material: "Materials", other: "Other charges" };
  const billing = ["owner", "manager", "billing"].includes(role);

  const writing = await writingSetup(ctx, [t.lease_name, t.well_name, ...(customers ?? []).map((x) => `${x.first_name} ${x.last_name}`)]);
  return (
    <>
      <div className="head no-print">
        <div>
          <p className="small quiet">
            <Link href={`${base}/tickets`}>Field tickets</Link>
          </p>
          <h1>Ticket {t.number}</h1>
          <p className="lede">
            {who ?? "No customer picked yet"}. <TicketTag status={t.status} />
          </p>
        </div>
        <nav className="actions" aria-label="This ticket">
          {t.status === "signed" && billing ? (
            <ActionButton action={ticketAction.bind(null, slug, t.id, "invoice", undefined)} className="btn small" busy="Invoicing…">
              Make the invoice
            </ActionButton>
          ) : null}
          {t.invoice_id ? (
            <Link href={`${base}/billing/${t.invoice_id}`} className="btn ghost small">
              Open the invoice
            </Link>
          ) : null}
          <PrintButton label="Print" className="btn ghost small" />
          {(draft || t.status === "signed") && (role === "owner" || role === "manager") ? (
            <ActionButton action={ticketAction.bind(null, slug, t.id, "void", undefined)} className="btn ghost small" confirm="Void this ticket? Equipment hours and materials are put back.">
              Void
            </ActionButton>
          ) : null}
        </nav>
      </div>

      <article className="ticket">
        <header>
          <div>
            <strong>{ws.name}</strong>
            <span>{ws.address}</span>
            {ws.phone ? <span>{ws.phone.replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3")}</span> : null}
          </div>
          <div className="ticket-no">
            <strong>Field ticket {t.number}</strong>
            <span>{long(t.work_on)}</span>
          </div>
        </header>
        <dl className="ticket-facts">
          <div>
            <dt>Customer</dt>
            <dd>{who ?? ""}</dd>
          </div>
          <div>
            <dt>Lease</dt>
            <dd>{t.lease_name}</dd>
          </div>
          <div>
            <dt>Well</dt>
            <dd>{t.well_name}</dd>
          </div>
          <div>
            <dt>PO</dt>
            <dd>{t.po_number}</dd>
          </div>
          <div>
            <dt>AFE</dt>
            <dd>{t.afe}</dd>
          </div>
          {fields.map((f) => (
            <div key={f.id}>
              <dt>{f.label}</dt>
              <dd>{showCustom(f, values[f.key])}</dd>
            </div>
          ))}
        </dl>
        {t.description ? <p className="ticket-work">{t.description}</p> : null}
        <table className="stub-table">
          <thead>
            <tr>
              <th>Work</th>
              <th className="num">Quantity</th>
              <th className="num">Rate</th>
              <th className="num">Amount</th>
              {draft ? <th className="no-print" /> : null}
            </tr>
          </thead>
          <tbody>
            {["labor", "equipment", "material", "other"].map((k) => {
              const ls = (lines ?? []).filter((l) => l.kind === k);
              if (!ls.length) return null;
              return [
                <tr key={k} className="ticket-group">
                  <td colSpan={draft ? 5 : 4}>{KIND[k]}</td>
                </tr>,
                ...ls.map((l) => (
                  <tr key={l.id}>
                    <td>{l.description}</td>
                    <td className="num">
                      {qty(l.qty)} {unitFor(l.unit, l.qty)}
                    </td>
                    <td className="num">{money(l.rate)}</td>
                    <td className="num">{money(l.amount)}</td>
                    {draft ? (
                      <td className="num no-print">
                        <ActionButton action={removeLine.bind(null, slug, l.id)} className="linkish small">
                          Take off
                        </ActionButton>
                      </td>
                    ) : null}
                  </tr>
                )),
              ];
            })}
            <tr className="total">
              <td colSpan={3}>Total, before tax</td>
              <td className="num">{money(t.subtotal)}</td>
              {draft ? <td className="no-print" /> : null}
            </tr>
          </tbody>
        </table>
        <div className="ticket-sign">
          {t.signed_name ? (
            <p>
              Signed on location by <strong>{t.signed_name}</strong>,{" "}
              {new Date(t.signed_at!).toLocaleString("en-US", { timeZone: ws.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.
            </p>
          ) : (
            <p className="quiet">Not signed yet.</p>
          )}
        </div>
      </article>

      {draft ? (
        <div className="cols even no-print" style={{ marginTop: 24 }}>
          <section className="section">
            <div className="section-head">
              <h2>Add to the ticket</h2>
            </div>
            <ActionForm action={addLine.bind(null, slug, t.id)} className="form">
              <input type="hidden" name="kind" value="labor" />
              <div className="grid-3">
                <label className="field">
                  Crew member
                  <select name="staff_id" required defaultValue="">
                    <option value="" disabled>
                      Who worked
                    </option>
                    {(staff ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}, {s.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Hours
                  <input name="qty" inputMode="decimal" required />
                </label>
                <label className="field">
                  Billed at, $ an hour
                  <input name="rate" inputMode="decimal" required />
                </label>
              </div>
              <Submit className="btn ghost small">Add crew hours</Submit>
            </ActionForm>
            <ActionForm action={addLine.bind(null, slug, t.id)} className="form">
              <input type="hidden" name="kind" value="equipment" />
              <div className="grid-3">
                <label className="field">
                  Unit
                  <select name="equipment_id" required defaultValue="">
                    <option value="" disabled>
                      Which unit
                    </option>
                    {(units ?? []).map((u) => (
                      <option key={u.id} value={u.id} disabled={u.status === "down"}>
                        {u.name}
                        {u.status === "down" ? " (down)" : Number(u.rate_hour) ? `, ${money(u.rate_hour)}/hr` : Number(u.rate_day) ? `, ${money(u.rate_day)}/day` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  How long
                  <input name="qty" inputMode="decimal" required />
                </label>
                <label className="field">
                  Counted in
                  <select name="unit" defaultValue="hr">
                    <option value="hr">Hours</option>
                    <option value="day">Days</option>
                  </select>
                </label>
              </div>
              <Submit className="btn ghost small">Add equipment</Submit>
            </ActionForm>
            <ActionForm action={addLine.bind(null, slug, t.id)} className="form">
              <input type="hidden" name="kind" value="material" />
              <div className="grid-3">
                <label className="field">
                  Material
                  <select name="item_id" required defaultValue="">
                    <option value="" disabled>
                      From the shelf
                    </option>
                    {(items ?? []).map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name} ({Number(i.on_hand)} {i.unit} on hand)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  How many
                  <input name="qty" inputMode="decimal" required />
                </label>
                <label className="field">
                  Price each
                  <input name="rate" inputMode="decimal" />
                  <span className="hint">Blank uses the item&rsquo;s price</span>
                </label>
              </div>
              <Submit className="btn ghost small">Add materials</Submit>
            </ActionForm>
            <ActionForm action={addLine.bind(null, slug, t.id)} className="form">
              <input type="hidden" name="kind" value="other" />
              <div className="grid-3">
                <label className="field">
                  Other charge
                  <input name="description" required />
                </label>
                <label className="field">
                  Quantity
                  <input name="qty" inputMode="decimal" defaultValue="1" required />
                </label>
                <label className="field">
                  Price
                  <input name="rate" inputMode="decimal" required />
                </label>
              </div>
              <input type="hidden" name="unit" value="job" />
              <Submit className="btn ghost small">Add charge</Submit>
            </ActionForm>
          </section>

          <div>
            <section className="section">
              <div className="section-head">
                <h2>Sign on location</h2>
              </div>
              <p className="small quiet" style={{ marginBottom: 10 }}>
                Hand the phone to the company man. Once signed, the ticket can&rsquo;t change; void it and write another if it&rsquo;s wrong.
              </p>
              <ActionForm action={ticketAction.bind(null, slug, t.id, "sign")} className="form inline" confirm="Sign this ticket as it reads now?">
                <label className="field">
                  Name of the person signing
                  <input name="name" required autoComplete="off" />
                </label>
                <Submit busy="Signing…">Sign ticket</Submit>
              </ActionForm>
            </section>
            <section className="section">
              <div className="section-head">
                <h2>The ticket</h2>
              </div>
              <ActionForm action={saveTicket.bind(null, slug, t.id)} reset={false}>
                <label className="field">
                  Bill to
                  <select name="contact_id" defaultValue={t.contact_id ?? ""}>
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
                    <input name="lease_name" defaultValue={t.lease_name} />
                  </label>
                  <label className="field">
                    Well
                    <input name="well_name" defaultValue={t.well_name} />
                  </label>
                  <label className="field">
                    Worked on
                    <input type="date" name="work_on" defaultValue={t.work_on} max={today} />
                  </label>
                  <label className="field">
                    PO number
                    <input name="po_number" defaultValue={t.po_number} />
                  </label>
                  <label className="field">
                    AFE
                    <input name="afe" defaultValue={t.afe} />
                  </label>
                </div>
                <Writing setup={writing}>
                  <WritingArea name="description" label="Work done" defaultValue={t.description} maxLength={1000} />
                </Writing>
                <CustomInputs fields={fields} values={values} />
                <div className="form-foot">
                  <Submit className="btn ghost">Save</Submit>
                </div>
              </ActionForm>
            </section>
          </div>
        </div>
      ) : null}
    </>
  );
}
