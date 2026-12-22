import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { sendClaims } from "@/lib/act/claims";
import { ActionForm, Submit } from "@/components/forms";
import { carcAfter, STATUS } from "@/lib/claims/words";
import { daysBetween, money, moneyRound, plural, shortDate, when } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Claims" };

type Queue = { encounter_id: string; contact_id: string; patient: string; visit_type: string; started_at: string; provider: string | null; payer: string | null; code: string | null }[];
type ClaimRow = {
  id: string;
  number: number;
  status: string;
  service_date: string;
  charge: number;
  paid: number;
  patient_resp: number;
  adjustment: number;
  denial: string;
  frequency: string;
  submitted_at: string | null;
  adjudicated_at: string | null;
  issues: { level: string; message: string }[];
  contact: { first_name: string; last_name: string } | null;
  payer: { name: string } | null;
};

const OUT = ["submitted", "accepted", "appealed", "denied", "partial"];
/** What's still owed by the insurer on a claim that's gone out. */
const owedOn = (c: ClaimRow) => (c.status === "submitted" || c.status === "accepted" || c.status === "appealed" ? c.charge - c.paid - c.patient_resp - c.adjustment : 0);

const LIMIT = 10;

export default async function Claims({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ all?: string }> }) {
  const { ws: slug } = await params;
  const { all } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role, today } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing", "provider"]);
  const canBill = role !== "provider";

  const [{ data: queue }, { data: rows }, { data: profile }] = await Promise.all([
    supabase.rpc("coding_queue", { p_ws: ws.id }),
    supabase
      .from("claims")
      .select("id, number, status, service_date, charge, paid, patient_resp, adjustment, denial, frequency, submitted_at, adjudicated_at, issues, contact:contacts(first_name, last_name), payer:payers(name)")
      .eq("workspace_id", ws.id)
      .neq("status", "void")
      .order("number", { ascending: false })
      .limit(1000),
    supabase.from("billing_profiles").select("clearinghouse").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  const direct = profile?.clearinghouse === "stedi";
  const toCode = ((queue as Queue | null) ?? []).slice().reverse();
  const claims = (rows ?? []) as unknown as ClaimRow[];
  const name = (c: ClaimRow) => (c.contact ? `${c.contact.first_name} ${c.contact.last_name}` : "Unknown");
  const errors = (c: ClaimRow) => c.issues.filter((i) => i.level === "error");

  const ready = claims.filter((c) => c.status === "ready");
  const fix = claims.filter((c) => c.status === "rejected" || c.status === "draft");
  const denied = claims.filter((c) => c.status === "denied" || c.status === "partial" || c.status === "appealed");
  const out = claims.filter((c) => c.status === "submitted" || c.status === "accepted");
  const paid = claims.filter((c) => c.status === "paid" || c.status === "closed").sort((a, b) => (b.adjudicated_at ?? "").localeCompare(a.adjudicated_at ?? ""));
  const monthStart = `${today.slice(0, 8)}01`;
  const paidMonth = claims.filter((c) => c.adjudicated_at && c.adjudicated_at.slice(0, 10) >= monthStart).reduce((s, c) => s + c.paid, 0);
  const withInsurers = claims.filter((c) => OUT.includes(c.status)).reduce((s, c) => s + owedOn(c), 0);
  const deniedValue = denied.filter((c) => c.status !== "appealed").reduce((s, c) => s + (c.charge - c.paid - c.patient_resp - c.adjustment), 0);

  // Aging: how long what's owed by each insurer has been out.
  const buckets = ["0–30", "31–60", "61–90", "Over 90"];
  const aging = new Map<string, number[]>();
  for (const c of claims.filter((x) => OUT.includes(x.status))) {
    const owed = c.status === "denied" || c.status === "partial" ? c.charge - c.paid - c.patient_resp - c.adjustment : owedOn(c);
    if (owed <= 0.004) continue;
    const days = daysBetween(c.service_date, today);
    const i = days <= 30 ? 0 : days <= 60 ? 1 : days <= 90 ? 2 : 3;
    const k = c.payer?.name ?? "No insurer";
    const row = aging.get(k) ?? [0, 0, 0, 0];
    row[i] += owed;
    aging.set(k, row);
  }
  const agingRows = [...aging.entries()].sort((a, b) => b[1].reduce((s, n) => s + n, 0) - a[1].reduce((s, n) => s + n, 0));
  const agingTotal = [0, 1, 2, 3].map((i) => agingRows.reduce((s, [, r]) => s + r[i], 0));
  // Long lists show their first ten, with a link to the rest.
  const cut = <T,>(key: string, rows: T[]) => (all === key ? rows : rows.slice(0, LIMIT));
  const more = (key: string, n: number) =>
    n > LIMIT && all !== key ? (
      <p className="small" style={{ marginTop: 8 }}>
        <Link href={`${base}/claims?all=${key}#${key}`}>Show all {n}</Link>
      </p>
    ) : null;
  const readyTo = new Set(ready.map((c) => c.payer?.name ?? "")).size;

  return (
    <>
      <div className="head">
        <div>
          <h1>Claims</h1>
          <p className="lede">
            {toCode.length ? `${plural(toCode.length, "signed visit")} to code. ` : "Every signed visit is coded. "}
            {ready.length ? `${plural(ready.length, "claim")} ready to send. ` : ""}
            {fix.length + denied.filter((c) => c.status !== "appealed").length ? `${plural(fix.length + denied.filter((c) => c.status !== "appealed").length, "claim")} need a person.` : "Nothing waiting on a fix."}
          </p>
        </div>
        <div className="actions">
          <Link href={`${base}/claims/files`} className="btn ghost">
            Claim and payment files
          </Link>
          {canBill ? (
            <Link href={`${base}/claims/setup`} className="btn ghost">
              Billing setup
            </Link>
          ) : null}
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>With insurers</dt>
          <dd>{moneyRound(withInsurers)}</dd>
        </div>
        <div>
          <dt>Denied, not yet appealed</dt>
          <dd>{moneyRound(deniedValue)}</dd>
        </div>
        <div>
          <dt>Paid by insurers this month</dt>
          <dd>{moneyRound(paidMonth)}</dd>
        </div>
        <div>
          <dt>Ready to send</dt>
          <dd>{moneyRound(ready.reduce((s, c) => s + c.charge, 0))}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>To code</h2>
              <span className="aside">Signed notes not billed yet, oldest first</span>
            </div>
            {toCode.length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Patient</th>
                      <th>Visit</th>
                      <th>Insurance</th>
                      <th>Seen</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {cut("code", toCode).map((v) => (
                      <tr key={v.encounter_id}>
                        <td>{v.patient}</td>
                        <td>
                          {v.visit_type}
                          <div className="small quiet">
                            {v.provider ?? "No provider"}
                            {v.code ? `, ${v.code}` : ""}
                          </div>
                        </td>
                        <td>{v.payer ?? <span className="quiet">Self-pay</span>}</td>
                        <td>
                          <span className={daysBetween(v.started_at.slice(0, 10), today) > 3 ? "mark" : undefined}>{when(v.started_at, ws.timezone)}</span>
                        </td>
                        <td className="num">
                          <Link href={`${base}/claims/code/${v.encounter_id}`} className="btn small">
                            Code it
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">Nothing to code. Visits land here when their notes are signed.</p>
            )}
            {more("code", toCode.length)}
          </section>

          {ready.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Ready to send</h2>
                <span className="aside">Passed every check</span>
              </div>
              <ActionForm action={sendClaims.bind(null, slug)} reset={false}>
                <p>
                  {plural(ready.length, "claim")} to {plural(readyTo, "insurer")}, {money(ready.reduce((s, c) => s + c.charge, 0))} in charges.{" "}
                  {direct
                    ? "Each goes straight to the clearinghouse, which checks it and sends it on to the insurer. Any it turns away come back here to fix."
                    : "They go out together in one file; your clearinghouse sorts them by insurer."}
                </p>
                <details className="fold">
                  <summary>{canBill ? "See or untick claims" : "See the claims"}</summary>
                  <ClaimTable rows={ready} base={base} name={name} pick={canBill} />
                </details>
                {canBill ? (
                  <div className="form-foot">
                    <Submit busy={direct ? "Sending…" : "Writing the file…"}>{direct ? "Send to the clearinghouse" : "Send the ticked claims"}</Submit>
                  </div>
                ) : null}
              </ActionForm>
            </section>
          ) : null}

          {fix.length ? (
            <section className="section" id="fix">
              <div className="section-head">
                <h2>Needs a fix</h2>
                <span className="aside">Drafts and claims the clearinghouse sent back</span>
              </div>
              <ul className="lines">
                {cut("fix", fix).map((c) => (
                  <li key={c.id}>
                    <span>
                      <Link href={`${base}/claims/${c.id}`}>
                        {name(c)}, claim {c.number}
                      </Link>
                      <span className="sub">
                        {c.status === "rejected" ? `Rejected: ${c.denial || "see the claim"}` : errors(c)[0]?.message ?? "Draft: check it and mark it ready"}
                      </span>
                    </span>
                    <span className="end small">
                      <span className={`tag ${STATUS[c.status].tone}`}>{STATUS[c.status].label}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {more("fix", fix.length)}
            </section>
          ) : null}

          {denied.length ? (
            <section className="section" id="denied">
              <div className="section-head">
                <h2>Denied or short-paid</h2>
                <span className="aside">What the insurer said, in plain words</span>
              </div>
              <ul className="lines">
                {cut("denied", denied).map((c) => (
                  <li key={c.id}>
                    <span>
                      <Link href={`${base}/claims/${c.id}`}>
                        {name(c)}, claim {c.number}
                      </Link>
                      <span className="sub">
                        {c.payer?.name}: {c.denial ? `${c.denial}, ${carcAfter(c.denial)}` : "some lines weren't paid"}
                      </span>
                    </span>
                    <span className="end small">
                      <span className={`tag ${STATUS[c.status].tone}`}>{STATUS[c.status].label}</span>
                      <div className="quiet">{money(c.charge - c.paid - c.patient_resp - c.adjustment)} unpaid</div>
                    </span>
                  </li>
                ))}
              </ul>
              {more("denied", denied.length)}
            </section>
          ) : null}

          <section className="section" id="out">
            <div className="section-head">
              <h2>With insurers</h2>
              <span className="aside">Sent and waiting on payment, longest out first</span>
            </div>
            {out.length ? <ClaimTable rows={cut("out", out.slice().sort((a, b) => (a.submitted_at ?? "").localeCompare(b.submitted_at ?? "")))} base={base} name={name} today={today} /> : <p className="empty">No claims out right now.</p>}
            {more("out", out.length)}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Recently paid</h2>
            </div>
            <ClaimTable rows={paid.slice(0, 15)} base={base} name={name} />
          </section>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Owed by insurers, by age</h2>
            </div>
            {agingRows.length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Days since the visit</th>
                      {buckets.map((b) => (
                        <th key={b} className="num">
                          {b}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {agingRows.map(([payer, r]) => (
                      <tr key={payer}>
                        <td>{payer}</td>
                        {r.map((n, i) => (
                          <td key={i} className="num">
                            {n ? moneyRound(n) : ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr>
                      <td>
                        <strong>Total</strong>
                      </td>
                      {agingTotal.map((n, i) => (
                        <td key={i} className="num">
                          <strong>{n ? moneyRound(n) : ""}</strong>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">Nothing owed by insurers.</p>
            )}
            <p className="small quiet" style={{ marginTop: 10 }}>
              Claims are sent as 837P files through your clearinghouse, and payments come back as 835 files that post themselves.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}

function ClaimTable({ rows, base, name, pick, today }: { rows: ClaimRow[]; base: string; name: (c: ClaimRow) => string; pick?: boolean; today?: string }) {
  return (
    <div className="table-wrap">
      <table className="ledger">
        <thead>
          <tr>
            {pick ? (
              <th>
                <span className="sr-only">Send</span>
              </th>
            ) : null}
            <th>Claim</th>
            <th>Patient</th>
            <th>Insurer</th>
            <th>Visit</th>
            <th className="num">Charge</th>
            <th className="num">{today ? "Out" : "Paid"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              {pick ? (
                <td>
                  <input type="checkbox" name="claim" value={c.id} defaultChecked aria-label={`Send claim ${c.number}`} />
                </td>
              ) : null}
              <td>
                <Link href={`${base}/claims/${c.id}`}>{c.number}</Link>
                {c.frequency === "7" ? <div className="small quiet">Corrected</div> : null}
              </td>
              <td>{name(c)}</td>
              <td>{c.payer?.name ?? ""}</td>
              <td>{shortDate(c.service_date)}</td>
              <td className="num">{money(c.charge)}</td>
              <td className="num">
                {today && c.submitted_at ? (
                  <span className={daysBetween(c.submitted_at.slice(0, 10), today) > 30 ? "mark" : undefined}>{plural(daysBetween(c.submitted_at.slice(0, 10), today), "day")}</span>
                ) : (
                  money(c.paid)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
