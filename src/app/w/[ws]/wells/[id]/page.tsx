import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { saveWell } from "@/lib/act/oil";
import { WellTag } from "@/components/bits";
import { CustomInputs } from "@/components/custom-fields";
import { ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { Trend } from "@/components/trend";
import { addDays } from "@/lib/format";
import { DOWN, LIFT, LIFT_IN, one, pct, showCustom, WELL_KIND, WELL_STATUS, whole, type CustomField } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Well" };

const md = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const date = (ymd: string | null) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "");

export default async function Well({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, role } = ctx;
  const lead = role === "owner" || role === "manager";
  const { data: w } = await supabase.from("wells").select("*, lease:leases(id, name, county, royalty, net_revenue_interest), pumper:staff(name)").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!w) notFound();
  const since = addDays(today, -60);
  const [{ data: readings }, { data: leases }, { data: staff }, { data: cf }] = await Promise.all([
    supabase.from("well_readings").select("*").eq("well_id", w.id).gte("day", since).order("day"),
    supabase.from("leases").select("id, name").eq("workspace_id", ws.id).order("name"),
    supabase.from("staff").select("id, name").eq("workspace_id", ws.id).eq("active", true).order("name"),
    supabase.from("custom_fields").select("id, entity, key, label, kind, unit, options").eq("workspace_id", ws.id).in("entity", ["wells", "well_readings"]).eq("active", true).order("position"),
  ]);
  const rows = readings ?? [];
  const custom = (cf ?? []) as CustomField[];
  const wf = custom.filter((c) => c.entity === "wells");
  const rf = custom.filter((c) => c.entity === "well_readings");
  const swd = w.kind === "disposal" || w.kind === "injection";
  const last7 = rows.slice(-7);
  const avg = (k: "oil_bbl" | "gas_mcf" | "water_bbl") => (last7.length ? last7.reduce((t, r) => t + Number(r[k]), 0) / last7.length : 0);
  const wc = avg("oil_bbl") + avg("water_bbl") > 0 ? avg("water_bbl") / (avg("oil_bbl") + avg("water_bbl")) : null;
  const pts = (k: "oil_bbl" | "gas_mcf" | "water_bbl") => rows.map((r) => ({ day: r.day, value: Number(r[k]) }));
  const values = (w.custom as Record<string, unknown>) ?? {};

  const writing = await writingSetup(ctx, [w.name, ...(leases ?? []).map((x) => x.name)]);
  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/wells`}>Wells</Link> / {w.lease?.name}
          </p>
          <h1>{w.name}</h1>
          <p className="lede">
            {[w.api ? `API ${w.api}` : "", `${WELL_KIND[w.kind]} well`, LIFT_IN[w.lift], w.pumper?.name ? `on ${w.pumper.name}'s route` : ""]
              .filter(Boolean)
              .join(", ")}
            . <WellTag status={w.status} />
          </p>
        </div>
        <div className="actions">
          <Link href={`${base}/production/gauge`} className="btn">
            Gauge sheet
          </Link>
        </div>
      </div>

      <dl className="figures">
        {swd ? (
          <div>
            <dt>Water injected, a day</dt>
            <dd>
              {whole(avg("water_bbl"))}
              <span className="unit"> bbl</span>
            </dd>
            <span className="delta">last 7 readings</span>
          </div>
        ) : (
          <>
            <div>
              <dt>Oil, a day</dt>
              <dd>
                {one(avg("oil_bbl"))}
                <span className="unit"> bbl</span>
              </dd>
              <span className="delta">last 7 readings</span>
            </div>
            <div>
              <dt>Gas, a day</dt>
              <dd>
                {whole(avg("gas_mcf"))}
                <span className="unit"> mcf</span>
              </dd>
            </div>
            <div>
              <dt>Water cut</dt>
              <dd>{pct(wc)}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Uptime</dt>
          <dd>{pct(last7.length ? last7.reduce((t, r) => t + Number(r.hours_on), 0) / last7.length / 24 : null)}</dd>
        </div>
      </dl>

      <div className="trends">
        {!swd ? (
          <section className="section">
            <div className="section-head">
              <h2>Oil, bbl a day</h2>
            </div>
            <Trend points={pts("oil_bbl")} unit="bbl" label={`${w.name}, oil`} />
          </section>
        ) : null}
        {!swd ? (
          <section className="section">
            <div className="section-head">
              <h2>Gas, mcf a day</h2>
            </div>
            <Trend points={pts("gas_mcf")} unit="mcf" label={`${w.name}, gas`} />
          </section>
        ) : null}
        <section className="section">
          <div className="section-head">
            <h2>{swd ? "Water injected, bbl a day" : "Water, bbl a day"}</h2>
          </div>
          <Trend points={pts("water_bbl")} unit="bbl" label={`${w.name}, water`} />
        </section>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>Daily readings</h2>
          <span className="aside">Last three weeks</span>
        </div>
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Day</th>
                {!swd ? <th className="num">Oil</th> : null}
                {!swd ? <th className="num">Gas</th> : null}
                <th className="num">Water</th>
                <th className="num">Tubing</th>
                <th className="num">Casing</th>
                <th className="num">Hours on</th>
                <th>Down for</th>
                {rf.map((f) => (
                  <th key={f.id} className="num">
                    {f.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows
                .slice(-21)
                .reverse()
                .map((r) => (
                  <tr key={r.id}>
                    <td>{md(r.day)}</td>
                    {!swd ? <td className="num">{one(r.oil_bbl)}</td> : null}
                    {!swd ? <td className="num">{one(r.gas_mcf)}</td> : null}
                    <td className="num">{one(r.water_bbl)}</td>
                    <td className="num">{r.tubing_psi ?? ""}</td>
                    <td className="num">{r.casing_psi ?? ""}</td>
                    <td className={`num ${Number(r.hours_on) < 24 ? "neg" : ""}`}>{Number(r.hours_on)}</td>
                    <td>{r.down_reason ? DOWN[r.down_reason] : ""}</td>
                    {rf.map((f) => (
                      <td key={f.id} className="num">
                        {showCustom(f, (r.custom as Record<string, unknown>)?.[f.key])}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="cols even">
        <section className="section">
          <div className="section-head">
            <h2>The well</h2>
          </div>
          <ul className="lines">
            <li>
              <span>Spudded</span>
              <span className="end">{date(w.spud_on)}</span>
            </li>
            <li>
              <span>First production</span>
              <span className="end">{date(w.first_production_on)}</span>
            </li>
            <li>
              <span>Total depth</span>
              <span className="end">{w.total_depth ? `${whole(w.total_depth)} ft` : ""}</span>
            </li>
            <li>
              <span>Lateral</span>
              <span className="end">{w.lateral_ft ? `${whole(w.lateral_ft)} ft` : "Vertical"}</span>
            </li>
            {w.latitude != null && w.longitude != null ? (
              <li>
                <span>Location</span>
                <span className="end">
                  {Number(w.latitude).toFixed(5)}, {Number(w.longitude).toFixed(5)}
                </span>
              </li>
            ) : null}
            {wf.map((f) => (
              <li key={f.id}>
                <span>{f.label}</span>
                <span className="end">{showCustom(f, values[f.key])}</span>
              </li>
            ))}
          </ul>
        </section>

        {lead ? (
          <section className="section">
            <div className="section-head">
              <h2>Change the well</h2>
            </div>
            <ActionForm action={saveWell.bind(null, slug, w.id)} reset={false}>
              <div className="grid-2">
                <label className="field">
                  Name
                  <input name="name" required defaultValue={w.name} />
                </label>
                <label className="field">
                  Lease
                  <select name="lease_id" defaultValue={w.lease_id}>
                    {(leases ?? []).map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  API number
                  <input name="api" defaultValue={w.api ?? ""} />
                </label>
                <label className="field">
                  Status
                  <select name="status" defaultValue={w.status}>
                    {Object.entries(WELL_STATUS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Kind
                  <select name="kind" defaultValue={w.kind}>
                    {Object.entries(WELL_KIND).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Lift
                  <select name="lift" defaultValue={w.lift}>
                    {Object.entries(LIFT).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Pumper
                  <select name="pumper_id" defaultValue={w.pumper_id ?? ""}>
                    <option value="">Nobody</option>
                    {(staff ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Spudded
                  <input type="date" name="spud_on" defaultValue={w.spud_on ?? ""} />
                </label>
                <label className="field">
                  First production
                  <input type="date" name="first_production_on" defaultValue={w.first_production_on ?? ""} />
                </label>
                <label className="field">
                  Total depth, ft
                  <input name="total_depth" inputMode="numeric" defaultValue={w.total_depth ?? ""} />
                </label>
                <label className="field">
                  Lateral, ft
                  <input name="lateral_ft" inputMode="numeric" defaultValue={w.lateral_ft ?? ""} />
                </label>
                <label className="field">
                  Latitude
                  <input name="latitude" inputMode="decimal" defaultValue={w.latitude ?? ""} />
                </label>
                <label className="field">
                  Longitude
                  <input name="longitude" inputMode="decimal" defaultValue={w.longitude ?? ""} />
                </label>
              </div>
              <CustomInputs fields={wf} values={values} />
              <Writing setup={writing}>
                <WritingArea name="notes" label="Notes" defaultValue={w.notes} />
              </Writing>
              <div className="form-foot">
                <Submit>Save</Submit>
              </div>
            </ActionForm>
          </section>
        ) : null}
      </div>
    </>
  );
}
