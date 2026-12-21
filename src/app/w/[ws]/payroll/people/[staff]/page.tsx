import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addDeduction, removeDeduction, saveEmployee } from "@/lib/act/payroll";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { money, moneyRound } from "@/lib/format";
import { canSeal } from "@/lib/payroll/crypto";
import { DEDUCTIONS } from "@/lib/payroll/types";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Payroll for a person" };

export default async function PayrollPerson({ params }: { params: Promise<{ ws: string; staff: string }> }) {
  const { ws: slug, staff: staffId } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base } = ctx;
  const [{ data: e }, { data: s }, { data: p }, { data: ded }, { data: stubs }] = await Promise.all([
    supabase.from("employees").select("*").eq("staff_id", staffId).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("staff").select("name, title").eq("id", staffId).maybeSingle(),
    supabase.from("staff_pay").select("pay_type, rate").eq("staff_id", staffId).maybeSingle(),
    supabase.from("payroll_deductions").select("*").eq("staff_id", staffId).eq("active", true).order("kind"),
    supabase.from("pay_stubs").select("id, gross, net, pay_runs!inner(pay_date, status, kind)").eq("staff_id", staffId).in("pay_runs.status", ["approved", "paid"]).limit(12),
  ]);
  if (!e || !s) notFound();
  const sealing = canSeal();
  const w2 = e.kind === "w2";
  const recent = (stubs ?? []).sort((a, b) => (b.pay_runs?.pay_date ?? "").localeCompare(a.pay_runs?.pay_date ?? ""));

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/payroll`}>Payroll</Link> / <Link href={`${base}/payroll/setup`}>Setup and people</Link>
          </p>
          <h1>{s.name}</h1>
          <p className="lede">
            {s.title}. {p ? (p.pay_type === "hourly" ? `${money(p.rate)} an hour` : p.pay_type === "salary" ? `${moneyRound(p.rate)} a year` : `${Number(p.rate)}% commission`) : "No pay rate yet"}
            , set on the <Link href={`${base}/team`}>team page</Link>.
          </p>
        </div>
      </div>

      <ActionForm action={saveEmployee.bind(null, slug, staffId)} reset={false}>
        <div className="cols even">
          <section className="section">
            <div className="section-head">
              <h2>Employment</h2>
            </div>
            <div className="grid-2">
              <label className="field">
                Paid as
                <select name="kind" defaultValue={e.kind}>
                  <option value="w2">An employee (W-2)</option>
                  <option value="1099">A contractor (1099)</option>
                </select>
              </label>
              <label className="field">
                Legal name
                <input name="legal_name" defaultValue={e.legal_name || s.name} />
              </label>
            </div>
            <div className="grid-2">
              <label className="field">
                Hired
                <input type="date" name="hire_date" defaultValue={e.hire_date ?? ""} />
              </label>
              <label className="field">
                Last day
                <input type="date" name="end_date" defaultValue={e.end_date ?? ""} />
              </label>
            </div>
            <label className="field">
              Home address
              <input name="address" defaultValue={e.address} />
            </label>
            <div className="grid-3">
              <label className="field">
                City
                <input name="city" defaultValue={e.city} />
              </label>
              <label className="field">
                State
                <input name="state" maxLength={2} defaultValue={e.state} />
              </label>
              <label className="field">
                ZIP
                <input name="zip" defaultValue={e.zip} />
              </label>
            </div>
            <label className="field">
              {w2 ? "Social Security number" : "SSN or EIN, from their W-9"}
              <input name="ssn" inputMode="numeric" autoComplete="off" disabled={!sealing} />
              <span className="hint">{e.ssn_last4 ? `Ends in ${e.ssn_last4}. Leave blank to keep it.` : "Encrypted when saved; only the last four show"}</span>
            </label>
            <label className="check">
              <input type="checkbox" name="exempt" defaultChecked={e.exempt} />
              <span>Exempt from overtime (salaried managers and professionals, or commission at a service business)</span>
            </label>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Form W-4</h2>
              <span className="aside">{w2 ? "The 2020 or later form" : "Not for contractors"}</span>
            </div>
            <label className="check">
              <input type="checkbox" name="w4_on_file" defaultChecked={e.w4_on_file} />
              <span>They&rsquo;ve given us a W-4</span>
            </label>
            <label className="field">
              Step 1(c), filing status
              <select name="filing_status" defaultValue={e.filing_status}>
                <option value="single">Single or married filing separately</option>
                <option value="married">Married filing jointly</option>
                <option value="head">Head of household</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" name="step2" defaultChecked={e.step2} />
              <span>Step 2 box checked (two jobs, or a working spouse)</span>
            </label>
            <div className="grid-2">
              <label className="field">
                Step 3, credits
                <input name="credits" inputMode="decimal" defaultValue={Number(e.credits) ? String(e.credits) : ""} />
              </label>
              <label className="field">
                Step 4(a), other income
                <input name="other_income" inputMode="decimal" defaultValue={Number(e.other_income) ? String(e.other_income) : ""} />
              </label>
              <label className="field">
                Step 4(b), deductions
                <input name="deductions" inputMode="decimal" defaultValue={Number(e.deductions) ? String(e.deductions) : ""} />
              </label>
              <label className="field">
                Step 4(c), extra each check
                <input name="extra_withholding" inputMode="decimal" defaultValue={Number(e.extra_withholding) ? String(e.extra_withholding) : ""} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="no_fit" defaultChecked={e.no_fit} />
              <span>They wrote &ldquo;Exempt&rdquo; on the W-4: no federal income tax withheld this year</span>
            </label>
          </section>
        </div>

        <section className="section">
          <div className="section-head">
            <h2>How they&rsquo;re paid</h2>
          </div>
          <div className="grid-3">
            <label className="field">
              Paid by
              <select name="pay_method" defaultValue={e.pay_method}>
                <option value="direct_deposit">Direct deposit</option>
                <option value="check">Check</option>
              </select>
            </label>
            <label className="field">
              Routing number
              <input name="bank_routing" inputMode="numeric" defaultValue={e.bank_routing ?? ""} />
            </label>
            <label className="field">
              Account number
              <input name="bank_account" inputMode="numeric" autoComplete="off" disabled={!sealing} />
              <span className="hint">{e.bank_account_last4 ? `Ends in ${e.bank_account_last4}. Leave blank to keep it.` : "Encrypted when saved"}</span>
            </label>
          </div>
          <div className="grid-3">
            <label className="field">
              Account type
              <select name="bank_type" defaultValue={e.bank_type}>
                <option value="checking">Checking</option>
                <option value="savings">Savings</option>
              </select>
            </label>
            <label className="field">
              Tipped occupation code
              <input name="tip_code" defaultValue={e.tip_code} />
              <span className="hint">W-2 box 14b, for people who get tips</span>
            </label>
          </div>
        </section>
        <div className="form-foot">
          <Submit>Save</Submit>
        </div>
      </ActionForm>

      <div className="cols even">
        <section className="section">
          <div className="section-head">
            <h2>Deductions</h2>
          </div>
          {ded?.length ? (
            <ul className="lines">
              {ded.map((d) => (
                <li key={d.id}>
                  <span>
                    {d.label || DEDUCTIONS[d.kind]}
                    <span className="sub">{DEDUCTIONS[d.kind]}</span>
                  </span>
                  <span className="end">
                    {[Number(d.amount) ? `${money(d.amount)} a check` : "", Number(d.percent) ? `${Number(d.percent)}% of pay` : ""].filter(Boolean).join(" plus ")}{" "}
                    <ActionButton action={removeDeduction.bind(null, slug, d.id)} className="linkish small" confirm="Stop this deduction?">
                      Stop
                    </ActionButton>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">Nothing comes out of their pay but taxes.</p>
          )}
          <ActionForm action={addDeduction.bind(null, slug, staffId)}>
            <div className="grid-2">
              <label className="field">
                Kind
                <select name="kind" defaultValue="401k">
                  {Object.entries(DEDUCTIONS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Name on the stub
                <input name="label" />
              </label>
              <label className="field">
                Amount each check
                <input name="amount" inputMode="decimal" />
              </label>
              <label className="field">
                Or percent of pay
                <input name="percent" inputMode="decimal" />
              </label>
            </div>
            <div className="form-foot">
              <Submit className="btn ghost">Add deduction</Submit>
            </div>
          </ActionForm>
        </section>

        <section className="section">
          <div className="section-head">
            <h2>Recent pay</h2>
          </div>
          {recent.length ? (
            <ul className="lines">
              {recent.map((x) => (
                <li key={x.id}>
                  <span>
                    <Link href={`${base}/pay/${x.id}`}>
                      {new Date(`${x.pay_runs?.pay_date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}
                    </Link>
                    <span className="sub">{money(x.gross)} gross</span>
                  </span>
                  <span className="end">{money(x.net)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">No approved pay yet.</p>
          )}
        </section>
      </div>
    </>
  );
}
