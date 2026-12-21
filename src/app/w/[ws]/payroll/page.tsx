import type { Metadata } from "next";
import Link from "next/link";
import { startOffCycle, startRun } from "@/lib/act/payroll";
import { RunTag } from "@/components/bits";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { money, moneyRound, plural } from "@/lib/format";
import { depositDue, quarterOf, quarterReturnDue } from "@/lib/payroll/dates";
import { FREQUENCY, type PayrollReport } from "@/lib/payroll/types";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Payroll" };

const day = (ymd: string, year = false) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: year ? undefined : "short", month: "short", day: "numeric", year: year ? "numeric" : undefined });
const span = (a: string, b: string) => (a === b ? day(a) : `${day(a)} to ${day(b)}`);
const md = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
/** "Dec 6 to 19", or "Nov 22 to Dec 5" across a month. */
const brief = (a: string, b: string) => (a.slice(0, 7) === b.slice(0, 7) ? `${md(a)} to ${Number(b.slice(8))}` : `${md(a)} to ${md(b)}`);

export default async function Payroll({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base, today } = ctx;
  const year = Number(today.slice(0, 4));
  const quarter = quarterOf(today);

  const [{ data: settings }, { data: next }, { data: runs }, { data: people }, { data: staff }, { data: q }] = await Promise.all([
    supabase.from("payroll_settings").select("*").eq("workspace_id", ws.id).maybeSingle(),
    supabase.rpc("pay_next", { p_ws: ws.id }),
    supabase.from("pay_runs").select("*").eq("workspace_id", ws.id).order("pay_date", { ascending: false }).order("number", { ascending: false }).limit(24),
    supabase.from("employees").select("staff_id, kind, w4_on_file, pay_method, ssn_last4, bank_account_last4").eq("workspace_id", ws.id),
    supabase.from("staff").select("id, name, active").eq("workspace_id", ws.id).eq("active", true),
    supabase.rpc("payroll_report", { p_ws: ws.id, p_year: year, p_quarter: quarter }),
  ]);
  const n = next as { period_start: string; period_end: string; pay_date: string; run_id: string | null; frequency: string } | null;
  const report = q as unknown as PayrollReport | null;
  const on = new Set((people ?? []).map((p) => p.staff_id));
  const notOn = (staff ?? []).filter((s) => !on.has(s.id));
  const noW4 = (people ?? []).filter((p) => p.kind === "w2" && !p.w4_on_file).length;
  const noSsn = (people ?? []).filter((p) => !p.ssn_last4).length;
  const schedule = settings?.deposit_schedule ?? "monthly";
  const deposits = report
    ? schedule === "monthly"
      ? report.months.map((m) => ({ label: new Date(`${m.month}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long" }), due: depositDue("monthly", m.month), amount: Number(m.liability) }))
      : report.paydays.map((p) => ({ label: `Payday ${day(p.pay_date)}`, due: depositDue("semiweekly", p.pay_date), amount: Number(p.liability) }))
    : [];
  const open = (runs ?? []).filter((r) => r.status === "draft" || r.status === "approved");

  return (
    <>
      <div className="head">
        <div>
          <h1>Payroll</h1>
          <p className="lede">
            Hours come straight from the time clock. StatXD works out overtime, federal withholding, Social Security and Medicare, the Texas unemployment tax and everyone&rsquo;s deductions,
            then writes the stubs, the direct deposit file and the tax forms&rsquo; numbers.
          </p>
        </div>
        <nav className="actions" aria-label="Payroll">
          <Link href={`${base}/payroll/taxes`} className="btn ghost small">
            Tax reports
          </Link>
          <Link href={`${base}/payroll/setup`} className="btn ghost small">
            Setup and people
          </Link>
        </nav>
      </div>

      {!settings ? (
        <section className="section">
          <p className="notice">
            <strong>Payroll isn&rsquo;t set up yet.</strong> Add the business&rsquo;s EIN, pay schedule and bank, then put people on payroll.{" "}
            <Link href={`${base}/payroll/setup`}>Set up payroll</Link>
          </p>
        </section>
      ) : (
        <section className="section payday">
          <div className="payday-when">
            <span className="small quiet">{FREQUENCY[settings.frequency]}</span>
            <strong>{n ? span(n.period_start, n.period_end) : "No period yet"}</strong>
            {n ? <span>Pays {day(n.pay_date)}</span> : null}
          </div>
          <div className="payday-do">
            {n?.run_id ? (
              <Link href={`${base}/payroll/${n.run_id}`} className="btn">
                Open this run
              </Link>
            ) : (
              <ActionButton action={startRun.bind(null, slug)} className="btn" busy="Figuring pay…">
                Run payroll
              </ActionButton>
            )}
            <details className="fold">
              <summary>Pay a bonus or a final check off-cycle</summary>
              <ActionForm action={startOffCycle.bind(null, slug)} className="form inline">
                <label className="field">
                  Pay date
                  <input type="date" name="pay_date" min={today} defaultValue={today} required />
                </label>
                <Submit busy="Starting…">Start off-cycle run</Submit>
              </ActionForm>
            </details>
          </div>
        </section>
      )}

      {notOn.length || noW4 || noSsn || (settings && !settings.ein) ? (
        <ul className="issues">
          {settings && !settings.ein ? <li>The business&rsquo;s EIN isn&rsquo;t on file. Tax reports need it.</li> : null}
          {notOn.length ? (
            <li>
              {plural(notOn.length, "person on the team isn't", "people on the team aren't")} on payroll: {notOn.map((s) => s.name).join(", ")}.{" "}
              <Link href={`${base}/payroll/setup`}>Add them</Link>
            </li>
          ) : null}
          {noW4 ? <li>{plural(noW4, "employee has", "employees have")} no W-4 on file, so they&rsquo;re withheld as single with no adjustments.</li> : null}
          {noSsn ? <li>{plural(noSsn, "person is", "people are")} missing a Social Security number. W-2s and the TWC report need one.</li> : null}
        </ul>
      ) : null}

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>Pay runs</h2>
              {open.length ? <span className="aside">{plural(open.length, "run")} not paid yet</span> : null}
            </div>
            {runs?.length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Run</th>
                      <th>Status</th>
                      <th className="num">Gross</th>
                      <th className="num">Net pay</th>
                      <th className="num hide-narrow">Employer taxes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <Link href={`${base}/payroll/${r.id}`}>{r.kind === "off_cycle" ? "Off-cycle" : brief(r.period_start, r.period_end)}</Link>
                          <div className="small quiet">
                            No. {r.number}, pays {day(r.pay_date, true)}
                          </div>
                        </td>
                        <td>
                          <RunTag status={r.status} />
                        </td>
                        <td className="num">{money(r.gross)}</td>
                        <td className="num">{money(r.net)}</td>
                        <td className="num hide-narrow">{money(r.employer_taxes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">No runs yet. The first one pays the period that just ended.</p>
            )}
          </section>
        </div>

        <aside>
          {report ? (
            <section className="section">
              <div className="section-head">
                <h2>This quarter</h2>
                <Link href={`${base}/payroll/taxes`} className="aside">
                  Reports
                </Link>
              </div>
              <ul className="lines">
                <li>
                  <span>Gross pay</span>
                  <span className="end">{moneyRound(report.f941.wages)}</span>
                </li>
                <li>
                  <span>
                    Federal taxes
                    <span className="sub">Withheld and the business&rsquo;s share</span>
                  </span>
                  <span className="end">{moneyRound(report.f941.actual)}</span>
                </li>
                <li>
                  <span>
                    Texas unemployment
                    <span className="sub">{(Number(report.business.suta_rate ?? 0.027) * 100).toFixed(2)}% of the first $9,000 each</span>
                  </span>
                  <span className="end">{moneyRound(report.twc.tax)}</span>
                </li>
              </ul>
              <h3 className="small-head">Federal deposits</h3>
              {deposits.length ? (
                <ul className="lines">
                  {deposits.map((d) => (
                    <li key={d.label}>
                      <span>
                        {d.label}
                        <span className="sub">Due {day(d.due, true)}</span>
                      </span>
                      <span className="end">{money(d.amount)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty">Nothing owed yet this quarter.</p>
              )}
              <p className="small quiet" style={{ marginTop: 8 }}>
                Paid through EFTPS as a {schedule} depositor. Form 941 and the TWC report for this quarter are due {day(quarterReturnDue(year, quarter), true)}.
              </p>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
