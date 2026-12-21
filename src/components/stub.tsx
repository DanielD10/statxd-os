import { money } from "@/lib/format";
import type { StubView } from "@/lib/payroll/types";

const day = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
/** "4800 Fredericksburg Rd, San Antonio, TX 78229" */
const place = (a: { address: string; city: string; state: string; zip: string }) =>
  [a.address, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const STATUS: Record<string, string> = { single: "Single or married filing separately", married: "Married filing jointly", head: "Head of household" };

/** A pay stub laid out the way people expect one: earnings, taxes, deductions, net, year to date. */
export function Stub({ v }: { v: StubView }) {
  const { stub: s, run: r, business: b, employee: e, ytd } = v;
  const contractor = s.kind === "1099";
  const taxes = [
    { label: "Federal income tax", now: Number(s.fit), ytd: Number(ytd.fit) },
    { label: "Social Security", now: Number(s.ss), ytd: Number(ytd.ss) },
    { label: Number(s.addl_medicare) ? "Medicare, with the additional 0.9%" : "Medicare", now: Number(s.medicare) + Number(s.addl_medicare), ytd: Number(ytd.medicare) },
  ];
  const takenOut = Number(s.fit) + Number(s.ss) + Number(s.medicare) + Number(s.addl_medicare) + Number(s.pretax) + Number(s.post_tax);

  return (
    <article className="stub">
      <header>
        <div>
          <strong>{b.legal_name}</strong>
          <span>{place(b)}</span>
          {b.ein ? <span>EIN {b.ein}</span> : null}
        </div>
        <div className="stub-when">
          <strong>{contractor ? "Payment statement" : "Earnings statement"}</strong>
          <span>Pay date {day(r.pay_date)}</span>
          <span>{r.kind === "off_cycle" ? "Off-cycle pay" : `Period ${day(r.period_start)} to ${day(r.period_end)}`}</span>
          <span>{s.pay_method === "direct_deposit" ? `Direct deposit${e.bank_last4 ? ` to account ending ${e.bank_last4}` : ""}` : s.check_number ? `Check ${s.check_number}` : "Paid by check"}</span>
        </div>
      </header>

      <div className="stub-who">
        <div>
          <strong>{e.legal_name}</strong>
          <span>{place(e)}</span>
        </div>
        <div>
          {e.ssn_last4 ? <span>{contractor ? "Tax ID" : "SSN"} ending {e.ssn_last4}</span> : null}
          {!contractor ? <span>{e.w4_on_file ? STATUS[e.filing_status] : "No W-4 on file"}</span> : null}
        </div>
      </div>

      <table className="stub-table">
        <thead>
          <tr>
            <th>Earnings</th>
            <th className="num">Hours</th>
            <th className="num">Rate</th>
            <th className="num">This period</th>
            <th className="num">Year to date</th>
          </tr>
        </thead>
        <tbody>
          {s.earnings.map((x, i) => (
            <tr key={`${x.label}-${i}`}>
              <td>{x.label}</td>
              <td className="num">{x.hours ? Number(x.hours).toFixed(2) : ""}</td>
              <td className="num">{x.rate ? money(x.rate) : ""}</td>
              <td className="num">{money(x.amount)}</td>
              <td />
            </tr>
          ))}
          <tr className="total">
            <td>Gross pay</td>
            <td />
            <td />
            <td className="num">{money(s.gross)}</td>
            <td className="num">{money(ytd.gross)}</td>
          </tr>
        </tbody>
      </table>

      {!contractor ? (
        <div className="stub-two">
          <table className="stub-table">
            <thead>
              <tr>
                <th>Taxes withheld</th>
                <th className="num">This period</th>
                <th className="num">Year to date</th>
              </tr>
            </thead>
            <tbody>
              {taxes.map((t) => (
                <tr key={t.label}>
                  <td>{t.label}</td>
                  <td className="num">{money(t.now)}</td>
                  <td className="num">{money(t.ytd)}</td>
                </tr>
              ))}
              <tr>
                <td>Texas income tax</td>
                <td className="num quiet" colSpan={2}>
                  Texas has none
                </td>
              </tr>
            </tbody>
          </table>
          <table className="stub-table">
            <thead>
              <tr>
                <th>Deductions</th>
                <th className="num">This period</th>
                <th className="num">Year to date</th>
              </tr>
            </thead>
            <tbody>
              {s.deductions.length ? (
                s.deductions.map((x, i) => (
                  <tr key={`${x.label}-${i}`}>
                    <td>
                      {x.label}
                      {x.pretax ? <span className="quiet">, before taxes</span> : null}
                    </td>
                    <td className="num">{money(x.amount)}</td>
                    <td />
                  </tr>
                ))
              ) : (
                <tr>
                  <td className="quiet">None</td>
                  <td />
                  <td />
                </tr>
              )}
              <tr className="total">
                <td>All deductions</td>
                <td className="num">{money(Number(s.pretax) + Number(s.post_tax))}</td>
                <td className="num">{money(Number(ytd.pretax) + Number(ytd.post_tax))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="stub-net">
        <div>
          {!contractor ? (
            <span>
              {money(s.gross)} gross, less {money(takenOut)} in taxes and deductions
              {Number(s.tips) ? `, less ${money(s.tips)} in cash tips already received` : ""}
              {Number(s.reimbursements) ? `, plus ${money(s.reimbursements)} reimbursed` : ""}
            </span>
          ) : Number(s.reimbursements) ? (
            <span>Includes {money(s.reimbursements)} reimbursed</span>
          ) : null}
        </div>
        <div>
          <span>Net pay</span>
          <strong>{money(s.net)}</strong>
          <span className="small">{money(ytd.net)} this year</span>
        </div>
      </div>

      {!contractor ? (
        <p className="stub-foot">
          Paid by {b.legal_name} on top of this pay, not taken from it: Social Security {money(s.employer_ss)}, Medicare {money(s.employer_medicare)}, federal unemployment{" "}
          {money(s.futa)}, Texas unemployment {money(s.suta)}.
        </p>
      ) : (
        <p className="stub-foot">Nothing is withheld for contractors. Payments of $2,000 or more this year are reported on Form 1099-NEC.</p>
      )}
    </article>
  );
}
