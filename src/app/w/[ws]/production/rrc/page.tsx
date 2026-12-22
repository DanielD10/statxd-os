import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { markPrFiled, preparePr, savePr, savePrSettings } from "@/lib/act/oil";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { dateYear } from "@/lib/format";
import { has } from "@/lib/industry";
import { currentCycle, FLARE_REMARKS, GAS_CODES, LIQ_CODES, prProblems } from "@/lib/rrc";
import { loadWorkspace } from "@/lib/workspace";
import { loadPr, type PrRow } from "./load";

export const metadata: Metadata = { title: "Form PR" };

const whole = (n: number) => Number(n).toLocaleString("en-US");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (c: string) => `${MONTHS[Number(c.slice(5, 7)) - 1]} ${c.slice(0, 4)}`;
const shift = (c: string, by: number) => {
  const d = new Date(Date.UTC(Number(c.slice(0, 4)), Number(c.slice(5, 7)) - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
// The last working day of the month after: when the report is due.
const dueOn = (c: string) => {
  const d = new Date(Date.UTC(Number(c.slice(0, 4)), Number(c.slice(5, 7)) + 1, 0));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/**
 * The Railroad Commission's monthly production report: what each lease made, from the gauge sheet,
 * where it went, and what's left in the tanks. Checked lease by lease, then written as the RRC's file.
 */
export default async function FormPr({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ m?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { ws, base, today, role } = ctx;
  if (!has(ws.industry, "production")) redirect(base);
  if (!["owner", "manager", "billing"].includes(role)) redirect(`${base}/production`);
  const due = currentCycle(today);
  const cycle = /^\d{4}-\d{2}$/.test(sp.m ?? "") && sp.m! <= due ? sp.m! : due;
  const { reports, settings } = await loadPr(ctx, cycle);
  const problems = prProblems(settings, reports);
  const filed = reports.length > 0 && reports.every((r) => r.filed_at);
  const lead = role === "owner" || role === "manager";

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/production`}>Production</Link>
          </p>
          <h1>Form PR, {monthName(cycle)}</h1>
          <p className="lede">
            {filed
              ? `Filed ${dateYear(reports[0].filed_at!, ws.timezone)}.`
              : `Due to the Railroad Commission by noon on ${dateYear(dueOn(cycle))}${cycle === due ? "" : ", so it's late now"}. Check each lease against the tank gauges and run tickets, then upload the file in the RRC Online System.`}
          </p>
        </div>
        <nav className="actions" aria-label="Month">
          <Link className="btn ghost small" href={`${base}/production/rrc?m=${shift(cycle, -1)}`}>
            Month before
          </Link>
          {cycle < due ? (
            <Link className="btn ghost small" href={`${base}/production/rrc?m=${shift(cycle, 1)}`}>
              Month after
            </Link>
          ) : null}
        </nav>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {!filed ? (
            <p style={{ marginBottom: 18 }}>
              <ActionButton action={preparePr.bind(null, slug, cycle)} className="btn" busy="Working it out…">
                {reports.length ? "Update from the gauge sheet" : "Work it out from the gauge sheet"}
              </ActionButton>
            </p>
          ) : null}
          {reports.map((r) => (
            <PrLease key={r.id} r={r} slug={slug} locked={!!r.filed_at} />
          ))}
          {!reports.length ? <p className="empty">Nothing worked out for {monthName(cycle)} yet.</p> : null}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>The file</h2>
            </div>
            {problems.length ? (
              <ul className="pr-problems">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : (
              <p className="status ok">Every lease balances. The file is ready.</p>
            )}
            <p>
              {problems.length ? (
                <span className="btn" aria-disabled="true">
                  Download the RRC file
                </span>
              ) : (
                <a className="btn" href={`${base}/production/rrc/file?cycle=${cycle}`} download>
                  Download the RRC file
                </a>
              )}
            </p>
            <p className="small quiet">Upload it under Production Reports in the RRC Online System. Then mark it filed here, which locks the month.</p>
            {!problems.length && !filed ? (
              <ActionButton action={markPrFiled.bind(null, slug, cycle)} className="btn ghost small" confirm={`Mark ${monthName(cycle)} as filed with the RRC? It locks the month.`}>
                It&rsquo;s uploaded: mark it filed
              </ActionButton>
            ) : null}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Who files</h2>
            </div>
            {lead ? (
              <ActionForm action={savePrSettings.bind(null, slug)} reset={false} className="form tight">
                <label className="field">
                  RRC operator number
                  <input name="operator" inputMode="numeric" maxLength={6} defaultValue={settings?.rrc_operator ?? ""} placeholder="123456" />
                </label>
                <label className="field">
                  RRC Online user ID
                  <input name="agent_id" maxLength={9} defaultValue={settings?.rrc_agent_id ?? ""} />
                </label>
                <label className="field">
                  Name
                  <input name="agent_name" maxLength={50} defaultValue={settings?.rrc_agent_name ?? ""} />
                </label>
                <div className="grid-2">
                  <label className="field">
                    Email
                    <input name="agent_email" type="email" maxLength={50} defaultValue={settings?.rrc_agent_email ?? ""} />
                  </label>
                  <label className="field">
                    Phone
                    <input name="phone" inputMode="tel" defaultValue={settings?.rrc_agent_phone ?? ""} />
                  </label>
                </div>
                <div className="form-foot">
                  <Submit>Save</Submit>
                </div>
              </ActionForm>
            ) : (
              <p className="small">
                Operator {settings?.rrc_operator || "not set"}. Filed by {settings?.rrc_agent_name || "nobody yet"}.
              </p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}

function PrLease({ r, slug, locked }: { r: PrRow; slug: string; locked: boolean }) {
  const gasOut = Object.values(r.gas_disp).reduce<number>((s, v) => s + Number(v), 0);
  const liqOut = Object.values(r.liq_disp).reduce<number>((s, v) => s + Number(v), 0);
  const gasOk = gasOut === r.gas_produced;
  const liqOk = r.beginning_storage + r.liq_produced === liqOut + r.ending_storage;
  return (
    <section className="section pr-lease">
      <div className="section-head">
        <h2>
          {r.lease.name}
          <span className="sub">
            {r.lease_type === "O" ? "Oil lease" : "Gas well"} {r.lease.rrc_number || "with no RRC number"}, district {r.lease.district || "not set"}
          </span>
        </h2>
        <span className="aside">{locked ? <span className="tag ok">filed</span> : r.checked && gasOk && liqOk ? <span className="tag ok">balances</span> : <span className="tag wait">to check</span>}</span>
      </div>
      <ActionForm action={savePr.bind(null, slug, r.id)} reset={false} className="form tight">
        <fieldset disabled={locked} className="pr-grid">
          <div className="pr-col">
            <h3>{r.lease_type === "O" ? "Oil" : "Condensate"}, bbl</h3>
            <p className="pr-line">
              <span>In the tanks at the start</span>
              <b>{whole(r.beginning_storage)}</b>
            </p>
            <p className="pr-line">
              <span>Produced</span>
              <b>{whole(r.liq_produced)}</b>
            </p>
            {LIQ_CODES.map((c) => (
              <label key={c.code} className="pr-in">
                <span>
                  {c.label} <span className="quiet small">({c.code})</span>
                </span>
                <input name={`l_${c.code}`} inputMode="numeric" defaultValue={r.liq_disp[c.code] ? String(r.liq_disp[c.code]) : ""} />
              </label>
            ))}
            <label className="pr-in">
              <span>Other, explained</span>
              <input name="r_liq75" maxLength={50} defaultValue={r.remarks.liq75 ?? ""} />
            </label>
            <label className="pr-in">
              <span>
                <b>In the tanks at the end</b>
              </span>
              <input name="ending" inputMode="numeric" defaultValue={String(r.ending_storage)} required />
            </label>
            {!liqOk ? <p className="status error small">Doesn&rsquo;t balance yet.</p> : null}
          </div>
          <div className="pr-col">
            <h3>{r.lease_type === "O" ? "Casinghead gas" : "Gas"}, mcf</h3>
            <p className="pr-line">
              <span>Produced</span>
              <b>{whole(r.gas_produced)}</b>
            </p>
            {GAS_CODES.map((c) => (
              <label key={c.code} className="pr-in">
                <span>
                  {c.label} <span className="quiet small">({c.code})</span>
                </span>
                <input name={`g_${c.code}`} inputMode="numeric" defaultValue={r.gas_disp[c.code] ? String(r.gas_disp[c.code]) : ""} />
              </label>
            ))}
            {(["gas10", "gas11"] as const).map((k) => (
              <label key={k} className="pr-in">
                <span>Why it was {k === "gas10" ? "flared" : "vented"}</span>
                <select name={`r_${k}`} defaultValue={r.remarks[k] ?? ""}>
                  <option value="">None</option>
                  {Object.entries(FLARE_REMARKS).map(([code, label]) => (
                    <option key={code} value={code}>
                      {code}: {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {!gasOk ? <p className="status error small">Doesn&rsquo;t balance yet.</p> : null}
          </div>
        </fieldset>
        {!locked ? (
          <div className="form-foot">
            <Submit className="btn small">{r.checked ? "Save" : "Checked: save it"}</Submit>
          </div>
        ) : null}
      </ActionForm>
    </section>
  );
}
