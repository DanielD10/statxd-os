import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { saveReadings } from "@/lib/act/oil";
import { ActionForm, Submit } from "@/components/forms";
import { addDays } from "@/lib/format";
import { has } from "@/lib/industry";
import { DOWN, type CustomField } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Gauge sheet" };

const long = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });

/**
 * The pumper's morning: every well on one sheet, for the 24 hours ending this
 * morning. Last time's numbers sit under each box, so a fat finger stands out.
 */
export default async function Gauge({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ day?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (!has(ws.industry, "production")) redirect(base);
  const yday = addDays(today, -1);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.day ?? "") && sp.day! <= today ? sp.day! : yday;

  const [{ data: wells }, { data: now }, { data: before }, { data: cf }] = await Promise.all([
    supabase.from("wells").select("id, name, kind, status, lease:leases(name), pumper:staff(name)").eq("workspace_id", ws.id).not("status", "in", "(plugged,permitted)").order("name"),
    supabase.from("well_readings").select("*").eq("workspace_id", ws.id).eq("day", day),
    supabase.from("well_readings").select("well_id, day, oil_bbl, gas_mcf, water_bbl, tubing_psi, casing_psi").eq("workspace_id", ws.id).lt("day", day).gte("day", addDays(day, -10)).order("day", { ascending: false }),
    supabase.from("custom_fields").select("id, entity, key, label, kind, unit, options").eq("workspace_id", ws.id).eq("entity", "well_readings").eq("kind", "number").eq("active", true).order("position"),
  ]);
  const fields = (cf ?? []) as CustomField[];
  const got = new Map((now ?? []).map((r) => [r.well_id, r]));
  const last = new Map<string, NonNullable<typeof before>[number]>();
  for (const r of before ?? []) if (!last.has(r.well_id)) last.set(r.well_id, r);
  const list = (wells ?? []).sort((a, b) => (a.lease?.name ?? "").localeCompare(b.lease?.name ?? "") || a.name.localeCompare(b.name));
  const gauged = list.filter((w) => got.has(w.id)).length;

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/production`}>Production</Link>
          </p>
          <h1>Gauge sheet</h1>
          <p className="lede">
            {long(day)}: {gauged} of {list.length} wells gauged. Leave a well blank to skip it; saving a well that&rsquo;s already in corrects it.
          </p>
        </div>
        <nav className="actions" aria-label="Day">
          <Link href={`${base}/production/gauge?day=${addDays(day, -1)}`} className="btn ghost small">
            Day before
          </Link>
          {day < yday ? (
            <Link href={`${base}/production/gauge?day=${addDays(day, 1)}`} className="btn ghost small">
              Day after
            </Link>
          ) : null}
        </nav>
      </div>

      <ActionForm action={saveReadings.bind(null, slug)} reset={false}>
        <input type="hidden" name="day" value={day} />
        <div className="table-wrap">
          <table className="ledger gauge">
            <thead>
              <tr>
                <th>Well</th>
                <th className="num">Oil, bbl</th>
                <th className="num">Gas, mcf</th>
                <th className="num">Water, bbl</th>
                <th className="num">Tubing, psi</th>
                <th className="num">Casing, psi</th>
                <th className="num">Hours on</th>
                <th>Down for</th>
                {fields.map((f) => (
                  <th key={f.id} className="num">
                    {f.label}
                    {f.unit ? `, ${f.unit}` : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((w) => {
                const r = got.get(w.id);
                const p = last.get(w.id);
                const v = (x: number | null | undefined) => (x == null ? "" : String(Number(x)));
                const swd = w.kind === "disposal" || w.kind === "injection";
                const box = (k: string, val: string, was: number | null | undefined, label: string) => (
                  <td className="num">
                    <input name={`${k}_${w.id}`} inputMode="decimal" defaultValue={val} aria-label={`${w.name}, ${label}`} />
                    {was != null ? <span className="was">{Number(was).toLocaleString("en-US", { maximumFractionDigits: 1 })}</span> : null}
                  </td>
                );
                // What the boxes held when the page opened, so only the wells someone changed are saved.
                const sig = [
                  swd ? "" : v(r?.oil_bbl),
                  swd ? "" : v(r?.gas_mcf),
                  v(r?.water_bbl),
                  v(r?.tubing_psi),
                  v(r?.casing_psi),
                  r ? v(r.hours_on) : "",
                  r?.down_reason ?? "",
                  ...fields.map((f) => {
                    const c = (r?.custom as Record<string, unknown> | undefined)?.[f.key];
                    return c == null ? "" : String(c);
                  }),
                ].join("|");
                return (
                  <tr key={w.id} className={r ? "done" : undefined}>
                    <td>
                      <input type="hidden" name="well" value={w.id} />
                      <input type="hidden" name={`was_${w.id}`} value={sig} />
                      <Link href={`${base}/wells/${w.id}`}>{w.name}</Link>
                      <div className="small quiet">
                        {w.lease?.name}
                        {w.pumper?.name ? `, ${w.pumper.name}'s route` : ""}
                        {w.status !== "producing" ? `, ${w.status.replace("_", " ")}` : ""}
                      </div>
                    </td>
                    {swd ? <td className="quiet small">Disposal</td> : box("oil", v(r?.oil_bbl), p?.oil_bbl, "oil")}
                    {swd ? <td /> : box("gas", v(r?.gas_mcf), p?.gas_mcf, "gas")}
                    {box("water", v(r?.water_bbl), p?.water_bbl, swd ? "water injected" : "water")}
                    {box("tubing", v(r?.tubing_psi), p?.tubing_psi, "tubing pressure")}
                    {box("casing", v(r?.casing_psi), p?.casing_psi, "casing pressure")}
                    <td className="num">
                      <input name={`hours_${w.id}`} inputMode="decimal" defaultValue={r ? v(r.hours_on) : ""} placeholder="24" aria-label={`${w.name}, hours on`} />
                    </td>
                    <td>
                      <select name={`reason_${w.id}`} defaultValue={r?.down_reason ?? ""} aria-label={`${w.name}, down for`}>
                        {Object.entries(DOWN).map(([k, label]) => (
                          <option key={k} value={k}>
                            {k ? label : "Not down"}
                          </option>
                        ))}
                      </select>
                    </td>
                    {fields.map((f) => {
                      const c = (r?.custom as Record<string, unknown> | undefined)?.[f.key];
                      return (
                        <td key={f.id} className="num">
                          <input name={`c_${f.key}_${w.id}`} inputMode="decimal" defaultValue={c == null ? "" : String(c)} aria-label={`${w.name}, ${f.label}`} />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="small quiet">The small numbers under each box are that well&rsquo;s last reading.</p>
        <div className="form-foot">
          <Submit busy="Saving readings…">Save readings</Submit>
        </div>
      </ActionForm>
    </>
  );
}
