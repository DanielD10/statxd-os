import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { newWorkspace } from "@/app/actions/auth";
import { makeCronKey, saveStripeSecret, setAgreement } from "@/lib/act/admin";
import { ActionForm, Submit } from "@/components/forms";
import { dateYear } from "@/lib/format";
import { INDUSTRY, ROLE_LABEL, type Industry } from "@/lib/industry";
import { supabaseServer } from "@/lib/supabase/server";
import { currentUser } from "@/lib/workspace";

export const metadata: Metadata = { title: "Admin" };

export default async function Admin() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/admin");
  const supabase = await supabaseServer();
  const { data: pa } = await supabase.from("platform_admins").select("user_id").maybeSingle();
  if (!pa) notFound();

  const [{ data: workspaces }, { data: invites }, { data: baas }, { data: cronMade }, { data: stripeSet }] = await Promise.all([
    supabase.from("workspaces").select("id, name, slug, industry, is_demo, phi_enabled, created_at").order("is_demo").order("created_at", { ascending: false }),
    supabase.from("invitations").select("id, email, role, expires_at, accepted_at, workspace_id, created_at").order("created_at", { ascending: false }).limit(40),
    supabase.from("vendor_agreements").select("*"),
    supabase.rpc("cron_key_made"),
    supabase.rpc("stripe_ready"),
  ]);
  const ORDER = ["supabase", "vercel", "anthropic", "twilio", "paubox", "stedi", "dosespot", "daily", "deepgram"];
  const VENDOR: Record<string, { name: string; what: string; how: string }> = {
    supabase: { name: "Supabase", what: "The database", how: "Team plan plus the paid HIPAA add-on, requested from the dashboard; projects marked High Compliance." },
    vercel: { name: "Vercel", what: "Hosting", how: "HIPAA BAA add-on, self-serve under Settings, Billing on the Pro plan." },
    anthropic: { name: "Anthropic", what: "AIDE", how: "HIPAA-ready API organization, set up through Anthropic sales." },
    twilio: { name: "Twilio", what: "Patient texts", how: "Security or Enterprise Edition, through Twilio sales." },
    paubox: { name: "Paubox", what: "Patient email", how: "Email API; the BAA comes with every plan, signed at checkout." },
    stedi: { name: "Stedi", what: "Claims, coverage checks, insurer payments", how: "Pay-as-you-go plan; the BAA is accepted online when the account is upgraded." },
    dosespot: { name: "DoseSpot", what: "E-prescribing", how: "Partner contract through DoseSpot sales, with the BAA in it. DoseSpot verifies each prescriber's identity." },
    daily: { name: "Daily", what: "Video visits", how: "Healthcare add-on ($500 a month), applied for from Daily's dashboard; Daily then signs the BAA." },
    deepgram: { name: "Deepgram", what: "Visit recordings to text, for the scribe", how: "BAA through Deepgram sales, on an enterprise agreement. Ask for zero data retention too." },
  };
  const nameOf = new Map((workspaces ?? []).map((w) => [w.id, w.name]));
  const now = new Date().toISOString();

  return (
    <div className="door-page">
      <header className="door-top">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <form action="/auth/signout" method="post">
          <button className="linkish">Sign out</button>
        </form>
      </header>
      <main style={{ paddingTop: 36 }}>
        <div className="head">
          <div>
            <h1>Admin</h1>
            <p className="lede">Set up a business, then send its owner the link. They choose their own password; nobody else ever sees it.</p>
          </div>
        </div>

        <div className="cols">
          <div>
            <section className="section">
              <div className="section-head">
                <h2>Businesses</h2>
                <span className="aside">{workspaces?.length ?? 0}</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Kind</th>
                      <th>Address</th>
                      <th>Since</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(workspaces ?? []).map((w) => (
                      <tr key={w.id}>
                        <td>
                          {w.name} {w.is_demo ? <span className="tag off">demo</span> : null}
                          {w.industry === "clinic" && !w.is_demo ? (
                            <span className={`tag ${w.phi_enabled ? "ok" : "wait"}`} style={{ marginLeft: 6 }}>
                              {w.phi_enabled ? "patient data on" : "checklist open"}
                            </span>
                          ) : null}
                        </td>
                        <td>{INDUSTRY[w.industry as Industry].label}</td>
                        <td className="quiet">/w/{w.slug}</td>
                        <td className="num">{dateYear(w.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="section">
              <div className="section-head">
                <h2>Invites</h2>
                <span className="aside">Links aren&apos;t stored, so a lost one means a new invite.</span>
              </div>
              <ul className="lines">
                {(invites ?? []).map((i) => (
                  <li key={i.id}>
                    <span>
                      {i.email}
                      <span className="sub">
                        {ROLE_LABEL[i.role]} at {nameOf.get(i.workspace_id) ?? "a business"}
                      </span>
                    </span>
                    <span className="end">
                      {i.accepted_at ? <span className="tag ok">joined</span> : i.expires_at < now ? <span className="tag off">expired</span> : <span className="tag wait">waiting</span>}
                    </span>
                  </li>
                ))}
                {!invites?.length ? <li className="quiet">No invites yet.</li> : null}
              </ul>
            </section>
          </div>

          <aside>
            <section className="section">
              <div className="section-head">
                <h2>New business</h2>
              </div>
              <ActionForm action={newWorkspace}>
                <label className="field">
                  Business name
                  <input name="name" required minLength={2} maxLength={80} />
                </label>
                <label className="field">
                  Kind of business
                  <select name="industry" required defaultValue="clinic">
                    {(Object.keys(INDUSTRY) as Industry[]).map((k) => (
                      <option key={k} value={k}>
                        {INDUSTRY[k].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Web address
                  <input name="slug" required pattern="[a-z0-9-]{3,40}" placeholder="fellows-massage" />
                  <span className="hint">Lowercase letters, numbers and dashes. It becomes /w/your-address.</span>
                </label>
                <label className="field">
                  Owner&apos;s email
                  <input name="email" type="email" required />
                </label>
                <div className="form-foot">
                  <Submit busy="Making it…">Make business and invite link</Submit>
                </div>
              </ActionForm>
            </section>
          </aside>
        </div>

        <section className="section" style={{ marginTop: 34 }}>
          <div className="section-head">
            <h2>StatXD&rsquo;s business associate agreements</h2>
            <span className="aside">
              {(baas ?? []).filter((b) => b.status === "signed").length} of {ORDER.length} signed
            </span>
          </div>
          <p className="small quiet" style={{ marginBottom: 10 }}>
            No clinic can switch on real patient data until the database and hosting agreements are signed. AIDE stays off live patient records without the AI agreement, and patient
            texts wait for the texting one.
          </p>
          <ul className="lines">
            {ORDER.map((v) => {
              const b = (baas ?? []).find((x) => x.vendor === v);
              const info = VENDOR[v];
              return (
                <li key={v} style={{ display: "block" }}>
                  <details className="fold" style={{ margin: 0 }}>
                    <summary style={{ margin: 0 }}>
                      {info.name}, {info.what.toLowerCase()}{" "}
                      <span className={`tag ${b?.status === "signed" ? "ok" : b?.status === "requested" ? "wait" : ""}`}>
                        {b?.status === "signed" ? `signed ${b.signed_on ?? ""}` : b?.status ?? "needed"}
                      </span>
                    </summary>
                    <p className="small quiet" style={{ margin: "6px 0 8px" }}>
                      {info.how}
                    </p>
                    <ActionForm action={setAgreement.bind(null, v)} className="form inline" reset={false}>
                      <label className="field">
                        Status
                        <select name="status" defaultValue={b?.status ?? "needed"}>
                          <option value="needed">Needed</option>
                          <option value="requested">Requested</option>
                          <option value="signed">Signed</option>
                        </select>
                      </label>
                      <label className="field">
                        Signed on
                        <input type="date" name="signed_on" defaultValue={b?.signed_on ?? ""} />
                      </label>
                      <label className="field">
                        Note
                        <input name="note" defaultValue={b?.note ?? ""} maxLength={500} />
                      </label>
                      <Submit className="btn ghost small">Save</Submit>
                    </ActionForm>
                  </details>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="section" style={{ marginTop: 34 }}>
          <div className="section-head">
            <h2>Automatic texts and online payments</h2>
            <span className="aside">Set once for every business</span>
          </div>
          <ul className="lines">
            <li style={{ display: "block" }}>
              <p style={{ margin: "0 0 6px" }}>
                <b>Sending key</b>{" "}
                <span className={`tag ${cronMade ? "ok" : ""}`}>{cronMade ? `made ${dateYear(String(cronMade))}` : "not made"}</span>
              </p>
              <p className="small quiet" style={{ margin: "0 0 8px" }}>
                Reminders, confirmations and collections texts wait in each business&rsquo;s outbox until the scheduler sends them. Make the key, set it as STATXD_CRON_KEY on the
                server, and run supabase/cron.sql once so they go out every five minutes.
              </p>
              <ActionForm action={makeCronKey} className="form inline" confirm={cronMade ? "Make a new key? The old one stops working." : undefined}>
                <Submit className="btn ghost small" busy="Making…">
                  {cronMade ? "Make a new key" : "Make the sending key"}
                </Submit>
              </ActionForm>
            </li>
            <li style={{ display: "block" }}>
              <p style={{ margin: "0 0 6px" }}>
                <b>Stripe webhook</b> <span className={`tag ${stripeSet ? "ok" : ""}`}>{stripeSet ? "set" : "not set"}</span>
              </p>
              <p className="small quiet" style={{ margin: "0 0 8px" }}>
                In Stripe, add an endpoint for /api/stripe/webhook that listens to events on connected accounts (checkout.session.completed and
                checkout.session.async_payment_succeeded), then paste its signing secret here. Payments made from a pay link then post to the bills by themselves.
              </p>
              <ActionForm action={saveStripeSecret} className="form inline">
                <label className="field">
                  Signing secret
                  <input name="secret" type="password" autoComplete="off" placeholder="whsec_…" required />
                </label>
                <Submit className="btn ghost small">Save</Submit>
              </ActionForm>
            </li>
          </ul>
        </section>
      </main>
    </div>
  );
}
