import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { savePrices } from "@/lib/act/oil";
import { ActionForm, Submit } from "@/components/forms";
import { Trend } from "@/components/trend";
import { addDays, money, moneyRound } from "@/lib/format";
import { has } from "@/lib/industry";
import { change, DOWN, one, pct, whole, type ProductionReport } from "@/lib/oil";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Production" };

const WINDOWS = [
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
  { key: "month", label: "This month", days: 0 },
  { key: "last", label: "Last month", days: -1 },
] as const;

function windowFor(key: string | undefined, today: string) {
  const yday = addDays(today, -1);
  const w = WINDOWS.find((x) => x.key === key) ?? WINDOWS[1];
  if (w.key === "month") return { ...w, from: `${yday.slice(0, 8)}01`, to: yday };
  if (w.key === "last") {
    const first = `${today.slice(0, 8)}01`;
    const end = addDays(first, -1);
    return { ...w, from: `${end.slice(0, 8)}01`, to: end };
  }
  return { ...w, from: addDays(yday, -(w.days - 1)), to: yday };
}

export default async function Production({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ w?: string }> }) {
  const { ws: slug } = await params;
  const { w: wkey } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, role } = ctx;
  if (!has(ws.industry, "production")) redirect(base);
  const win = windowFor(wkey, today);
  const { data, error } = await supabase.rpc("production_report", { p_ws: ws.id, p_from: win.from, p_to: win.to });
  if (error || !data) throw new Error(error?.message ?? "The report didn't load.");
  const r = data as unknown as ProductionReport;
  const days = r.days || 1;
  const lead = role === "owner" || role === "manager";
  const priced = Number(r.prices.oil) > 0 || Number(r.prices.gas) > 0;
  const val = r.leases.reduce((t, l) => ({ gross: t.gross + Number(l.gross), royalty: t.royalty + Number(l.royalty), tax: t.tax + Number(l.tax), net: t.net + Number(l.net) }), {
    gross: 0,
    royalty: 0,
    tax: 0,
    net: 0,
  });
  // A day's average over the days that were gauged; compared only when the days before were gauged too.
  const curDays = Math.max(Number(r.totals.days) || 0, 1);
  const prevDays = Number(r.previous.days) || 0;
  const comparable = prevDays >= days * 0.8;
  const fig = (label: string, now: number, before: number, unit: string) => {
    const c = comparable ? change(now / curDays, before / prevDays) : null;
    return (
      <div>
        <dt>{label}</dt>
        <dd>
          {whole(now / curDays)}
          <span className="unit"> {unit}/d</span>
        </dd>
        {c ? <span className={`delta ${c.down ? "down" : "up"}`}>{c.text} on the {days} days before</span> : null}
      </div>
    );
  };
  const series = (k: "oil" | "gas" | "water") => r.daily.map((d) => ({ day: d.day, value: Number(d[k]) }));

  return (
    <>
      <div className="head">
        <div>
          <h1>Production</h1>
          <p className="lede">
            {win.label}, through {new Date(`${r.to}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })}, from the daily gauge sheet. Averages are
            per day; barrels of oil equivalent count {Number(r.prices.boe_mcf)} mcf of gas as a barrel.
          </p>
        </div>
        <div className="actions">
          <Link href={`${base}/production/gauge`} className="btn">
            Gauge sheet
          </Link>
          <Link href={`/field/${slug}`} className="btn ghost">
            Field app
          </Link>
          {["owner", "manager", "billing"].includes(ctx.role) ? (
            <Link href={`${base}/production/rrc`} className="btn ghost">
              Form PR
            </Link>
          ) : null}
        </div>
      </div>
      <nav className="actions" aria-label="Period" style={{ marginBottom: 18 }}>
        {WINDOWS.map((x) => (
          <Link key={x.key} href={`${base}/production?w=${x.key}`} className={`btn small ${win.key === x.key ? "" : "ghost"}`} aria-current={win.key === x.key ? "page" : undefined}>
            {x.label}
          </Link>
        ))}
      </nav>

      <dl className="figures">
        {fig("Oil", Number(r.totals.oil), Number(r.previous.oil), "bbl")}
        {fig("Gas", Number(r.totals.gas), Number(r.previous.gas), "mcf")}
        {fig("Water", Number(r.totals.water), Number(r.previous.water), "bbl")}
        {fig("Oil equivalent", Number(r.totals.boe), Number(r.previous.boe), "BOE")}
        <div>
          <dt>Uptime</dt>
          <dd>{pct(r.totals.uptime)}</dd>
          <span className="delta">of the hours in the day</span>
        </div>
      </dl>

      {r.flags.length ? (
        <section className="section">
          <div className="section-head">
            <h2>Needs a look</h2>
            <span className="aside">
              From the {new Date(`${r.yesterday}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })} gauge sheet against each well&rsquo;s week
            </span>
          </div>
          <ul className="issues">
            {r.flags.map((f) => (
              <li key={`${f.well_id}-${f.kind}`} className={f.kind === "missing" || f.kind === "pressure" ? "warning" : "error"}>
                <Link href={`${base}/wells/${f.well_id}`}>{f.name}</Link>: {f.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="trends">
        <section className="section">
          <div className="section-head">
            <h2>Oil, bbl a day</h2>
          </div>
          <Trend points={series("oil")} unit="bbl" label="Oil, barrels a day" idle={`${whole(r.totals.oil)} bbl in the period`} />
        </section>
        <section className="section">
          <div className="section-head">
            <h2>Gas, mcf a day</h2>
          </div>
          <Trend points={series("gas")} unit="mcf" label="Gas, mcf a day" idle={`${whole(r.totals.gas)} mcf in the period`} />
        </section>
        <section className="section">
          <div className="section-head">
            <h2>Water, bbl a day</h2>
          </div>
          <Trend points={series("water")} unit="bbl" label="Water, barrels a day" idle={`${whole(r.totals.water)} bbl made, ${whole(r.disposed)} disposed`} />
        </section>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>Wells</h2>
          <span className="aside">Best first, by oil equivalent</span>
        </div>
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Well</th>
                <th className="num">Oil</th>
                <th className="num">Gas</th>
                <th className="num">Water</th>
                <th className="num">BOE a day</th>
                <th className="num">Change</th>
                <th className="num">Water cut</th>
                <th className="num">GOR</th>
                <th className="num">Uptime</th>
              </tr>
            </thead>
            <tbody>
              {r.wells.map((w) => {
                const c = change(Number(w.boe_day), w.prev_boe_day);
                return (
                  <tr key={w.id}>
                    <td>
                      <Link href={`${base}/wells/${w.id}`}>{w.name}</Link>
                      <div className="small quiet">{w.lease}</div>
                    </td>
                    <td className="num">{whole(w.oil)}</td>
                    <td className="num">{whole(w.gas)}</td>
                    <td className="num">{whole(w.water)}</td>
                    <td className="num">{one(w.boe_day)}</td>
                    <td className={`num ${c?.down ? "neg" : ""}`}>{c?.text ?? ""}</td>
                    <td className="num">{pct(w.water_cut)}</td>
                    <td className="num">{w.gor ? whole(w.gor) : ""}</td>
                    <td className="num">{pct(w.uptime)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="small quiet" style={{ marginTop: 8 }}>
          Totals in barrels and mcf for the period. Change is each well&rsquo;s daily average against the {days} days before. GOR is standard cubic feet of gas per barrel of oil.
        </p>
      </section>

      <div className="cols">
        <section className="section" style={{ minWidth: 0 }}>
          <div className="section-head">
            <h2>What it&rsquo;s worth, by lease</h2>
            <span className="aside">
              {priced ? `At ${money(r.prices.oil)} a barrel and ${money(r.prices.gas)} an mcf` : "Set prices to see values"}
            </span>
          </div>
          {priced ? (
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Lease</th>
                    <th className="num">Gross value</th>
                    <th className="num">Royalty owners</th>
                    <th className="num">Production tax</th>
                    <th className="num">Your share</th>
                  </tr>
                </thead>
                <tbody>
                  {r.leases.map((l) => (
                    <tr key={l.id}>
                      <td>
                        {l.name}
                        <div className="small quiet">{l.field}</div>
                      </td>
                      <td className="num">{moneyRound(l.gross)}</td>
                      <td className="num">{moneyRound(l.royalty)}</td>
                      <td className="num">{moneyRound(l.tax)}</td>
                      <td className="num">{moneyRound(l.net)}</td>
                    </tr>
                  ))}
                  <tr className="total">
                    <td>All leases</td>
                    <td className="num">{moneyRound(val.gross)}</td>
                    <td className="num">{moneyRound(val.royalty)}</td>
                    <td className="num">{moneyRound(val.tax)}</td>
                    <td className="num">{moneyRound(val.net)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}
          <p className="small quiet" style={{ marginTop: 8 }}>
            Texas production tax is 4.6% of oil&rsquo;s value and 7.5% of gas&rsquo;s, plus the oil-field cleanup fees. Your share is after the tax, at each lease&rsquo;s net revenue
            interest. Prices are the ones you set here, not a market quote.
          </p>
          {lead ? (
            <ActionForm action={savePrices.bind(null, slug)} className="form inline" reset={false}>
              <label className="field">
                Oil, $ a barrel
                <input name="oil_price" inputMode="decimal" defaultValue={Number(r.prices.oil) ? String(r.prices.oil) : ""} />
              </label>
              <label className="field">
                Gas, $ an mcf
                <input name="gas_price" inputMode="decimal" defaultValue={Number(r.prices.gas) ? String(r.prices.gas) : ""} />
              </label>
              <Submit className="btn ghost small">Use these prices</Submit>
            </ActionForm>
          ) : null}
        </section>

        <aside>
          {r.downtime.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Hours down</h2>
              </div>
              <ul className="lines">
                {r.downtime.map((d) => (
                  <li key={d.reason}>
                    <span>{DOWN[d.reason] ?? d.reason.replace(/^./, (c) => c.toUpperCase())}</span>
                    <span className="end">{whole(d.hours)} h</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {r.fields.length > 1 ? (
            <section className="section">
              <div className="section-head">
                <h2>By field</h2>
              </div>
              <ul className="lines">
                {r.fields.map((f) => (
                  <li key={f.name}>
                    <span>
                      {f.name}
                      <span className="sub">
                        {whole(f.gas)} mcf, {whole(f.water)} bbl water
                      </span>
                    </span>
                    <span className="end">{whole(f.oil)} bbl</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {r.custom.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Your own readings</h2>
              </div>
              <ul className="lines">
                {r.custom.map((c) => (
                  <li key={c.key}>
                    <span>
                      {c.label}
                      <span className="sub">
                        {one(c.avg)} {c.unit} a well a day
                      </span>
                    </span>
                    <span className="end">
                      {one(c.total)} {c.unit} in all
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
