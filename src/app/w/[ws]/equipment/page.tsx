import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { addEquipment, serviced, setEquipment } from "@/lib/act/oil";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addDays, money } from "@/lib/format";
import { has } from "@/lib/industry";
import { EQUIP_STATUS, one, pct, whole, type FieldReport } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Equipment" };

export default async function Equipment({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, role } = ctx;
  if (!has(ws.industry, "field")) redirect(base);
  const lead = role === "owner" || role === "manager";
  const [{ data: units }, { data: rep }] = await Promise.all([
    supabase.from("equipment").select("*").eq("workspace_id", ws.id).order("name"),
    supabase.rpc("field_report", { p_ws: ws.id, p_from: addDays(today, -29), p_to: today }),
  ]);
  const f = rep as unknown as FieldReport | null;
  const use = new Map((f?.equipment ?? []).map((e) => [e.id, e]));

  return (
    <>
      <div className="head">
        <div>
          <h1>Equipment</h1>
          <p className="lede">Rigs, trucks and tools: what each is billed at, how hard it worked this month, and when it&rsquo;s due for service by its hour meter.</p>
        </div>
      </div>
      <section className="section">
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Unit</th>
                <th>Status</th>
                <th className="num">Rate</th>
                <th className="num">Billed hours, 30 days</th>
                <th className="num">Use</th>
                <th className="num">Meter</th>
                <th>Service</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(units ?? []).map((u) => {
                const e = use.get(u.id);
                const since = Number(u.meter_hours) - Number(u.last_service_hours);
                const due = Number(u.service_every) > 0 && since >= Number(u.service_every);
                const left = Number(u.service_every) - since;
                return (
                  <tr key={u.id}>
                    <td>
                      {u.name}
                      <div className="small quiet">{[u.unit_number, u.kind].filter(Boolean).join(", ")}</div>
                      {u.notes ? <div className="small warn-text">{u.notes}</div> : null}
                    </td>
                    <td>
                      <span className={`tag ${u.status === "down" ? "bad" : u.status === "in_use" ? "wait" : u.status === "retired" ? "off" : "ok"}`}>{EQUIP_STATUS[u.status]}</span>
                    </td>
                    <td className="num">{Number(u.rate_hour) ? `${money(u.rate_hour)}/hr` : Number(u.rate_day) ? `${money(u.rate_day)}/day` : ""}</td>
                    <td className="num">{e ? one(e.hours) : ""}</td>
                    <td className="num">{e ? pct(e.use) : ""}</td>
                    <td className="num">{Number(u.meter_hours) ? `${whole(u.meter_hours)} h` : ""}</td>
                    <td>{Number(u.service_every) ? due ? <span className="tag wait">due now</span> : `in ${whole(left)} h` : <span className="quiet">Not tracked</span>}</td>
                    <td>
                      <details className="fold">
                        <summary>Change</summary>
                        <ActionForm action={setEquipment.bind(null, slug, u.id)} reset={false}>
                          <label className="field">
                            Status
                            <select name="status" defaultValue={u.status}>
                              {Object.entries(EQUIP_STATUS).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            Note
                            <input name="notes" defaultValue={u.notes} />
                          </label>
                          <Submit className="btn ghost small">Save</Submit>
                        </ActionForm>
                        {Number(u.service_every) ? (
                          <ActionButton action={serviced.bind(null, slug, u.id)} className="btn ghost small">
                            Serviced today
                          </ActionButton>
                        ) : null}
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="small quiet" style={{ marginTop: 8 }}>
          Use is billed hours against ten working hours a day. A day-rate unit counts twelve hours for each day billed. Meters move when tickets are signed.
        </p>
      </section>

      {f?.crew.length ? (
        <section className="section">
          <div className="section-head">
            <h2>Crew hours billed, last 30 days</h2>
          </div>
          <ul className="lines">
            {f.crew.map((c) => (
              <li key={c.name}>
                <span>
                  {c.name}
                  <span className="sub">{money(c.amount)} billed</span>
                </span>
                <span className="end">{one(c.hours)} h</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {lead ? (
        <section className="section">
          <div className="section-head">
            <h2>Add a unit</h2>
          </div>
          <ActionForm action={addEquipment.bind(null, slug)}>
            <div className="grid-3">
              <label className="field">
                Name
                <input name="name" required />
              </label>
              <label className="field">
                Kind
                <input name="kind" />
              </label>
              <label className="field">
                Unit number
                <input name="unit_number" />
              </label>
              <label className="field">
                Billed, $ an hour
                <input name="rate_hour" inputMode="decimal" />
              </label>
              <label className="field">
                Or $ a day
                <input name="rate_day" inputMode="decimal" />
              </label>
              <label className="field">
                Hour meter now
                <input name="meter_hours" inputMode="decimal" />
              </label>
              <label className="field">
                Service every, hours
                <input name="service_every" inputMode="decimal" />
              </label>
            </div>
            <div className="form-foot">
              <Submit>Add unit</Submit>
            </div>
          </ActionForm>
        </section>
      ) : null}
    </>
  );
}
