import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { refreshRunFromCheck, sendRunToCheck } from "@/lib/act/check";
import { runChange } from "@/lib/act/payroll";
import { RunTag } from "@/components/bits";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { money, plural } from "@/lib/format";
import { ITEM, type Earning } from "@/lib/payroll/types";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Pay run" };

const day = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
const short = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const hrs = (n: number) => (n ? Number(n).toFixed(2) : "");
const WORD: Record<string, string> = {
  regular: "hours",
  overtime: "overtime",
  salary: "salary",
  commission: "commission",
  bonus: "bonus",
  tips: "cash tips",
  reimbursement: "reimbursement",
  other: "other pay",
};
const kinds = (earn: Earning[]) => {
  const words = [...new Set(earn.map((e) => WORD[e.kind] ?? e.kind))];
  return words.length ? words.join(", ").replace(/^./, (c) => c.toUpperCase()) : "";
};

const CHECK_STATUS: Record<string, string> = {
  draft: "Not sent",
  pending: "With Check",
  processing: "Paying",
  paid: "Paid by Check",
  partially_paid: "Partly paid",
  failed: "Bank debit failed",
};

export default async function PayRun({ params }: { params: Promise<{ ws: string; run: string }> }) {
  const { ws: slug, run: runId } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base, today } = ctx;

  const { data: r } = await supabase.from("pay_runs").select("*").eq("id", runId).eq("workspace_id", ws.id).maybeSingle();
  if (!r) notFound();
  const [{ data: stubs }, { data: items }, { data: people }, { data: settings }] = await Promise.all([
    supabase.from("pay_stubs").select("*, staff(name, title)").eq("run_id", r.id),
    supabase.from("pay_run_items").select("*, staff(name)").eq("run_id", r.id).order("kind"),
    supabase.from("employees").select("staff_id, kind, staff(name, active)").eq("workspace_id", ws.id),
    supabase.from("payroll_settings").select("bank_routing, bank_account_last4, ach_company_id, check_status").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  const rows = (stubs ?? []).sort((a, b) => (a.staff?.name ?? "").localeCompare(b.staff?.name ?? ""));
  const draft = r.status === "draft";
  const deposits = rows.filter((s) => s.pay_method === "direct_deposit" && Number(s.net) > 0);
  const checks = rows.filter((s) => s.pay_method === "check" && Number(s.net) > 0);
  const contractors = rows.filter((s) => s.kind === "1099");
  const withheld = rows.reduce((t, s) => t + Number(s.fit) + Number(s.ss) + Number(s.medicare) + Number(s.addl_medicare), 0);
  const warnings = (r.warnings as string[]) ?? [];
  const bankReady = Boolean(settings?.bank_routing && settings?.bank_account_last4 && settings?.ach_company_id);
  const act = (kind: string) => runChange.bind(null, slug, r.id, kind);

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/payroll`}>Payroll</Link>
          </p>
          <h1>{r.kind === "off_cycle" ? "Off-cycle pay" : `Pay for ${short(r.period_start)} to ${short(r.period_end)}`}</h1>
          <p className="lede">
            Pays {day(r.pay_date)}. Run {r.number}, <RunTag status={r.status} />
          </p>
        </div>
        <nav className="actions" aria-label="This run">
          {draft ? (
            <>
              <ActionButton action={act("refresh")} className="btn ghost small" busy="Figuring…">
                Figure again
              </ActionButton>
              <ActionButton
                action={act("approve")}
                className="btn small"
                busy="Approving…"
                confirm={`Approve ${money(r.net)} in net pay for ${plural(rows.length, "person", "people")}? It locks the run and numbers the checks.`}
              >
                Approve
              </ActionButton>
            </>
          ) : null}
          {r.status === "approved" || r.status === "paid" ? (
            <>
              <Link href={`${base}/payroll/${r.id}/stubs`} className="btn ghost small">
                Print stubs
              </Link>
              {deposits.length ? (
                bankReady ? (
                  <a href={`${base}/payroll/${r.id}/ach`} className="btn ghost small" download>
                    Direct deposit file
                  </a>
                ) : (
                  <Link href={`${base}/payroll/setup#bank`} className="btn ghost small">
                    Add the bank for direct deposit
                  </Link>
                )
              ) : null}
            </>
          ) : null}
          {r.status === "approved" && settings?.check_status === "ready" && (!r.check_status || r.check_status === "draft" || r.check_status === "failed") ? (
            <ActionButton
              action={sendRunToCheck.bind(null, slug, r.id)}
              className="btn small"
              busy="Sending to Check…"
              confirm={`Send this run to Check? Check takes the pay and taxes from the bank and pays everyone on ${day(r.pay_date)}.`}
            >
              Send to Check
            </ActionButton>
          ) : null}
          {r.status === "approved" ? (
            <>
              <ActionButton action={act("paid")} className="btn small" busy="Saving…">
                Mark paid
              </ActionButton>
              <ActionButton action={act("void")} className="btn ghost small" busy="Voiding…" confirm="Void this run? Nobody will be paid from it, and you can run the period again.">
                Void
              </ActionButton>
            </>
          ) : null}
          {draft ? (
            <ActionButton action={act("void")} className="btn ghost small" busy="Voiding…" confirm="Throw this draft away?">
              Discard
            </ActionButton>
          ) : null}
        </nav>
      </div>

      {r.check_status ? (
        <section className="check-run" aria-label="With Check">
          <p>
            <span className={`tag ${r.check_status === "paid" ? "ok" : r.check_status === "failed" || r.check_status === "partially_paid" ? "bad" : "wait"}`}>
              {CHECK_STATUS[r.check_status] ?? r.check_status}
            </span>{" "}
            {r.check_status === "draft" && r.check_error
              ? `Check didn't take it: ${r.check_error}`
              : r.check_status === "paid"
                ? "Check paid everyone and is depositing the taxes."
                : r.check_status === "failed"
                  ? "Check couldn't take the money from the bank. Check's dashboard says why; fix it and send again."
                  : `Check has it${r.check_sent_at ? ` since ${short(r.check_sent_at.slice(0, 10))}` : ""}. It pays everyone on ${day(r.pay_date)}.`}
          </p>
          {r.check_totals ? (
            <p className="small quiet">
              Check figured {money(Number((r.check_totals as { net?: number }).net ?? 0))} in net pay and {money(Number((r.check_totals as { employer_taxes?: number }).employer_taxes ?? 0))} in employer taxes, {money(Number((r.check_totals as { cash?: number }).cash ?? 0))} from the bank in all.
            </p>
          ) : null}
          {r.check_payroll ? (
            <ActionButton action={refreshRunFromCheck.bind(null, slug, r.id)} className="btn ghost small" busy="Asking Check…">
              Check again
            </ActionButton>
          ) : null}
        </section>
      ) : null}

      {warnings.length ? (
        <ul className="issues">
          {warnings.map((w) => (
            <li key={w} className="warning">
              {w}
            </li>
          ))}
        </ul>
      ) : null}

      <dl className="figures">
        <div>
          <dt>Gross pay</dt>
          <dd>{money(r.gross)}</dd>
        </div>
        <div>
          <dt>Taxes withheld</dt>
          <dd>{money(withheld)}</dd>
        </div>
        <div>
          <dt>Deductions</dt>
          <dd>{money(r.deductions)}</dd>
        </div>
        <div>
          <dt>Net pay</dt>
          <dd>{money(r.net)}</dd>
        </div>
        <div>
          <dt>Employer taxes</dt>
          <dd>{money(r.employer_taxes)}</dd>
        </div>
      </dl>

      <section className="section">
        <div className="section-head">
          <h2>Who&rsquo;s paid</h2>
          <span className="aside">
            {plural(deposits.length, "direct deposit")}, {plural(checks.length, "check")}
            {contractors.length ? `, ${plural(contractors.length, "contractor")}` : ""}
          </span>
        </div>
        {rows.length ? (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Who</th>
                  <th className="num">Hours</th>
                  <th className="num">Overtime</th>
                  <th className="num">Gross</th>
                  <th className="num">Taxes</th>
                  <th className="num">Deductions</th>
                  <th className="num">Net</th>
                  <th>Paid by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  const earn = (s.earnings as unknown as Earning[]) ?? [];
                  const notes = (s.notes as string[]) ?? [];
                  return (
                    <tr key={s.id}>
                      <td>
                        <Link href={`${base}/pay/${s.id}`}>{s.staff?.name}</Link>
                        <div className="small quiet">
                          {s.kind === "1099" ? "Contractor, nothing withheld" : kinds(earn)}
                        </div>
                        {notes.map((n) => (
                          <div key={n} className="small warn-text">
                            {n}
                          </div>
                        ))}
                      </td>
                      <td className="num">{hrs(s.regular_hours)}</td>
                      <td className="num">{hrs(s.overtime_hours)}</td>
                      <td className="num">{money(s.gross)}</td>
                      <td className="num">{money(Number(s.fit) + Number(s.ss) + Number(s.medicare) + Number(s.addl_medicare))}</td>
                      <td className="num">{Number(s.pretax) + Number(s.post_tax) ? money(Number(s.pretax) + Number(s.post_tax)) : ""}</td>
                      <td className="num">
                        <strong>{money(s.net)}</strong>
                      </td>
                      <td>{s.pay_method === "direct_deposit" ? "Direct deposit" : s.check_number ? `Check ${s.check_number}` : "Check"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">{r.kind === "off_cycle" ? "Nobody yet. Add a bonus or final pay below." : "Nobody had hours or pay in this period."}</p>
        )}
      </section>

      <div className="cols even" style={{ marginTop: 30 }}>
        <section className="section">
          <div className="section-head">
            <h2>Added to this run</h2>
          </div>
          {items?.length ? (
            <ul className="lines">
              {items.map((it) => (
                <li key={it.id}>
                  <span>
                    {it.staff?.name}: {ITEM[it.kind] ?? it.kind}
                    {it.note ? <span className="sub">{it.note}</span> : null}
                  </span>
                  <span className="end">
                    {it.kind === "hours" ? `${Number(it.hours)} h` : money(it.amount)}
                    {draft ? (
                      <ActionForm action={runChange.bind(null, slug, r.id, "remove")} className="inline-remove">
                        <input type="hidden" name="item_id" value={it.id} />
                        <Submit className="linkish small" busy="…">
                          Take off
                        </Submit>
                      </ActionForm>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">{draft ? "Bonuses, cash tips, missed hours and reimbursements go here." : "Nothing was added by hand."}</p>
          )}
        </section>

        {draft ? (
          <section className="section">
            <div className="section-head">
              <h2>Add to this run</h2>
            </div>
            <ActionForm action={runChange.bind(null, slug, r.id, "add")}>
              <div className="grid-2">
                <label className="field">
                  Who
                  <select name="staff_id" required defaultValue="">
                    <option value="" disabled>
                      Pick someone
                    </option>
                    {(people ?? [])
                      .filter((p) => p.staff?.active)
                      .sort((a, b) => (a.staff?.name ?? "").localeCompare(b.staff?.name ?? ""))
                      .map((p) => (
                        <option key={p.staff_id} value={p.staff_id}>
                          {p.staff?.name}
                          {p.kind === "1099" ? " (contractor)" : ""}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="field">
                  What
                  <select name="kind" defaultValue="bonus">
                    {Object.entries(ITEM).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid-2">
                <label className="field">
                  Amount, or hours
                  <input name="amount" inputMode="decimal" required />
                  <span className="hint">Hours can be negative to take time off the clock</span>
                </label>
                <label className="field">
                  Note
                  <input name="note" maxLength={200} />
                </label>
              </div>
              <div className="form-foot">
                <Submit busy="Adding…">Add and figure again</Submit>
              </div>
            </ActionForm>
            <ActionForm action={runChange.bind(null, slug, r.id, "pay_date")} className="form inline" reset={false}>
              <label className="field">
                Pay date
                <input type="date" name="pay_date" defaultValue={r.pay_date} min={today} required />
              </label>
              <Submit className="btn ghost small">Change</Submit>
            </ActionForm>
          </section>
        ) : null}
      </div>
    </>
  );
}
