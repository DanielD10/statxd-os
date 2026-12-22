import type { Metadata } from "next";
import Link from "next/link";
import { money, moneyRound, plural } from "@/lib/format";
import { PERIODS, period } from "@/lib/period";
import type { Report } from "@/lib/report";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Money" };

const JOBS = ["contractor", "auto", "home_services"];
const METHOD: Record<string, string> = { card: "Card", cash: "Cash", check: "Checks", insurance: "Insurance (posted by hand)", other: "Other" };
const monthName = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });

export default async function Money({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ p?: string }> }) {
  const { ws: slug } = await params;
  const { p } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today, role } = ctx;
  const per = period(p, today);
  const [{ data, error }, { data: books }] = await Promise.all([
    supabase.rpc("money_report", { p_ws: ws.id, p_from: per.from, p_to: per.to }),
    supabase.from("books_settings").select("start_date").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  if (error || !data) throw new Error(error?.message ?? "The report didn't load.");
  const r = data as unknown as Report;
  const pay = r.labor?.total ?? 0;
  const left = Number(r.money_in.total) - Number(r.cogs.total) - pay;
  const q = `from=${per.from}&to=${per.to}`;
  const sources = [
    ...r.money_in.payments.map((x) => ({ label: METHOD[x.method] ?? x.method, sub: plural(x.count, "payment"), amount: Number(x.amount) })),
    ...(Number(r.money_in.insurance.amount) > 0 ? [{ label: "Insurance payments", sub: plural(r.money_in.insurance.count, "claim"), amount: Number(r.money_in.insurance.amount) }] : []),
    ...(Number(r.money_in.orders.amount) > 0 ? [{ label: "Orders", sub: plural(r.money_in.orders.count, "order"), amount: Number(r.money_in.orders.amount) }] : []),
  ];
  const taxed = r.sales_tax.months.some((m) => Number(m.tax) > 0);
  const lead = role === "owner" || role === "manager";

  return (
    <>
      <div className="head">
        <div>
          <h1>Money</h1>
          <p className="lede">
            {per.label}, through {new Date(`${per.to}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })}. Money in is what was actually
            received.{" "}
            {books ? (
              <>
                Rent, bills and the full profit and loss are in <Link href={`${base}/books`}>the books</Link>.
              </>
            ) : (
              <>
                For rent, bills and a full profit and loss, <Link href={`${base}/books`}>set up the books</Link>.
              </>
            )}
          </p>
        </div>
      </div>
      <nav className="actions" aria-label="Period" style={{ marginBottom: 18 }}>
        {PERIODS.map((x) => (
          <Link key={x.key} href={`${base}/money?p=${x.key}`} className={`btn small ${per.key === x.key ? "" : "ghost"}`} aria-current={per.key === x.key ? "page" : undefined}>
            {x.label}
          </Link>
        ))}
      </nav>

      <dl className="figures">
        <div>
          <dt>Money in</dt>
          <dd>{moneyRound(r.money_in.total)}</dd>
        </div>
        <div>
          <dt>Cost of goods</dt>
          <dd>{moneyRound(r.cogs.total)}</dd>
        </div>
        {r.labor ? (
          <div>
            <dt>Pay, before taxes</dt>
            <dd>{moneyRound(pay)}</dd>
          </div>
        ) : null}
        {r.labor ? (
          <div>
            <dt>Left for everything else</dt>
            <dd className={left < 0 ? "neg" : undefined}>{moneyRound(left)}</dd>
          </div>
        ) : null}
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>Where it came from</h2>
            </div>
            {sources.length ? (
              <ul className="lines">
                {sources.map((s) => (
                  <li key={s.label}>
                    <span>
                      {s.label}
                      <span className="sub">{s.sub}</span>
                    </span>
                    <span className="end">{money(s.amount)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Nothing received in this period.</p>
            )}
            {Number(r.written_off?.amount) > 0 ? (
              <p className="small quiet" style={{ marginTop: 10 }}>
                Not counted: {money(r.written_off.amount)} written off ({plural(r.written_off.count, "bill")}), settled without money coming in.
              </p>
            ) : null}
          </section>

          {taxed ? (
            <section className="section">
              <div className="section-head">
                <h2>Sales tax to file</h2>
                <span className="aside">{(Number(r.tax_rate) * 100).toFixed(2)}% rate</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th className="num">Total sales</th>
                      <th className="num">Taxable sales</th>
                      <th className="num">Tax collected</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.sales_tax.months.map((m) => (
                      <tr key={m.month}>
                        <td>{monthName(m.month)}</td>
                        <td className="num">{money(m.sales)}</td>
                        <td className="num">{money(m.taxable)}</td>
                        <td className="num">{money(m.tax)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small quiet" style={{ marginTop: 8 }}>
                In Texas, a monthly return goes to the Comptroller by the 20th of the next month. These are the numbers it asks for.
              </p>
            </section>
          ) : null}

          {r.labor ? (
            <section className="section">
              <div className="section-head">
                <h2>Pay</h2>
                <span className="aside">Hours from the time clock</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Who</th>
                      <th>Paid by</th>
                      <th className="num">Hours</th>
                      <th className="num">Gross</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.labor.people.map((x) => (
                      <tr key={x.name}>
                        <td>
                          {x.name}
                          <div className="small quiet">{x.title}</div>
                        </td>
                        <td>
                          {x.pay_type === "hourly" ? `${money(x.rate)} an hour` : x.pay_type === "salary" ? `${moneyRound(x.rate)} a year` : `${Number(x.rate)}% of their sessions`}
                        </td>
                        <td className="num">{x.pay_type === "hourly" ? Number(x.hours).toFixed(1) : ""}</td>
                        <td className="num">{money(x.gross)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small quiet" style={{ marginTop: 8 }}>Before taxes and withholding. Overtime at time and a half past 40 hours a week; salaries for the days in the period.</p>
            </section>
          ) : null}

          {r.top.length ? (
            <section className="section">
              <div className="section-head">
                <h2>{r.industry === "restaurant" || r.industry === "retail" ? "Best sellers" : JOBS.includes(r.industry) ? "Paid work, by kind of job" : "Services, by what they brought in"}</h2>
              </div>
              <ul className="lines">
                {r.top.map((t) => (
                  <li key={t.name}>
                    <span>
                      {t.name}
                      <span className="sub">
                        {r.industry === "restaurant" || r.industry === "retail" ? `${Number(t.count)} sold` : plural(Number(t.count), JOBS.includes(r.industry) ? "job" : "visit")}
                      </span>
                    </span>
                    <span className="end">{money(t.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Unpaid bills</h2>
              <Link href={`${base}/billing`} className="aside">
                See them
              </Link>
            </div>
            <ul className="lines">
              {["Not due yet", "1 to 30 days late", "31 to 60 days late", "Over 60 days late"].map((label, i) => (
                <li key={label}>
                  <span>{label}</span>
                  <span className={`end${i === 3 && r.ar.buckets[3] > 0 ? " mark" : ""}`}>{money(r.ar.buckets[i])}</span>
                </li>
              ))}
            </ul>
          </section>

          {r.cogs.lines.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Cost of goods</h2>
              </div>
              <ul className="lines">
                {r.cogs.lines.map((c) => (
                  <li key={c.category}>
                    <span>{c.category}</span>
                    <span className="end">{money(c.amount)}</span>
                  </li>
                ))}
              </ul>
              <p className="small quiet" style={{ marginTop: 8 }}>What was used or sold, at what you paid for it.</p>
            </section>
          ) : null}

          <section className="section">
            <div className="section-head">
              <h2>For your accountant</h2>
            </div>
            <ul className="lines">
              <li>
                <a href={`${base}/money/csv/journal?${q}`}>Journal entries</a>
                <span className="end small quiet">QuickBooks or Xero</span>
              </li>
              <li>
                <a href={`${base}/money/csv/payments?${q}`}>Payments received</a>
              </li>
              <li>
                <a href={`${base}/money/csv/invoices?${q}`}>Invoices</a>
              </li>
              {taxed ? (
                <li>
                  <a href={`${base}/money/csv/sales-tax?${q}`}>Sales tax by month</a>
                </li>
              ) : null}
              {lead ? (
                <li>
                  <a href={`${base}/money/csv/payroll?${q}`}>Pay for payroll</a>
                  <span className="end small quiet">Gusto, ADP</span>
                </li>
              ) : null}
              {ws.industry === "clinic" ? (
                <li>
                  <a href={`${base}/money/csv/claims?${q}`}>Insurance claims</a>
                </li>
              ) : null}
            </ul>
            <p className="small quiet" style={{ marginTop: 8 }}>Spreadsheet files for {per.label.toLowerCase()}.</p>
          </section>
        </aside>
      </div>
    </>
  );
}
