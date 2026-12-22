import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { archivePerson, savePerson, sendMessage } from "@/lib/act/people";
import { portalLink, resetPortal, sendForm, textPortal } from "@/lib/act/forms";
import { LEADS } from "@/lib/act/run";
import { REQUEST_STATUS } from "@/lib/forms";
import { cardName } from "@/lib/card-text";
import { enroll } from "@/lib/act/wellness";
import { ApptTag, InvoiceTag } from "@/components/bits";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { CustomInputs } from "@/components/custom-fields";
import { PersonFields } from "@/components/person-fields";
import { customFields } from "@/lib/custom";
import { showCustom } from "@/lib/oil";
import { age, dateYear, fullName, money, phone, qty, shortDate, time, when } from "@/lib/format";
import { can, has } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Record" };

export default async function Person({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, words, today, role } = ctx;
  const { data: p } = await supabase.from("contacts").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!p) notFound();
  const own = await customFields(ctx, "contacts");

  const [{ data: appts }, { data: invoices }, { data: msgs }, { data: memberships }, { data: plans }, { data: checkins }, { data: orders }, { data: jobs }, { data: forms }, { data: templates }] = await Promise.all([
    supabase.from("appointments").select("id, starts_at, status, service:services(name), staff:staff(name)").eq("contact_id", id).order("starts_at", { ascending: false }).limit(12),
    supabase.from("invoices").select("id, number, kind, status, total, paid, issued_on, due_on").eq("contact_id", id).order("issued_on", { ascending: false }).limit(20),
    supabase.from("messages").select("id, direction, body, by_aide, created_at").eq("contact_id", id).order("created_at").limit(50),
    has(ws.industry, "members")
      ? supabase.from("memberships").select("id, status, started_on, renews_on, visits_left, plan:membership_plans(name, price, period)").eq("contact_id", id)
      : Promise.resolve({ data: null }),
    has(ws.industry, "members") ? supabase.from("membership_plans").select("id, name, price, period").eq("workspace_id", ws.id).eq("active", true).order("price") : Promise.resolve({ data: null }),
    ws.industry === "wellness" ? supabase.from("check_ins").select("id, at").eq("contact_id", id).order("at", { ascending: false }).limit(8) : Promise.resolve({ data: null }),
    ws.industry === "restaurant"
      ? supabase.from("orders").select("id, number, placed_at, total, status, order_lines(name, qty)").eq("contact_id", id).order("placed_at", { ascending: false }).limit(10)
      : Promise.resolve({ data: null }),
    has(ws.industry, "jobs") ? supabase.from("jobs").select("id, number, title, stage, value").eq("contact_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: null }),
    supabase.from("form_requests").select("id, title, status, expires_at, created_at").eq("contact_id", id).neq("status", "void").order("created_at", { ascending: false }).limit(12),
    supabase.from("form_templates").select("id, name").eq("workspace_id", ws.id).eq("active", true).order("name"),
  ]);
  const money_ = ["owner", "manager", "billing", "front_desk"].includes(role);
  const { data: card } = money_
    ? await supabase.from("saved_cards").select("brand, last4, exp_month, exp_year, autopay, status").eq("contact_id", id).in("status", ["active", "failing"]).maybeSingle()
    : { data: null };
  const nowIso = new Date().toISOString();

  const owed = (invoices ?? []).filter((i) => i.kind !== "estimate" && i.status === "open").reduce((s, i) => s + Number(i.total) - Number(i.paid), 0);
  const years = age(p.dob, today);
  const upcoming = (appts ?? []).filter((a) => a.starts_at > new Date().toISOString() && a.status === "booked").reverse();
  const past = (appts ?? []).filter((a) => !upcoming.includes(a));
  const canChart = ws.industry === "clinic" && ["owner", "provider", "front_desk", "billing"].includes(role);

  const writing = await writingSetup(ctx, [p.first_name, p.last_name]);
  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/people`}>
            {words.people}
          </Link>
          <h1>{fullName(p)}</h1>
          <p className="lede">
            {[years != null ? `${years} years old` : "", p.phone ? phone(p.phone) : "", p.lang === "es" ? "Prefers Spanish" : "", `${words.person[0].toUpperCase()}${words.person.slice(1)} since ${dateYear(p.created_at, ws.timezone)}`]
              .filter(Boolean)
              .join(". ")}
            .
          </p>
        </div>
        <div className="actions">
          {canChart ? (
            <Link className="btn" href={`${base}/people/${id}/chart`}>
              Open chart
            </Link>
          ) : null}
          {ws.industry !== "restaurant" ? (
            <Link className="btn ghost" href={`${base}/schedule`}>
              Book
            </Link>
          ) : null}
        </div>
      </div>

      {owed > 0 ? (
        <dl className="figures">
          <div>
            <dt>Owes</dt>
            <dd>{money(owed)}</dd>
          </div>
          {["owner", "manager", "billing", "front_desk"].includes(ctx.role) ? (
            <div>
              <dt>Collections</dt>
              <dd className="small" style={{ fontSize: 15, paddingTop: 6 }}>
                <Link href={`${base}/collections/${id}`}>Their account, pay link and history</Link>
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {has(ws.industry, "members") ? (
            <section className="section">
              <div className="section-head">
                <h2>{ws.industry === "salon" ? "Packages and memberships" : "Membership"}</h2>
              </div>
              <ul className="lines">
                {(memberships ?? []).map((m) => (
                  <li key={m.id}>
                    <span>
                      {m.plan?.name}
                      <span className="sub">
                        Since {shortDate(m.started_on)}
                        {m.renews_on ? `, renews ${shortDate(m.renews_on)}` : ""}
                        {m.visits_left != null ? `, ${m.visits_left} visits left` : ""}
                      </span>
                    </span>
                    <span className="end">
                      {m.status !== "active" ? (
                        <span className="tag off">{m.status}</span>
                      ) : m.renews_on && m.renews_on < today ? (
                        <span className="tag wait">renewal due</span>
                      ) : (
                        <span className="tag ok">active</span>
                      )}
                    </span>
                  </li>
                ))}
                {!memberships?.length ? <li className="quiet">{ws.industry === "salon" ? "No package or membership." : "No membership."}</li> : null}
              </ul>
              {plans?.length ? (
                <details className="drawer" style={{ marginTop: 12 }}>
                  <summary>{ws.industry === "salon" ? "Sell a package or membership" : "Start a membership"}</summary>
                  <ActionForm action={enroll.bind(null, slug, id)}>
                    <label className="field">
                      Plan
                      <select name="plan_id" required>
                        {plans.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {pl.name}, {money(pl.price)}
                            {pl.period === "month" ? " a month" : pl.period === "year" ? " a year" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="check">
                      <input type="checkbox" name="paid" defaultChecked /> Paid today
                    </label>
                    <div className="form-foot">
                      <Submit busy="Starting…">{ws.industry === "salon" ? "Sell it" : "Start membership"}</Submit>
                    </div>
                  </ActionForm>
                </details>
              ) : null}
              {checkins?.length ? (
                <p className="small quiet" style={{ marginTop: 10 }}>
                  Last in: {checkins.map((c) => when(c.at, ws.timezone)).join(", ")}
                </p>
              ) : null}
            </section>
          ) : null}

          {has(ws.industry, "jobs") ? (
            <section className="section">
              <div className="section-head">
                <h2>Jobs</h2>
              </div>
              <ul className="lines">
                {(jobs ?? []).map((j) => (
                  <li key={j.id}>
                    <Link href={`${base}/jobs/${j.id}`}>
                      #{j.number} {j.title}
                    </Link>
                    <span className="end">
                      {money(j.value)} <span className="tag">{j.stage.replace("_", " ")}</span>
                    </span>
                  </li>
                ))}
                {!jobs?.length ? <li className="quiet">No jobs yet.</li> : null}
              </ul>
            </section>
          ) : null}

          {ws.industry === "restaurant" ? (
            <section className="section">
              <div className="section-head">
                <h2>Orders</h2>
              </div>
              <ul className="lines">
                {(orders ?? []).map((o) => (
                  <li key={o.id}>
                    <span>
                      #{o.number}, {when(o.placed_at, ws.timezone)}
                      <span className="sub">{o.order_lines.map((l) => `${qty(l.qty)} ${l.name}`).join(", ")}</span>
                    </span>
                    <span className="end">{money(o.total)}</span>
                  </li>
                ))}
                {!orders?.length ? <li className="quiet">No orders on file. Orders link here when the name is chosen at the register.</li> : null}
              </ul>
            </section>
          ) : (
            <section className="section">
              <div className="section-head">
                <h2>Visits</h2>
              </div>
              <ul className="lines">
                {[...upcoming, ...past].map((a) => (
                  <li key={a.id}>
                    <span>
                      {a.service?.name ?? "Booking"}
                      <span className="sub">
                        {shortDate(a.starts_at, ws.timezone)} at {time(a.starts_at, ws.timezone)}, {a.staff?.name}
                      </span>
                    </span>
                    <span className="end">
                      <ApptTag status={a.status} />
                    </span>
                  </li>
                ))}
                {!appts?.length ? <li className="quiet">No visits yet.</li> : null}
              </ul>
            </section>
          )}

          <section className="section">
            <div className="section-head">
              <h2>{words.billing}</h2>
            </div>
            <ul className="lines">
              {(invoices ?? []).map((i) => (
                <li key={i.id}>
                  <span>
                    <Link href={`${base}/billing/${i.id}`}>
                      {i.kind === "estimate" ? "Estimate" : "Invoice"} {i.number}
                    </Link>
                    <span className="sub">{shortDate(i.issued_on)}</span>
                  </span>
                  <span className="end">
                    {money(i.total)} <InvoiceTag status={i.status} kind={i.kind} overdue={!!i.due_on && i.due_on < today && i.status === "open"} />
                  </span>
                </li>
              ))}
              {!invoices?.length ? <li className="quiet">Nothing billed yet.</li> : null}
            </ul>
          </section>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Messages</h2>
            </div>
            <ul className="lines">
              {(msgs ?? []).map((m) => (
                <li key={m.id}>
                  <span>
                    <span className="small quiet">
                      {m.direction === "in" ? p.first_name : m.by_aide ? "AIDE" : "You"}, {when(m.created_at, ws.timezone)}
                    </span>
                    <span style={{ display: "block" }}>{m.body}</span>
                  </span>
                </li>
              ))}
              {!msgs?.length ? <li className="quiet">No messages.</li> : null}
            </ul>
            <ActionForm action={sendMessage.bind(null, slug, id)} className="form" >
              <Writing setup={writing}>
                <WritingArea name="body" label="Message" hideLabel rows={2} placeholder={`Note a call or text with ${p.first_name}`} />
              </Writing>
              <div className="form-foot">
                <Submit className="btn ghost small" busy="Logging…">
                  Log message
                </Submit>
              </div>
            </ActionForm>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Forms</h2>
              <Link className="small" href={`${base}/forms`}>
                Everything sent
              </Link>
            </div>
            <ul className="lines">
              {(forms ?? []).map((f) => {
                const st = (f.status === "sent" || f.status === "viewed") && f.expires_at <= nowIso ? "expired" : f.status;
                return (
                  <li key={f.id}>
                    <Link href={`${base}/forms/${f.id}`}>{f.title}</Link>
                    <span className="end">
                      <span className={`tag ${st === "completed" ? "ok" : st === "declined" || st === "expired" ? "bad" : "wait"}`}>{REQUEST_STATUS[st] ?? st}</span>
                    </span>
                  </li>
                );
              })}
              {!forms?.length ? <li className="quiet">None sent yet.</li> : null}
            </ul>
            {templates?.length ? (
              <ActionForm action={sendForm.bind(null, slug, id)} className="form send-form">
                <label className="field">
                  <span className="sr-only">Form to send</span>
                  <select name="template_id" required defaultValue="">
                    <option value="" disabled>
                      Pick a form to send
                    </option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                {p.phone && !p.sms_opt_out ? (
                  <label className="check">
                    <input type="checkbox" name="text" value="yes" defaultChecked />
                    <span>Text {p.first_name} the link</span>
                  </label>
                ) : null}
                <div className="form-foot">
                  <Submit className="btn small" busy="Sending…">
                    Send the form
                  </Submit>
                </div>
              </ActionForm>
            ) : (
              <p className="small quiet">
                No forms made yet.{" "}
                {can(role, LEADS) ? <Link href={`${base}/settings/forms/new`}>Make one</Link> : "An owner or manager can make one in Settings."}
              </p>
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Their page</h2>
            </div>
            <p className="small quiet" style={{ marginTop: 0 }}>
              One link where {p.first_name} sees what&apos;s booked, pays, and fills out forms{ws.industry === "clinic" ? ". It opens with their birth date." : "."}
            </p>
            {card ? (
              <p className="small" style={{ marginTop: 0 }}>
                {cardName(card, false)} on file, {card.status === "failing" ? "declined last time" : card.autopay ? "autopay on" : "autopay off"}.{" "}
                <Link href={`${base}/collections/${id}#card`}>Manage it</Link>
              </p>
            ) : null}
            <ActionForm action={portalLink.bind(null, slug, id)} reset={false} className="form tight">
              <div className="actions">
                <Submit className="btn ghost small" busy="Getting it…">
                  Get the link
                </Submit>
                {p.phone && !p.sms_opt_out ? (
                  <ActionButton action={textPortal.bind(null, slug, id)} className="btn ghost small" busy="Texting…">
                    Text it to {p.first_name}
                  </ActionButton>
                ) : null}
              </div>
            </ActionForm>
            {can(role, ["owner", "manager", "front_desk"]) ? (
              <details className="fold small-fold">
                <summary>Link went to the wrong person?</summary>
                <ActionForm action={resetPortal.bind(null, slug, id)} reset={false} className="form tight">
                  <p className="small quiet">A new link stops the old one at once.</p>
                  <div>
                    <Submit className="btn danger small" busy="Making a new one…">
                      Make a new link
                    </Submit>
                  </div>
                </ActionForm>
              </details>
            ) : null}
          </section>

          {own.some((f) => showCustom(f, (p.custom as Record<string, unknown>)?.[f.key])) ? (
            <section className="section">
              <ul className="lines">
                {own.map((f) => (
                  <li key={f.id}>
                    <span>{f.label}</span>
                    <span className="end">{showCustom(f, (p.custom as Record<string, unknown>)?.[f.key])}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="section">
            <details className="drawer">
              <summary>Edit details</summary>
              <ActionForm action={savePerson.bind(null, slug, id)} reset={false}>
                <PersonFields person={p} dob={ws.industry === "clinic" || ws.industry === "wellness"} billing={ws.industry === "clinic"} writing={writing} />
                <CustomInputs fields={own} values={p.custom as Record<string, unknown>} />
                <div className="form-foot">
                  <Submit>Save</Submit>
                </div>
              </ActionForm>
            </details>
            <div style={{ marginTop: 12 }}>
              <ActionButton action={archivePerson.bind(null, slug, id, !p.archived)} className="btn danger small" confirm={p.archived ? undefined : `Archive ${fullName(p)}? Their history stays.`}>
                {p.archived ? "Put back on the list" : "Archive"}
              </ActionButton>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}
