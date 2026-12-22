import type { Metadata } from "next";
import Link from "next/link";
import { enablePatientData, invite, removeMember, saveBusiness, setPublicPage, setRole, tick } from "@/lib/act/settings";
import { LEADS } from "@/lib/act/run";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { OwnFields } from "@/components/own-fields";
import { WritingSettings } from "@/components/writing-settings";
import { AutoTextSettings, PaymentSettings } from "@/components/texts-settings";
import { ReceptionistSettings } from "@/components/receptionist-settings";
import { CardSettings } from "@/components/card-settings";
import { ErxSettings } from "@/components/erx-settings";
import { KioskSettings } from "@/components/kiosk-settings";
import { SecuritySettings } from "@/components/security-settings";
import { dateYear, when } from "@/lib/format";
import { ROLE_LABEL, ROLES, type Role } from "@/lib/industry";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Settings" };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ZONES = [
  ["America/Chicago", "Central"],
  ["America/New_York", "Eastern"],
  ["America/Denver", "Mountain"],
  ["America/Phoenix", "Arizona"],
  ["America/Los_Angeles", "Pacific"],
];

const CHECKLIST: { key: string; title: string; body: string }[] = [
  { key: "baa_database", title: "Database agreement signed", body: "A business associate agreement with the database host (Supabase: Team plan with the HIPAA add-on), and the project marked as holding patient data." },
  { key: "baa_hosting", title: "Hosting agreement signed", body: "A business associate agreement with whoever serves the app, on a plan that offers one." },
  { key: "baa_vendors", title: "Every other vendor covered or off", body: "Texting, email and AI features either run under a signed agreement or stay switched off for patient information." },
  { key: "mfa", title: "Two-step sign-in for everyone", body: "Every login that can open a chart uses a second step to sign in." },
  { key: "risk_assessment", title: "Risk assessment done", body: "A written security risk assessment for the practice, as the HIPAA Security Rule requires, reviewed yearly." },
  { key: "policies", title: "Policies written and staff trained", body: "Privacy and security policies on paper, and everyone with a login trained on them." },
  { key: "backups", title: "Backups you can restore", body: "Point-in-time backups switched on, with a restore tested at least once." },
];

const TABLE: Record<string, string> = {
  chart: "opened a chart",
  clinic_queue: "looked at the refill and notes queue",
  appointments: "booking",
  contacts: "record",
  invoices: "invoice",
  invoice_lines: "invoice line",
  payments: "payment",
  items: "item",
  stock_moves: "stock move",
  clinical_notes: "visit note",
  encounters: "visit",
  allergies: "allergy",
  medications: "medication",
  problems: "problem",
  vitals: "vitals",
  immunizations: "vaccine",
  refill_requests: "refill",
  members: "team access",
  invitations: "invite",
  workspaces: "business settings",
  staff: "team member",
  staff_pay: "pay",
  orders: "order",
  jobs: "job",
  memberships: "membership",
  check_ins: "check-in",
  time_off: "time off",
  time_entries: "time clock",
  form_templates: "form",
  form_requests: "form sent",
  form: "opened signed form answers",
  saved_cards: "card on file",
  card_readers: "card reader",
  card_charges: "card charge",
};

const toTime = (m: number | undefined) => (m == null ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);

