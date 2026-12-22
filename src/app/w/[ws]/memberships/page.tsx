import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { addPlan, renew, setMembership } from "@/lib/act/wellness";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addDays, fullName, money, moneyRound, shortDate } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Plans and packages" };

const PER: Record<string, string> = { month: "a month", year: "a year", pack: "per pack" };

export default async function Memberships({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (!has(ws.industry, "members")) redirect(base);
  const salon = ws.industry === "salon";

  const [{ data: plans }, { data: members }, { data: services }] = await Promise.all([
    supabase.from("membership_plans").select("*").eq("workspace_id", ws.id).order("price"),
    supabase
      .from("memberships")
      .select("id, plan_id, status, started_on, renews_on, visits_left, contact:contacts(id, first_name, last_name)")
      .eq("workspace_id", ws.id)
      .neq("status", "cancelled")
      .order("renews_on", { nullsFirst: false }),
    supabase.from("services").select("id, name").eq("workspace_id", ws.id).eq("active", true).order("name"),
  ]);
  const svcName = new Map((services ?? []).map((x) => [x.id, x.name]));
  const all = members ?? [];
  const active = all.filter((m) => m.status === "active");
  const monthly = active.reduce((s, m) => {
    const p = plans?.find((x) => x.id === m.plan_id);
    return s + (p?.period === "month" ? Number(p.price) : p?.period === "year" ? Number(p.price) / 12 : 0);
  }, 0);
  const due = active.filter((m) => m.renews_on && m.renews_on <= addDays(today, 7));

  return (
    <>
      <div className="head">
        <div>
          <h1>{salon ? "Packages and memberships" : "Plans and members"}</h1>
          <p className="lede">
            {active.length} active {salon ? "clients on a plan" : "members"}, about {moneyRound(monthly)} a month in recurring plans. {due.length ? `${due.length} renew within a week or are past due.` : ""}
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {(plans ?? [])
            .filter((p) => p.active)
            .map((p) => {
              const list = all.filter((m) => m.plan_id === p.id);
              return (
                <section className="section" key={p.id}>
                  <div className="section-head">
                    <h2>{p.name}</h2>
                    <span className="aside">
                      {money(p.price)} {PER[p.period]}
                      {p.visits ? `, ${p.visits} ${p.service_ids?.length ? "sessions" : "visits"}` : ""}. {list.length} on it.
                    </span>
                  </div>
                  {p.service_ids?.length ? (
                    <p className="small quiet" style={{ margin: "0 0 6px" }}>
                      Pays for {p.service_ids.map((x: string) => svcName.get(x)).filter(Boolean).join(", ")}: finishing one of those takes {p.visits ? "a session off" : "nothing off, and sends no bill"}.
                    </p>
                  ) : null}
                  <ul className="lines">
                    {list.map((m) => {
                      const late = m.renews_on && m.renews_on < today;
                      return (
                        <li key={m.id}>
                          <span>
                            <Link href={`${base}/people/${m.contact?.id}`}>{fullName(m.contact)}</Link>
                            <span className="sub">
                              Since {shortDate(m.started_on)}
                              {m.visits_left != null ? `, ${m.visits_left} visits left` : ""}
                            </span>
                          </span>
                          <span className="end row-actions">
                            {m.status === "paused" ? (
                              <>
                                <span className="tag off">paused</span>
                                <ActionButton action={setMembership.bind(null, slug, m.id, "active")} className="btn ghost small">
                                  Resume
                                </ActionButton>
                              </>
                            ) : (
                              <>
                                {m.renews_on ? late ? <span className="mark small">due {shortDate(m.renews_on)}</span> : <span className="small quiet">renews {shortDate(m.renews_on)}</span> : null}
                                {late || (m.visits_left != null && m.visits_left <= 1) ? (
                                  <ActionButton action={renew.bind(null, slug, m.id)} className="btn small" confirm={`Charge ${money(p.price)} to renew?`}>
                                    Renew
                                  </ActionButton>
                                ) : null}
                                <ActionButton action={setMembership.bind(null, slug, m.id, "paused")} className="btn ghost small">
                                  Pause
                                </ActionButton>
                              </>
                            )}
                          </span>
                        </li>
                      );
                    })}
                    {!list.length ? <li className="quiet">Nobody on this plan yet.</li> : null}
                  </ul>
                </section>
              );
            })}
        </div>
        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Add a plan</h2>
            </div>
            <ActionForm action={addPlan.bind(null, slug)}>
              <label className="field">
                Name
                <input name="name" required placeholder="Student monthly" />
              </label>
              <div className="grid-2">
                <label className="field">
                  Price
                  <input name="price" type="number" step="0.01" min="0" required />
                </label>
                <label className="field">
                  Billed
                  <select name="period" defaultValue="month">
                    <option value="month">Monthly</option>
                    <option value="year">Yearly</option>
                    <option value="pack">As a pack of visits</option>
                  </select>
                </label>
              </div>
              <label className="field">
                {salon ? "Sessions in a package" : "Visits in a pack"}
                <input name="visits" type="number" min="1" placeholder="Only for packs" />
              </label>
              {services?.length ? (
                <fieldset className="plan-services">
                  <legend>Pays for these services</legend>
                  {services.map((x) => (
                    <label key={x.id} className="check">
                      <input type="checkbox" name="service" value={x.id} /> {x.name}
                    </label>
                  ))}
                  <span className="hint">Leave them all off for a plan that gets someone in the door.</span>
                </fieldset>
              ) : null}
              <div className="form-foot">
                <Submit>Add plan</Submit>
              </div>
            </ActionForm>
            <p className="quiet small" style={{ marginTop: 12 }}>
              To sign someone up, open their record from Members.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
