import type { Metadata } from "next";
import Link from "next/link";
import { enroll, saveSettings } from "@/lib/act/payroll";
import { addToCheck } from "@/lib/act/check";
import { CheckSection } from "@/components/check-section";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { money, moneyRound } from "@/lib/format";
import { canSeal } from "@/lib/payroll/crypto";
import { FREQUENCY } from "@/lib/payroll/types";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Payroll setup" };

export default async function PayrollSetup({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base } = ctx;
  const [{ data: s }, { data: staff }, { data: people }, { data: pay }, { data: deductions }] = await Promise.all([
    supabase.from("payroll_settings").select("*").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("staff").select("id, name, title, active").eq("workspace_id", ws.id).order("name"),
    supabase.from("employees").select("*").eq("workspace_id", ws.id),
    supabase.from("staff_pay").select("staff_id, pay_type, rate").eq("workspace_id", ws.id),
    supabase.from("payroll_deductions").select("staff_id").eq("workspace_id", ws.id).eq("active", true),
  ]);
  const emp = new Map((people ?? []).map((p) => [p.staff_id, p]));
  const rate = new Map((pay ?? []).map((p) => [p.staff_id, p]));
  const dcount = (id: string) => (deductions ?? []).filter((d) => d.staff_id === id).length;
  const sealing = canSeal();
  const checkOn = Boolean(s?.check_company) && !ws.is_demo;

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/payroll`}>Payroll</Link>
          </p>
          <h1>Payroll setup</h1>
          <p className="lede">Who the business pays as, when it pays, the bank direct deposit comes from, and each person&rsquo;s W-4 and pay.</p>
        </div>
      </div>

      {!sealing ? (
        <p className="notice">
          <strong>SSNs and bank account numbers can&rsquo;t be saved yet.</strong> They&rsquo;re encrypted with a key only the server has; add PAYROLL_ENCRYPTION_KEY to the server&rsquo;s settings
          first.
        </p>
      ) : null}

      <ActionForm action={saveSettings.bind(null, slug)} reset={false}>
        <div className="cols even">
          <section className="section">
            <div className="section-head">
              <h2>The business</h2>
              <span className="aside">As it appears on W-2s and Form 941</span>
            </div>
            <label className="field">
              Legal name
              <input name="legal_name" required defaultValue={s?.legal_name || ws.name} />
            </label>
            <div className="grid-2">
              <label className="field">
                EIN
                <input name="ein" defaultValue={s?.ein ?? ""} inputMode="numeric" />
                <span className="hint">From the IRS, like 74-1234567</span>
              </label>
              <label className="field">
                TWC account number
                <input name="twc_account" defaultValue={s?.twc_account ?? ""} />
              </label>
            </div>
            <label className="field">
              Address
              <input name="address" defaultValue={s?.address ?? ""} />
            </label>
            <div className="grid-3">
              <label className="field">
                City
                <input name="city" defaultValue={s?.city ?? ""} />
              </label>
              <label className="field">
                State
                <input name="state" maxLength={2} defaultValue={s?.state ?? "TX"} />
              </label>
              <label className="field">
                ZIP
                <input name="zip" defaultValue={s?.zip ?? ""} />
              </label>
            </div>
            <div className="grid-2">
              <label className="field">
                Texas unemployment rate, %
                <input name="suta_rate" inputMode="decimal" defaultValue={((Number(s?.suta_rate ?? 0.027) * 100).toFixed(2))} />
                <span className="hint">On the TWC&rsquo;s yearly rate notice; 2.7% for most new employers</span>
              </label>
              <label className="field">
                Federal deposits
                <select name="deposit_schedule" defaultValue={s?.deposit_schedule ?? "monthly"}>
                  <option value="monthly">Monthly</option>
                  <option value="semiweekly">Semiweekly</option>
                </select>
                <span className="hint">Monthly unless the IRS told you semiweekly</span>
              </label>
            </div>
          </section>

          <div>
            <section className="section">
              <div className="section-head">
                <h2>When you pay</h2>
              </div>
              <div className="grid-2">
                <label className="field">
                  How often
                  <select name="frequency" defaultValue={s?.frequency ?? "biweekly"}>
                    {Object.entries(FREQUENCY).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  A period&rsquo;s last day
                  <input type="date" name="period_anchor" defaultValue={s?.period_anchor ?? ""} />
                  <span className="hint">Any one, for weekly or every-two-weeks pay</span>
                </label>
              </div>
              <label className="field">
                Days from the end of a period to payday
                <input name="pay_delay" inputMode="numeric" defaultValue={String(s?.pay_delay ?? 4)} />
                <span className="hint">A weekend payday moves back to Friday</span>
              </label>
            </section>

            <section className="section" id="bank">
              <div className="section-head">
                <h2>Bank for direct deposit</h2>
              </div>
              <div className="grid-2">
                <label className="field">
                  Bank
                  <input name="bank_name" defaultValue={s?.bank_name ?? ""} />
                </label>
                <label className="field">
                  ACH company ID
                  <input name="ach_company_id" defaultValue={s?.ach_company_id ?? ""} />
                  <span className="hint">Your bank gives you this, often 1 and the EIN</span>
                </label>
              </div>
              <div className="grid-3">
                <label className="field">
                  Routing number
                  <input name="bank_routing" inputMode="numeric" defaultValue={s?.bank_routing ?? ""} />
                </label>
                <label className="field">
                  Account number
                  <input name="bank_account" inputMode="numeric" autoComplete="off" disabled={!sealing} />
                  <span className="hint">{s?.bank_account_last4 ? `Ends in ${s.bank_account_last4}. Leave blank to keep it.` : "Encrypted when saved"}</span>
                </label>
                <label className="field">
                  Account type
                  <select name="bank_type" defaultValue={s?.bank_type ?? "checking"}>
                    <option value="checking">Checking</option>
                    <option value="savings">Savings</option>
                  </select>
                </label>
              </div>
              <label className="check">
                <input type="checkbox" name="ach_balanced" defaultChecked={s?.ach_balanced ?? false} />
                <span>My bank wants the file to include the offsetting debit from this account</span>
              </label>
            </section>
          </div>
        </div>
        <div className="form-foot">
          <Submit>Save payroll setup</Submit>
        </div>
      </ActionForm>

      <CheckSection ctx={ctx} />

      <section className="section" style={{ marginTop: 34 }}>
        <div className="section-head">
          <h2>People</h2>
          <span className="aside">
            Pay rates are set on the <Link href={`${base}/team`}>team page</Link>
          </span>
        </div>
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Who</th>
                <th>Pay</th>
                <th>W-4</th>
                <th>Paid by</th>
                <th>SSN</th>
                <th className="num">Deductions</th>
                {checkOn ? <th>Check</th> : null}
                <th />
              </tr>
            </thead>
            <tbody>
              {(staff ?? [])
                .filter((x) => x.active || emp.has(x.id))
                .map((x) => {
                  const e = emp.get(x.id);
                  const p = rate.get(x.id);
                  return (
                    <tr key={x.id}>
                      <td>
                        {e ? <Link href={`${base}/payroll/people/${x.id}`}>{x.name}</Link> : x.name}
                        <div className="small quiet">
                          {x.title}
                          {e?.kind === "1099" ? ", contractor" : ""}
                          {!x.active ? ", no longer here" : ""}
                        </div>
                      </td>
                      <td>{p ? (p.pay_type === "hourly" ? `${money(p.rate)} an hour` : p.pay_type === "salary" ? `${moneyRound(p.rate)} a year` : `${Number(p.rate)}% commission`) : <span className="quiet">Not set</span>}</td>
                      <td>{e ? e.kind === "1099" ? <span className="quiet">W-9 instead</span> : e.w4_on_file ? "On file" : <span className="tag wait">missing</span> : ""}</td>
                      <td>{e ? (e.pay_method === "direct_deposit" ? `Deposit, ${e.bank_type} ${e.bank_account_last4 ? `ending ${e.bank_account_last4}` : ""}` : "Check") : ""}</td>
                      <td>{e ? (e.ssn_last4 ? `Ends in ${e.ssn_last4}` : <span className="tag wait">missing</span>) : ""}</td>
                      <td className="num">{e ? dcount(x.id) || "" : ""}</td>
                      {checkOn ? (
                        <td>
                          {e ? (
                            e.check_employee ? (
                              <>
                                <span className={`tag ${e.check_onboard === "completed" ? "ok" : e.check_onboard === "needs_attention" ? "wait" : "bad"}`}>
                                  {e.check_onboard === "completed" ? "Ready" : e.check_onboard === "needs_attention" ? "Needs a look" : "Setup not done"}
                                </span>
                                {e.check_onboard !== "completed" ? (
                                  <ActionForm action={addToCheck.bind(null, slug, x.id)} reset={false} className="form tight">
                                    <Submit className="btn ghost small" busy="Making a link…">
                                      Setup link
                                    </Submit>
                                  </ActionForm>
                                ) : null}
                              </>
                            ) : (
                              <ActionForm action={addToCheck.bind(null, slug, x.id)} reset={false} className="form tight">
                                <Submit className="btn ghost small" busy="Adding…">
                                  Add to Check
                                </Submit>
                              </ActionForm>
                            )
                          ) : null}
                        </td>
                      ) : null}
                      <td>
                        {e ? (
                          <Link href={`${base}/payroll/people/${x.id}`} className="btn ghost small">
                            Edit
                          </Link>
                        ) : (
                          <span className="actions">
                            <ActionButton action={enroll.bind(null, slug, x.id, "w2")} className="btn small">
                              Add as employee
                            </ActionButton>
                            <ActionButton action={enroll.bind(null, slug, x.id, "1099")} className="btn ghost small">
                              As contractor
                            </ActionButton>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