export default async function Settings({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ stripe?: string }> }) {
  const { ws: slug } = await params;
  const { stripe: stripeSaid } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, LEADS);
  const { supabase, ws, role, user, words } = ctx;
  const owner = role === "owner";

  const [{ data: members }, { data: invites }, { data: audit }] = await Promise.all([
    supabase.from("members").select("user_id, role, name, created_at").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("invitations").select("id, email, role, expires_at, accepted_at, created_at").eq("workspace_id", ws.id).is("accepted_at", null).order("created_at", { ascending: false }),
    supabase.from("audit_log").select("*").eq("workspace_id", ws.id).order("id", { ascending: false }).limit(60),
  ]);
  const nameOf = new Map((members ?? []).map((m) => [m.user_id, m.name]));
  const hours = (Array.isArray(ws.hours) ? ws.hours : []) as ([number, number] | null)[];
  const compliance = (ws.compliance ?? {}) as Record<string, { at?: string } | undefined>;
  const doneCount = CHECKLIST.filter((c) => compliance[c.key]?.at).length;
  const now = new Date().toISOString();

  return (
    <>
      <div className="head">
        <div>
          <h1>Settings</h1>
          <p className="lede">The business, who can get in, and a record of everything they&apos;ve done.</p>
        </div>
      </div>

      <div className="cols even">
        <div>
          <section className="section">
            <div className="section-head">
              <h2>Bring your data over</h2>
            </div>
            <p className="small quiet" style={{ marginTop: 0 }}>
              {words.people}, what they owe, bookings, {words.stock.toLowerCase()} and your team, from a spreadsheet or an export from QuickBooks, Jobber, Tebra, Square or Mindbody.
            </p>
            <Link className="btn ghost" href={`/w/${slug}/settings/import`}>
              Bring data in
            </Link>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Forms and signatures</h2>
            </div>
            <p className="small quiet" style={{ marginTop: 0 }}>
              Intake forms, consents, waivers and agreements {words.people.toLowerCase()} fill out and sign on their phone, sent from anyone&apos;s page or on their own after a first booking.
            </p>
            <Link className="btn ghost" href={`/w/${slug}/settings/forms`}>
              Edit the forms
            </Link>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>The business</h2>
            </div>
            <ActionForm action={saveBusiness.bind(null, slug)} reset={false}>
              <label className="field">
                Name
                <input name="name" defaultValue={ws.name} disabled={ws.is_demo} required minLength={2} />
                {ws.is_demo ? <span className="hint">The demo keeps its name.</span> : null}
              </label>
              <div className="grid-2">
                <label className="field">
                  Phone
                  <input name="phone" type="tel" defaultValue={ws.phone ?? ""} />
                </label>
                <label className="field">
                  Sales tax, percent
                  <input name="tax_rate" type="number" step="0.001" min="0" max="20" defaultValue={(Number(ws.tax_rate) * 100).toFixed(3).replace(/\.?0+$/, "")} />
                </label>
              </div>
              <label className="field">
                Address
                <input name="address" defaultValue={ws.address ?? ""} />
              </label>
              <label className="field">
                Time zone
                <select name="timezone" defaultValue={ws.timezone}>
                  {ZONES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field" style={{ marginBottom: 8 }}>
                  Opening hours
                </legend>
                <div className="table-wrap">
                  <table className="ledger middle">
                    <tbody>
                      {DAYS.map((d, i) => (
                        <tr key={d}>
                          <td style={{ width: "34%" }}>{d}</td>
                          <td>
                            <input className="input" type="time" name={`open_${i}`} defaultValue={toTime(hours[i]?.[0])} aria-label={`${d} opens`} />
                          </td>
                          <td>
                            <input className="input" type="time" name={`close_${i}`} defaultValue={toTime(hours[i]?.[1])} aria-label={`${d} closes`} />
                          </td>
                          <td>
                            <label className="check">
                              <input type="checkbox" name={`closed_${i}`} defaultChecked={!hours[i]} /> Closed
                            </label>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </fieldset>
              <div className="form-foot">
                <Submit>Save</Submit>
              </div>
            </ActionForm>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Your public page</h2>
              <span className="aside">{ws.public_page || ws.is_demo ? "On" : "Off"}</span>
            </div>
            <p>
              {ws.industry === "restaurant"
                ? "Customers order ahead for pickup. Orders land on the board as online orders, paid at the window."
                : ws.industry === "contractor" || ws.industry === "home_services"
                  ? "People ask for an estimate or a service call. Requests land as leads on the board, with a message in the inbox."
                  : ws.industry === "retail"
                    ? "Your hours, address and phone number, for people looking you up."
                    : ws.industry === "clinic"
                      ? "Patients book their own visits into open times. Bookings land on the schedule marked as booked online."
                      : "Customers book into open times. Bookings land on the schedule marked as booked online."}
            </p>
            {ws.industry === "clinic" && !ws.phi_enabled && !ws.is_demo ? (
              <p className="small quiet" style={{ marginTop: 8 }}>
                Online booking opens once the privacy checklist below is done. Until then the page shows your hours and phone number.
              </p>
            ) : null}
            <div className="actions" style={{ marginTop: 12 }}>
              {ws.public_page || ws.is_demo ? (
                <Link href={`/p/${ws.slug}`} className="btn ghost" target="_blank">
                  Open the page
                </Link>
              ) : null}
              {ws.is_demo ? (
                <span className="small quiet">Demos always have theirs on.</span>
              ) : (
                <ActionButton action={setPublicPage.bind(null, slug, !ws.public_page)} className={ws.public_page ? "btn ghost" : "btn"}>
                  {ws.public_page ? "Turn it off" : "Turn it on"}
                </ActionButton>
              )}
            </div>
          </section>

          {ws.industry === "clinic" ? (
            <section className="section">
              <div className="section-head">
                <h2>Before real patient information goes in</h2>
                <span className="aside">
                  {doneCount} of {CHECKLIST.length} done
                </span>
              </div>
              <p className="quiet small" style={{ margin: "10px 0 6px" }}>
                The software side is built in: each practice walled off in the database, charts opened only through a logged door, signed notes locked. HIPAA also needs agreements and
                habits that software can&apos;t sign for you. {owner ? "Tick each one when it's true." : "The owner ticks each one."}
              </p>
              <ul className="lines">
                {CHECKLIST.map((c) => {
                  const done = Boolean(compliance[c.key]?.at);
                  return (
                    <li key={c.key}>
                      <span>
                        {done ? c.title : <span className="mark">{c.title}</span>}
                        <span className="sub">{c.body}</span>
                        {done ? <span className="sub">Done {dateYear(compliance[c.key]!.at!, ws.timezone)}</span> : null}
                      </span>
                      <span className="end">
                        {owner ? (
                          <ActionButton action={tick.bind(null, slug, c.key, !done)} className={`btn small ${done ? "ghost" : ""}`}>
                            {done ? "Undo" : "Done"}
                          </ActionButton>
                        ) : done ? (
                          <span className="tag ok">done</span>
                        ) : (
                          <span className="tag">open</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div style={{ marginTop: 14 }}>
                {ws.phi_enabled ? (
                  <p className="status ok">Real patient information is allowed.</p>
                ) : ws.is_demo ? (
                  <p className="quiet small">The demo always stays on made-up patients.</p>
                ) : owner && doneCount === CHECKLIST.length ? (
                  <ActionButton action={enablePatientData.bind(null, slug)} className="btn" confirm="Every item is done and true? This allows real patient information.">
                    Allow real patient information
                  </ActionButton>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>

        <div>
          <section className="section">
            <div className="section-head">
              <h2>Who can get in</h2>
            </div>
            <ul className="lines">
              {(members ?? []).map((m) => (
                <li key={m.user_id}>
                  <span>
                    {m.name || "Unnamed"}
                    {m.user_id === user.id ? <span className="quiet"> (you)</span> : null}
                    <span className="sub">Since {dateYear(m.created_at, ws.timezone)}</span>
                  </span>
                  <span className="end">
                    {owner && m.user_id !== user.id ? (
                      <span className="row-actions">
                        <ActionForm action={setRole.bind(null, slug, m.user_id)} className="inline" reset={false}>
                          <select name="role" defaultValue={m.role} className="input" aria-label={`Role for ${m.name}`} style={{ width: "auto", padding: "4px 8px", fontSize: 13.5 }}>
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABEL[r]}
                              </option>
                            ))}
                          </select>
                          <Submit className="btn ghost small">Change</Submit>
                        </ActionForm>
                        <ActionButton action={removeMember.bind(null, slug, m.user_id)} className="btn danger small" confirm={`Remove ${m.name || "this person"}? Their login stops opening this business.`}>
                          Remove
                        </ActionButton>
                      </span>
                    ) : (
                      <span className="tag">{ROLE_LABEL[m.role as Role]}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {ws.is_demo ? (
              <p className="quiet small" style={{ marginTop: 12 }}>
                Invites are off in the demo.
              </p>
            ) : (
              <details className="drawer" style={{ marginTop: 12 }}>
                <summary>Invite someone</summary>
                <ActionForm action={invite.bind(null, slug)}>
                  <label className="field">
                    Their email
                    <input name="email" type="email" required />
                  </label>
                  <label className="field">
                    Role
                    <select name="role" defaultValue="staff">
                      {ROLES.filter((r) => owner || r !== "owner").map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                    <span className="hint">Providers and owners open full charts. The front desk and billing see insurance and refills, not the medicine.</span>
                  </label>
                  <div className="form-foot">
                    <Submit busy="Making the link…">Make invite link</Submit>
                  </div>
                </ActionForm>
              </details>
            )}
            {invites?.length ? (
              <ul className="lines" style={{ marginTop: 10 }}>
                {invites.map((i) => (
                  <li key={i.id}>
                    <span>
                      {i.email}
                      <span className="sub">{ROLE_LABEL[i.role as Role]}</span>
                    </span>
                    <span className="end">{i.expires_at < now ? <span className="tag off">expired</span> : <span className="tag wait">not joined yet</span>}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <OwnFields ctx={ctx} />

          <WritingSettings ctx={ctx} />

          <AutoTextSettings ctx={ctx} />
          <ReceptionistSettings ctx={ctx} />

          <SecuritySettings ctx={ctx} />

          <PaymentSettings ctx={ctx} said={stripeSaid} />
          <CardSettings ctx={ctx} />
          <ErxSettings ctx={ctx} />
          <KioskSettings ctx={ctx} />

          <section className="section">
            <div className="section-head">
              <h2>What&apos;s been done</h2>
              <span className="aside">Every change and every chart opened, latest 60</span>
            </div>
            <ul className="lines">
              {(audit ?? []).map((a) => (
                <li key={a.id}>
                  <span>
                    {a.user_id ? (nameOf.get(a.user_id) || "Someone no longer here") : "The system"}{" "}
                    {a.action === "view" ? (TABLE[a.table_name] ?? `viewed ${a.table_name}`) : `${a.action === "insert" ? "added" : a.action === "update" ? "changed" : "removed"} a ${TABLE[a.table_name] ?? a.table_name.replace(/_/g, " ")}`}
                    {a.action === "update" && a.changed?.length ? <span className="sub">{a.changed.filter((c) => c !== "updated_at").join(", ").replace(/_/g, " ")}</span> : null}
                  </span>
                  <span className="end small quiet">{when(a.at, ws.timezone)}</span>
                </li>
              ))}
              {!audit?.length ? <li className="quiet">Nothing yet. Changes show up here as people work.</li> : null}
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}
