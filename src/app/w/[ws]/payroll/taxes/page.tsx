import type { Metadata } from "next";
import Link from "next/link";
import { money } from "@/lib/format";
import { depositDue, quarterLabel, quarterOf, quarterReturnDue, yearEndDue } from "@/lib/payroll/dates";
import type { PayrollReport } from "@/lib/payroll/types";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Payroll tax reports" };

const day = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

function Line({ n, label, v, strong }: { n: string; label: string; v: number; strong?: boolean }) {
  return (
    <tr className={strong ? "total" : undefined}>
      <td className="line-no">{n}</td>
      <td>{label}</td>
      <td className="num">{money(v)}</td>
    </tr>
  );
}

export default async function PayrollTaxes({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ y?: string; q?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base, today } = ctx;
  const nowY = Number(today.slice(0, 4));
  const nowQ = quarterOf(today);
  const year = /^\d{4}$/.test(sp.y ?? "") ? Number(sp.y) : nowY;
  const quarter = sp.q === "0" ? null : /^[1-4]$/.test(sp.q ?? "") ? Number(sp.q) : year === nowY ? nowQ : 4;
  const { data, error } = await supabase.rpc("payroll_report", { p_ws: ws.id, p_year: year, p_quarter: quarter as number });
  if (error || !data) throw new Error(error?.message ?? "The report didn't load.");
  const r = data as unknown as PayrollReport;
  const f = r.f941;
  const n = (v: unknown) => Number(v ?? 0);
  const line5a = n(f.ss_wages) * 0.124;
  const line5b = n(f.ss_tips) * 0.124;
  const line5c = n(f.medicare_wages) * 0.029;
  const line5d = n(f.addl_medicare_wages) * 0.009;
  const line5e = line5a + line5b + line5c + line5d;
  const line6 = n(f.fit) + line5e;
  const schedule = r.business.deposit_schedule ?? "monthly";
  const prev = nowQ === 1 ? { y: nowY - 1, q: 4 } : { y: nowY, q: nowQ - 1 };
  const choices = [
    { y: nowY, q: nowQ, label: "This quarter" },
    { y: prev.y, q: prev.q, label: quarterLabel(prev.y, prev.q) },
    { y: nowY, q: 0, label: `All of ${nowY}` },
    ...(nowQ === 1 ? [{ y: nowY - 1, q: 0, label: `All of ${nowY - 1}` }] : []),
  ];
  const csv = (kind: string) => `${base}/payroll/taxes/csv/${kind}?y=${year}${quarter ? `&q=${quarter}` : ""}`;

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/payroll`}>Payroll</Link>
          </p>
          <h1>Payroll tax reports</h1>
          <p className="lede">
            {quarter ? quarterLabel(year, quarter) : `All of ${year}`}, from approved pay by pay date. These are the numbers each form asks for; file them through EFTPS, the IRS and the TWC&rsquo;s
            sites.
          </p>
        </div>
      </div>
      <nav className="actions" aria-label="Period" style={{ marginBottom: 18 }}>
        {choices.map((c) => {
          const current = c.y === year && (c.q === 0 ? quarter === null : c.q === quarter);
          return (
            <Link key={c.label} href={`${base}/payroll/taxes?y=${c.y}&q=${c.q}`} className={`btn small ${current ? "" : "ghost"}`} aria-current={current ? "page" : undefined}>
              {c.label}
            </Link>
          );
        })}
      </nav>
      {!r.business.ein ? (
        <p className="notice">
          <strong>The business&rsquo;s EIN isn&rsquo;t on file.</strong> Every one of these forms needs it. <Link href={`${base}/payroll/setup`}>Add it in setup</Link>
        </p>
      ) : null}

      {quarter ? (
        <div className="cols even">
          <section className="section">
            <div className="section-head">
              <h2>Form 941</h2>
              <span className="aside">Due {day(quarterReturnDue(year, quarter))}</span>
            </div>
            <table className="ledger form-lines">
              <tbody>
                <tr>
                  <td className="line-no">1</td>
                  <td>Employees paid for the period including the 12th of the quarter&rsquo;s last month</td>
                  <td className="num">{f.employees}</td>
                </tr>
                <Line n="2" label="Wages, tips and other pay" v={n(f.wages)} />
                <Line n="3" label="Federal income tax withheld" v={n(f.fit)} />
                <Line n="5a" label={`Taxable Social Security wages, ${money(f.ss_wages)} × 12.4%`} v={line5a} />
                <Line n="5b" label={`Taxable Social Security tips, ${money(f.ss_tips)} × 12.4%`} v={line5b} />
                <Line n="5c" label={`Taxable Medicare wages and tips, ${money(f.medicare_wages)} × 2.9%`} v={line5c} />
                <Line n="5d" label={`Wages subject to Additional Medicare, ${money(f.addl_medicare_wages)} × 0.9%`} v={line5d} />
                <Line n="5e" label="Total Social Security and Medicare" v={line5e} />
                <Line n="6" label="Total taxes before adjustments" v={line6} />
                <Line n="7" label="Fractions of cents" v={n(f.actual) - line6} />
                <Line n="10" label="Total taxes after adjustments" v={n(f.actual)} strong />
              </tbody>
            </table>
            <p className="small quiet" style={{ marginTop: 8 }}>
              Line 13 is what you deposited for the quarter, from your EFTPS history. If it matches line 10, nothing more is owed.
            </p>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Federal deposits</h2>
              <span className="aside">{schedule === "monthly" ? "Monthly depositor" : "Semiweekly depositor"}</span>
            </div>
            {(schedule === "monthly" ? r.months : r.paydays).length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>{schedule === "monthly" ? "Month" : "Payday"}</th>
                      <th>Deposit by</th>
                      <th className="num">Tax owed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule === "monthly"
                      ? r.months.map((m) => (
                          <tr key={m.month}>
                            <td>{new Date(`${m.month}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long" })}</td>
                            <td>{day(depositDue("monthly", m.month))}</td>
                            <td className="num">{money(m.liability)}</td>
                          </tr>
                        ))
                      : r.paydays.map((p) => (
                          <tr key={p.pay_date}>
                            <td>{day(p.pay_date)}</td>
                            <td>{day(depositDue("semiweekly", p.pay_date))}</td>
                            <td className="num">{money(p.liability)}</td>
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">No pay in this quarter yet.</p>
            )}

            <div className="section-head" style={{ marginTop: 22 }}>
              <h2>Texas Workforce Commission</h2>
              <span className="aside">Due {day(quarterReturnDue(year, quarter))}</span>
            </div>
            <ul className="lines">
              <li>
                <span>Total wages paid</span>
                <span className="end">{money(r.twc.wages)}</span>
              </li>
              <li>
                <span>
                  Taxable wages
                  <span className="sub">The first $9,000 per person this year</span>
                </span>
                <span className="end">{money(r.twc.taxable)}</span>
              </li>
              <li>
                <span>
                  Tax due
                  <span className="sub">At {(n(r.business.suta_rate) * 100).toFixed(2)}%</span>
                </span>
                <span className="end">{money(r.twc.tax)}</span>
              </li>
            </ul>
            <p className="small" style={{ marginTop: 8 }}>
              <a href={csv("twc")}>Wage list for the TWC report (CSV, with SSNs)</a>
            </p>
          </section>
        </div>
      ) : (
        <>
          <div className="cols even">
            <section className="section">
              <div className="section-head">
                <h2>Form 940</h2>
                <span className="aside">Due {day(yearEndDue(year))}</span>
              </div>
              <table className="ledger form-lines">
                <tbody>
                  <Line n="3" label="Total payments to employees" v={n(r.futa.wages)} />
                  <Line n="6" label="Payments over $7,000 each, plus exempt pay" v={n(r.futa.wages) - n(r.futa.taxable)} />
                  <Line n="7" label="Taxable FUTA wages" v={n(r.futa.taxable)} />
                  <Line n="8" label="FUTA tax, at 0.6%" v={n(r.futa.tax)} strong />
                </tbody>
              </table>
              <p className="small quiet" style={{ marginTop: 8 }}>
                Texas isn&rsquo;t a credit reduction state, so the full 5.4% credit applies when TWC taxes are paid on time. Deposit FUTA once it passes $500.
              </p>
            </section>
            <section className="section">
              <div className="section-head">
                <h2>Contractors, Form 1099-NEC</h2>
                <span className="aside">Due {day(yearEndDue(year))}</span>
              </div>
              {r.nec.length ? (
                <ul className="lines">
                  {r.nec.map((c) => (
                    <li key={c.staff_id}>
                      <span>
                        {c.name}
                        <span className="sub">{c.file ? "Send a 1099-NEC" : `Under ${money(r.nec_threshold)}: no form needed`}</span>
                      </span>
                      <span className="end">{money(c.paid)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty">No contractors were paid this year.</p>
              )}
            </section>
          </div>

          <section className="section">
            <div className="section-head">
              <h2>W-2s</h2>
              <span className="aside">
                To employees and the SSA by {day(yearEndDue(year))}. <a href={csv("w2")}>Download (CSV, with SSNs)</a>
              </span>
            </div>
            {r.w2.length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th className="num">1 Wages</th>
                      <th className="num">2 Fed. tax</th>
                      <th className="num">3 SS wages</th>
                      <th className="num">4 SS tax</th>
                      <th className="num">5 Medicare wages</th>
                      <th className="num">6 Medicare tax</th>
                      <th className="num">7 SS tips</th>
                      <th className="num">12 D, W, TP, TT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.w2.map((w) => (
                      <tr key={w.staff_id}>
                        <td>{w.name}</td>
                        <td className="num">{money(w.box1)}</td>
                        <td className="num">{money(w.box2)}</td>
                        <td className="num">{money(w.box3)}</td>
                        <td className="num">{money(w.box4)}</td>
                        <td className="num">{money(w.box5)}</td>
                        <td className="num">{money(w.box6)}</td>
                        <td className="num">{n(w.box7) ? money(w.box7) : ""}</td>
                        <td className="num small">
                          {[n(w.d) ? `D ${money(w.d)}` : "", n(w.w) ? `W ${money(w.w)}` : "", n(w.tp) ? `TP ${money(w.tp)}` : "", n(w.tt) ? `TT ${money(w.tt)}` : ""].filter(Boolean).join(", ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">No employees were paid this year.</p>
            )}
            <p className="small quiet" style={{ marginTop: 8 }}>
              Box 12 code TP is cash tips reported to you, and TT is the overtime premium (the half in time and a half), both new on the 2026 W-2 for the tips and overtime deductions.
            </p>
          </section>
        </>
      )}
    </>
  );
}
