import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { addLease, addOilField, addWell } from "@/lib/act/oil";
import { WellTag } from "@/components/bits";
import { CustomInputs } from "@/components/custom-fields";
import { ActionForm, Submit } from "@/components/forms";
import { addDays } from "@/lib/format";
import { has } from "@/lib/industry";
import { LIFT, WELL_KIND, WELL_STATUS, whole, type CustomField } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Wells" };

export default async function Wells({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, role } = ctx;
  if (!has(ws.industry, "production")) redirect(base);
  const lead = role === "owner" || role === "manager";
  const yday = addDays(today, -1);
  const [{ data: fields }, { data: leases }, { data: wells }, { data: y }, { data: staff }, { data: cf }] = await Promise.all([
    supabase.from("oil_fields").select("*").eq("workspace_id", ws.id).order("name"),
    supabase.from("leases").select("*").eq("workspace_id", ws.id).order("name"),
    supabase.from("wells").select("id, name, api, kind, status, lift, lease_id, pumper:staff(name)").eq("workspace_id", ws.id).order("name"),
    supabase.from("well_readings").select("well_id, oil_bbl, gas_mcf, water_bbl, hours_on").eq("workspace_id", ws.id).eq("day", yday),
    supabase.from("staff").select("id, name, title").eq("workspace_id", ws.id).eq("active", true).order("name"),
    supabase.from("custom_fields").select("id, entity, key, label, kind, unit, options").eq("workspace_id", ws.id).in("entity", ["wells", "leases"]).eq("active", true).order("position"),
  ]);
  const read = new Map((y ?? []).map((r) => [r.well_id, r]));
  const field = new Map((fields ?? []).map((f) => [f.id, f]));
  const custom = (cf ?? []) as CustomField[];

  return (
    <>
      <div className="head">
        <div>
          <h1>Wells</h1>
          <p className="lede">
            {(wells ?? []).length} wells on {(leases ?? []).length} leases. Numbers are yesterday&rsquo;s gauge sheet.
          </p>
        </div>
        <div className="actions">
          <Link href={`${base}/production/gauge`} className="btn">
            Gauge sheet
          </Link>
        </div>
      </div>

      {(leases ?? []).map((l) => {
        const list = (wells ?? []).filter((w) => w.lease_id === l.id);
        const f = l.field_id ? field.get(l.field_id) : null;
        return (
          <section key={l.id} className="section">
            <div className="section-head">
              <h2>{l.name}</h2>
              <span className="aside">
                {[f ? `${f.name} field` : "", l.county ? `${l.county} County` : "", l.rrc_number ? `RRC ${l.district ? `District ${l.district}, ` : ""}lease ${l.rrc_number}` : "", `NRI ${(Number(l.net_revenue_interest) * 100).toFixed(2)}%`]
                  .filter(Boolean)
                  .join(". ")}
              </span>
            </div>
            {list.length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Well</th>
                      <th>Status</th>
                      <th>Lift</th>
                      <th className="num">Oil</th>
                      <th className="num">Gas</th>
                      <th className="num">Water</th>
                      <th className="num">Hours on</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((w) => {
                      const r = read.get(w.id);
                      return (
                        <tr key={w.id}>
                          <td>
                            <Link href={`${base}/wells/${w.id}`}>{w.name}</Link>
                            <div className="small quiet">
                              {[w.api ? `API ${w.api}` : "", WELL_KIND[w.kind], w.pumper?.name ? `${w.pumper.name}'s route` : ""].filter(Boolean).join(", ")}
                            </div>
                          </td>
                          <td>
                            <WellTag status={w.status} />
                          </td>
                          <td>{LIFT[w.lift]}</td>
                          <td className="num">{r ? whole(r.oil_bbl) : ""}</td>
                          <td className="num">{r ? whole(r.gas_mcf) : ""}</td>
                          <td className="num">{r ? whole(r.water_bbl) : ""}</td>
                          <td className="num">{r ? Number(r.hours_on) : w.status === "producing" ? <span className="tag wait">not gauged</span> : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">No wells on this lease yet.</p>
            )}
          </section>
        );
      })}
      {!(leases ?? []).length ? <p className="empty">No leases yet. Add a field and a lease, then its wells.</p> : null}

      {lead ? (
        <div className="cols even">
          <section className="section">
            <div className="section-head">
              <h2>Add a well</h2>
            </div>
            <ActionForm action={addWell.bind(null, slug)}>
              <div className="grid-2">
                <label className="field">
                  Name
                  <input name="name" required />
                </label>
                <label className="field">
                  Lease
                  <select name="lease_id" required defaultValue="">
                    <option value="" disabled>
                      Pick a lease
                    </option>
                    {(leases ?? []).map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  API number
                  <input name="api" />
                  <span className="hint">Like 42-255-31842</span>
                </label>
                <label className="field">
                  Kind
                  <select name="kind" defaultValue="oil">
                    {Object.entries(WELL_KIND).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Status
                  <select name="status" defaultValue="producing">
                    {Object.entries(WELL_STATUS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Lift
                  <select name="lift" defaultValue="rod_pump">
                    {Object.entries(LIFT).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Pumper
                  <select name="pumper_id" defaultValue="">
                    <option value="">Nobody yet</option>
                    {(staff ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <CustomInputs fields={custom.filter((c) => c.entity === "wells")} />
              <div className="form-foot">
                <Submit>Add well</Submit>
              </div>
            </ActionForm>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Add a lease</h2>
            </div>
            <ActionForm action={addLease.bind(null, slug)}>
              <div className="grid-2">
                <label className="field">
                  Name
                  <input name="name" required />
                </label>
                <label className="field">
                  Field
                  <select name="field_id" defaultValue="">
                    <option value="">None</option>
                    {(fields ?? []).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  RRC lease number
                  <input name="rrc_number" />
                </label>
                <label className="field">
                  RRC district
                  <input name="district" />
                </label>
                <label className="field">
                  County
                  <input name="county" />
                </label>
                <label className="field">
                  Royalty, %
                  <input name="royalty" inputMode="decimal" placeholder="25" />
                </label>
                <label className="field">
                  Working interest, %
                  <input name="working_interest" inputMode="decimal" placeholder="100" />
                </label>
                <label className="field">
                  Net revenue interest, %
                  <input name="net_revenue_interest" inputMode="decimal" placeholder="75" />
                </label>
              </div>
              <CustomInputs fields={custom.filter((c) => c.entity === "leases")} />
              <div className="form-foot">
                <Submit className="btn ghost">Add lease</Submit>
              </div>
            </ActionForm>
            <ActionForm action={addOilField.bind(null, slug)} className="form inline">
              <label className="field">
                New field
                <input name="name" required />
              </label>
              <label className="field">
                Formation
                <input name="formation" />
              </label>
              <label className="field">
                County
                <input name="county" />
              </label>
              <Submit className="btn ghost small">Add field</Submit>
            </ActionForm>
          </section>
        </div>
      ) : null}
    </>
  );
}
