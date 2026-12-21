import type { Metadata } from "next";
import { addStaff, clockIn, clockOut, decideTimeOff, requestTimeOff, setPay, toggleStaff } from "@/lib/act/team";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addDays, dayBounds, money, moneyRound, nowMs, phone, shortDate, time, weekday } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Team" };

const KIND: Record<string, string> = { vacation: "Vacation", sick: "Sick", bereavement: "Bereavement", unpaid: "Unpaid" };

export default async function Team({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, today, role, words } = ctx;
  const lead = role === "owner" || role === "manager";
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  const weekStart = dayBounds(monday, ws.timezone).start.toISOString();

  const [{ data: staff }, { data: entries }, { data: off }, { data: pay }] = await Promise.all([
    supabase.from("staff").select("*").eq("workspace_id", ws.id).order("active", { ascending: false }).order("created_at"),
    supabase.from("time_entries").select("id, staff_id, clock_in, clock_out").eq("workspace_id", ws.id).or(`clock_in.gte."${weekStart}",clock_out.is.null`).order("clock_in"),
    supabase.from("time_off").select("*, staff:staff(name)").eq("workspace_id", ws.id).gte("ends_on", addDays(today, -30)).order("starts_on"),
    lead ? supabase.from("staff_pay").select("*").eq("workspace_id", ws.id) : Promise.resolve({ data: [] as { staff_id: string; pay_type: string; rate: number }[] }),
  ]);

  const now = nowMs();
  const hours = new Map<string, number>();
  const openEntry = new Map<string, { id: string; clock_in: string }>();
  for (const e of entries ?? []) {
    const startMs = Math.max(Date.parse(e.clock_in), Date.parse(weekStart));
    const endMs = e.clock_out ? Date.parse(e.clock_out) : now;
    hours.set(e.staff_id, (hours.get(e.staff_id) ?? 0) + Math.max(0, endMs - startMs) / 3600000);
    if (!e.clock_out) openEntry.set(e.staff_id, e);
  }
  const payOf = new Map((pay ?? []).map((p) => [p.staff_id, p]));
  const pending = (off ?? []).filter((t) => t.status === "pending");
  const upcoming = (off ?? []).filter((t) => t.status === "approved" && t.ends_on >= today);
  const people = (staff ?? []).filter((s) => s.active);
  const weekPay = people.reduce((s, p) => {
    const pp = payOf.get(p.id);
    return s + (pp?.pay_type === "hourly" ? Number(pp.rate) * (hours.get(p.id) ?? 0) : 0);
  }, 0);

  return (
    <>
      <div className="head">
        <div>
          <h1>{ctx.words.nav.find((n) => n.href === "team")?.label ?? "Team"}</h1>
          <p className="lede">
            {people.length} on the team, {openEntry.size} clocked in now.
            {pending.length ? ` ${pending.length} time-off ${pending.length === 1 ? "request is" : "requests are"} waiting.` : ""}
          </p>
        </div>
      </div>

      {lead ? (
        <dl className="figures">
          <div>
            <dt>Hours this week</dt>
            <dd>{Math.round([...hours.values()].reduce((a, b) => a + b, 0))}</dd>
          </div>
          <div>
            <dt>Hourly pay so far this week</dt>
            <dd>{money(weekPay)}</dd>
          </div>
          <div>
            <dt>Off in the next two weeks</dt>
            <dd>{upcoming.filter((t) => t.starts_on <= addDays(today, 14)).length}</dd>
          </div>
        </dl>
      ) : null}

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th className="num">This week</th>
                  {lead ? <th className="num">Pay</th> : null}
                  <th className="num">Clock</th>
                </tr>
              </thead>
              <tbody>
                {(staff ?? []).map((s) => {
                  const open = openEntry.get(s.id);
                  const pp = payOf.get(s.id);
                  return (
                    <tr key={s.id} style={s.active ? undefined : { opacity: 0.55 }}>
                      <td>
                        <span className="swatch" style={{ background: s.color }} />
                        {s.name}
                        {s.phone ? <span className="quiet small"> {phone(s.phone)}</span> : null}
                      </td>
                      <td>
                        {s.title}
                        {s.bookable ? <span className="quiet small"> (takes bookings)</span> : null}
                      </td>
                      <td className="num">{(hours.get(s.id) ?? 0).toFixed(1)} h</td>
                      {lead ? (
                        <td className="num">
                          {pp ? (pp.pay_type === "commission" ? `${Number(pp.rate)}% of sessions` : `${pp.pay_type === "salary" ? moneyRound(pp.rate) : money(pp.rate)}${pp.pay_type === "hourly" ? "/h" : "/yr"}`) : <span className="quiet">not set</span>}
                        </td>
                      ) : null}
                      <td className="num">
                        {!s.active ? null : open ? (
                          <span className="row-actions">
                            <span className="quiet small">in since {time(open.clock_in, ws.timezone)}</span>
                            <ActionButton action={clockOut.bind(null, slug, open.id)} className="btn ghost small">
                              Clock out
                            </ActionButton>
                          </span>
                        ) : (
                          <ActionButton action={clockIn.bind(null, slug, s.id)} className="btn ghost small">
                            Clock in
                          </ActionButton>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {lead ? (
            <section className="section">
              <div className="section-head">
                <h2>People and pay</h2>
                <span className="aside">Only owners and managers see pay.</span>
              </div>
              {people.map((s) => {
                const pp = payOf.get(s.id);
                return (
                  <details className="drawer" key={s.id}>
                    <summary>{s.name}</summary>
                    <div className="drawer-body form">
                      <ActionForm action={setPay.bind(null, slug, s.id)} className="inline" reset={false}>
                        <label className="field">
                          Paid
                          <select name="pay_type" defaultValue={pp?.pay_type ?? "hourly"}>
                            <option value="hourly">By the hour</option>
                            <option value="salary">Salary, per year</option>
                            <option value="commission">Commission, percent</option>
                          </select>
                        </label>
                        <label className="field">
                          Rate
                          <input name="rate" type="number" step="0.01" min="0" defaultValue={pp?.rate ?? ""} />
                        </label>
                        <Submit className="btn ghost">Save pay</Submit>
                      </ActionForm>
                      <div className="actions">
                        <ActionButton action={toggleStaff.bind(null, slug, s.id, "bookable", !s.bookable)} className="btn ghost small">
                          {s.bookable ? "Stop taking bookings" : `Take ${words.person} bookings`}
                        </ActionButton>
                        <ActionButton action={toggleStaff.bind(null, slug, s.id, "active", false)} className="btn danger small" confirm={`Mark ${s.name} as no longer working here?`}>
                          No longer works here
                        </ActionButton>
                      </div>
                    </div>
                  </details>
                );
              })}
            </section>
          ) : null}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Time off</h2>
            </div>
            <ul className="lines">
              {pending.map((t) => (
                <li key={t.id}>
                  <span>
                    {t.staff?.name}
                    <span className="sub">
                      {KIND[t.kind]}, {shortDate(t.starts_on)}
                      {t.ends_on !== t.starts_on ? ` to ${shortDate(t.ends_on)}` : ""}
                      {t.note ? `. ${t.note}` : ""}
                    </span>
                  </span>
                  <span className="end">
                    {lead ? (
                      <span className="row-actions">
                        <ActionButton action={decideTimeOff.bind(null, slug, t.id, "approved")} className="btn small">
                          Approve
                        </ActionButton>
                        <ActionButton action={decideTimeOff.bind(null, slug, t.id, "denied")} className="btn ghost small">
                          Deny
                        </ActionButton>
                      </span>
                    ) : (
                      <span className="tag wait">waiting</span>
                    )}
                  </span>
                </li>
              ))}
              {upcoming.map((t) => (
                <li key={t.id}>
                  <span>
                    {t.staff?.name}
                    <span className="sub">
                      {KIND[t.kind]}, {shortDate(t.starts_on)}
                      {t.ends_on !== t.starts_on ? ` to ${shortDate(t.ends_on)}` : ""}
                    </span>
                  </span>
                  <span className="end">
                    <span className="tag ok">approved</span>
                  </span>
                </li>
              ))}
              {!pending.length && !upcoming.length ? <li className="quiet">Nobody&apos;s off soon.</li> : null}
            </ul>
            <details className="drawer" style={{ marginTop: 12 }}>
              <summary>Ask for time off</summary>
              <ActionForm action={requestTimeOff.bind(null, slug)}>
                <label className="field">
                  Who
                  <select name="staff_id" required>
                    {people.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid-2">
                  <label className="field">
                    First day
                    <input name="starts_on" type="date" required min={today} />
                  </label>
                  <label className="field">
                    Last day
                    <input name="ends_on" type="date" min={today} />
                  </label>
                </div>
                <label className="field">
                  Kind
                  <select name="kind" defaultValue="vacation">
                    {Object.entries(KIND).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Note
                  <input name="note" placeholder="Optional" />
                </label>
                <div className="form-foot">
                  <Submit busy="Sending…">Ask</Submit>
                </div>
              </ActionForm>
            </details>
          </section>

          {lead ? (
            <section className="section">
              <details className="drawer">
                <summary>Add someone</summary>
                <ActionForm action={addStaff.bind(null, slug)}>
                  <label className="field">
                    Name
                    <input name="name" required />
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      Title
                      <input name="title" placeholder={ws.industry === "clinic" ? "Medical assistant" : "Barista"} />
                    </label>
                    <label className="field">
                      Phone
                      <input name="phone" type="tel" />
                    </label>
                  </div>
                  <div className="grid-2">
                    <label className="field">
                      Paid
                      <select name="pay_type" defaultValue="hourly">
                        <option value="hourly">By the hour</option>
                        <option value="salary">Salary</option>
                        <option value="commission">Commission</option>
                      </select>
                    </label>
                    <label className="field">
                      Rate
                      <input name="rate" type="number" step="0.01" min="0" />
                    </label>
                  </div>
                  <label className="check">
                    <input type="checkbox" name="bookable" /> Takes bookings
                  </label>
                  <div className="form-foot">
                    <Submit busy="Adding…">Add to the team</Submit>
                  </div>
                </ActionForm>
              </details>
              <p className="quiet small" style={{ marginTop: 10 }}>
                To give someone a login, invite them from Settings.
              </p>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
