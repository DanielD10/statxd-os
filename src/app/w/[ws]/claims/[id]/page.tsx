import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { draftAppeal, reviewClaim, saveAppeal } from "@/lib/act/ai";
import { claimAction, postByHand, saveClaim } from "@/lib/act/claims";
import { aiOffered } from "@/lib/aide/gate";
import { askInsurer } from "@/lib/act/clinic-connect";
import { ClaimForm } from "@/components/claim-form";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { carc, carcAfter, GROUP, POS, STATUS } from "@/lib/claims/words";
import { dateYear, money, shortDate, when } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Claim" };
export const maxDuration = 120;

type Line = {
  id: string;
  line_no: number;
  code: string;
  modifiers: string[];
  pointers: number[];
  units: number;
  charge: number;
  allowed: number | null;
  paid: number;
  patient_resp: number;
  adjustments: { group: string; reason: string; amount: number }[];
};
type ClaimView = {
  id: string;
  number: number;
  status: string;
  frequency: string;
  service_date: string;
  place_of_service: string;
  diagnoses: string[];
  charge: number;
  allowed: number;
  paid: number;
  adjustment: number;
  patient_resp: number;
  issues: { level: string; area: string; message: string }[];
  payer_claim_number: string;
  denial: string;
  notes: string;
  clearinghouse_ref: string;
  status_note: string;
  status_checked_at: string | null;
  provider_id: string | null;
  submitted_at: string | null;
  adjudicated_at: string | null;
  patient_invoice_id: string | null;
  patient: { id: string; name: string; dob: string | null; sex: string | null; address: string | null; city: string | null; state: string | null; zip: string | null };
  payer: { name: string; payer_code: string; kind: string; timely_days: number } | null;
  policy: { member_id: string; group_no: string; relationship: string; eligibility: string; checked_at: string | null; copay: number } | null;
  provider: { name: string; npi: string | null } | null;
  lines: Line[];
  events: { at: string; kind: string; detail: string; by: string | null }[];
  rates: Record<string, number>;
  batch_number: number | null;
  invoice_number: number | null;
  replaces_number: number | null;
  visit: { id: string; visit_type: string } | null;
  ai_review: { at: string; by: string; findings: { level: "fix" | "risk" | "fine"; message: string }[] } | null;
  appeal_letter: string;
};

const LOOK: Record<string, { label: string; tone: string }> = {
  fix: { label: "Fix", tone: "error" },
  risk: { label: "Check", tone: "warning" },
  fine: { label: "Fine", tone: "ok" },
};

const EDITABLE = ["draft", "ready", "rejected", "denied"];

export default async function ClaimPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing", "provider"]);
  const canBill = role !== "provider";

  const { data, error } = await supabase.rpc("claim_view", { p_claim: id });
  if (error || !data) notFound();
  const c = data as unknown as ClaimView;
  const st = STATUS[c.status] ?? { label: c.status, tone: "" };
  const act = (kind: string) => claimAction.bind(null, slug, c.id, kind);
  const errors = c.issues.filter((i) => i.level === "error");
  const warnings = c.issues.filter((i) => i.level !== "error");
  const owed = c.charge - c.paid - c.patient_resp - c.adjustment;

  const [{ data: staff }, { data: fees }] =
    canBill && EDITABLE.includes(c.status)
      ? await Promise.all([
          supabase.from("staff").select("id, name").eq("workspace_id", ws.id).eq("active", true).not("npi", "is", null).order("name"),
          supabase.from("fee_schedule").select("code, description, charge").eq("workspace_id", ws.id).eq("active", true).order("code"),
        ])
      : [{ data: [] }, { data: [] }];

  const writing = await writingSetup(ctx, []);
  const ai = canBill && (await aiOffered(ctx));
  const reviewable = ["draft", "ready", "rejected", "denied", "partial", "submitted", "accepted"].includes(c.status);
  const appealable = ["denied", "partial", "appealed"].includes(c.status);
  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/claims`}>Claims</Link>
          </p>
          <h1>
            Claim {c.number} <span className={`tag ${st.tone}`}>{st.label}</span>
          </h1>
          <p className="lede">
            <Link href={`${base}/people/${c.patient.id}/chart`}>{c.patient.name}</Link>, {c.visit?.visit_type.toLowerCase() ?? "visit"} on {shortDate(c.service_date)}.{" "}
            {c.payer ? `Billed to ${c.payer.name}.` : "No insurer."}
            {c.frequency === "7" ? ` Corrects claim ${c.replaces_number ?? ""} (insurer's number ${c.payer_claim_number}).` : ""}
          </p>
        </div>
        <div className="actions">
          <Link href={`${base}/claims/${c.id}/form`} className="btn ghost">
            CMS-1500 form
          </Link>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Charged</dt>
          <dd>{money(c.charge)}</dd>
        </div>
        <div>
          <dt>Insurer paid</dt>
          <dd>{money(c.paid)}</dd>
        </div>
        <div>
          <dt>Patient&rsquo;s share</dt>
          <dd>{money(c.patient_resp)}</dd>
        </div>
        <div>
          <dt>Written off</dt>
          <dd>{money(c.adjustment)}</dd>
        </div>
        {owed > 0.004 && c.status !== "draft" && c.status !== "ready" ? (
          <div>
            <dt>Still open</dt>
            <dd>{money(owed)}</dd>
          </div>
        ) : null}
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {c.issues.length && EDITABLE.includes(c.status) ? (
            <section className="section">
              <div className="section-head">
                <h2>{errors.length ? "Fix before it goes out" : "Worth a look"}</h2>
                <span className="aside">Checked against the practice, the plan, the patient and the coding rules</span>
              </div>
              <ul className="issues">
                {[...errors, ...warnings].map((i) => (
                  <li key={i.message} className={i.level}>
                    {i.message}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {ai && (reviewable || c.ai_review) ? (
            <section className="section">
              <div className="section-head">
                <h2>AIDE&rsquo;s second look</h2>
                <span className="aside">{c.ai_review ? `Asked by ${c.ai_review.by}, ${when(c.ai_review.at, ws.timezone)}` : "A coder's read of the codes, the note and the insurer's rules"}</span>
              </div>
              {c.ai_review ? (
                <ul className="issues ai-look">
                  {c.ai_review.findings.map((f) => (
                    <li key={f.message} className={LOOK[f.level]?.tone ?? ""}>
                      <span className={`tag ${LOOK[f.level]?.tone ?? ""}`}>{LOOK[f.level]?.label ?? f.level}</span> {f.message}
                    </li>
                  ))}
                </ul>
              ) : null}
              {reviewable ? (
                <ActionButton action={reviewClaim.bind(null, slug, c.id)} className="btn ghost small" busy="AIDE is reading the claim…">
                  {c.ai_review ? "Look again" : "Ask AIDE to look it over"}
                </ActionButton>
              ) : null}
            </section>
          ) : null}

          {canBill && appealable && (ai || c.appeal_letter) ? (
            <section className="section">
              <div className="section-head">
                <h2>Appeal letter</h2>
                {c.appeal_letter ? (
                  <Link href={`${base}/claims/${c.id}/appeal`} className="aside" target="_blank">
                    Print it
                  </Link>
                ) : (
                  <span className="aside">Drafted from the denial and the visit note, for you to check</span>
                )}
              </div>
              {c.appeal_letter ? (
                <ActionForm action={saveAppeal.bind(null, slug, c.id)} reset={false} key={`${c.appeal_letter.length}:${c.appeal_letter.slice(0, 60)}`}>
                  <Writing setup={writing}>
                    <WritingArea name="letter" label="Letter" hideLabel rows={14} defaultValue={c.appeal_letter} maxLength={20000} />
                  </Writing>
                  <div className="form-foot">
                    <Submit className="btn ghost">Save the letter</Submit>
                  </div>
                </ActionForm>
              ) : null}
              {ai ? (
                <ActionButton action={draftAppeal.bind(null, slug, c.id)} className={`btn small${c.appeal_letter ? " ghost" : ""}`} busy="AIDE is writing…" confirm={c.appeal_letter ? "Draft a new letter? It replaces this one." : undefined}>
                  {c.appeal_letter ? "Draft it again" : "Draft the appeal with AIDE"}
                </ActionButton>
              ) : null}
            </section>
          ) : null}

          {canBill && EDITABLE.includes(c.status) ? (
            <section className="section">
              <div className="section-head">
                <h2>{c.status === "denied" ? "Fix it to send again" : "The claim"}</h2>
              </div>
              <ClaimForm
                action={saveClaim.bind(null, slug, null, c.id)}
                diagnoses={c.diagnoses.map((code) => ({ code }))}
                lines={c.lines.map((l) => ({ code: l.code, modifiers: l.modifiers, pointers: l.pointers, units: Number(l.units), charge: Number(l.charge) }))}
                pos={c.place_of_service}
                providerId={c.provider_id}
                providers={staff ?? []}
                fees={(fees ?? []).map((f) => ({ code: f.code, description: f.description, charge: Number(f.charge) }))}
                notes={c.notes}
              />
            </section>
          ) : (
            <section className="section">
              <div className="section-head">
                <h2>Lines</h2>
                <span className="aside">Diagnoses: {c.diagnoses.map((d, i) => `${i + 1} ${d}`).join(", ")}</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th className="num">Charge</th>
                      <th className="num">Contract</th>
                      <th className="num">Allowed</th>
                      <th className="num">Paid</th>
                      <th className="num">Patient</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.lines.map((l) => {
                      const contract = c.rates[l.code] !== undefined ? Number(c.rates[l.code]) * Number(l.units) : null;
                      const short = contract !== null && l.allowed !== null && Number(l.allowed) > 0 && Number(l.allowed) < contract - 0.01;
                      return (
                        <tr key={l.id}>
                          <td>
                            <strong>{l.code}</strong> {l.modifiers.join(" ")}
                            <span className="small quiet">
                              {" "}
                              dx {l.pointers.join(", ")}
                              {Number(l.units) !== 1 ? `, ${l.units} units` : ""}
                            </span>
                            {l.adjustments.map((a, i) => (
                              <div key={i} className="small quiet">
                                {GROUP[a.group] ?? a.group} {money(a.amount)}: {a.group}-{a.reason}, {carcAfter(a.reason)}
                              </div>
                            ))}
                            {short ? <div className="small mark">Allowed {money(contract! - Number(l.allowed))} under the contract. Ask the insurer to reprocess it.</div> : null}
                          </td>
                          <td className="num">{money(l.charge)}</td>
                          <td className="num">{contract !== null ? money(contract) : ""}</td>
                          <td className="num">{l.allowed !== null ? money(l.allowed) : ""}</td>
                          <td className="num">{money(l.paid)}</td>
                          <td className="num">{money(l.patient_resp)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="section">
            <div className="section-head">
              <h2>History</h2>
            </div>
            <ol className="timeline">
              {c.events.map((e, i) => (
                <li key={i}>
                  <time dateTime={e.at}>{when(e.at, ws.timezone)}</time>
                  <span>
                    {e.detail || e.kind}
                    {e.by ? <span className="quiet">, {e.by}</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>On the claim</h2>
            </div>
            <ul className="lines">
              <li>
                <span>Patient</span>
                <span className="end small">
                  Born {dateYear(c.patient.dob)}
                  {c.patient.sex ? `, ${c.patient.sex}` : ""}
                  <div className="quiet">{c.patient.zip ? `${c.patient.city}, ${c.patient.state} ${c.patient.zip}` : "Address incomplete"}</div>
                </span>
              </li>
              <li>
                <span>Insurer</span>
                <span className="end small">
                  {c.payer ? `${c.payer.name}, payer ID ${c.payer.payer_code || "missing"}` : "None"}
                  {c.policy ? <div className="quiet">Member {c.policy.member_id || "missing"}{c.policy.group_no ? `, group ${c.policy.group_no}` : ""}</div> : null}
                </span>
              </li>
              {c.policy ? (
                <li>
                  <span>Coverage</span>
                  <span className="end small">
                    {c.policy.eligibility === "active" ? "Active" : c.policy.eligibility === "inactive" ? "Inactive" : "Not checked"}
                    {c.policy.checked_at ? <div className="quiet">Checked {shortDate(c.policy.checked_at, ws.timezone)}</div> : null}
                  </span>
                </li>
              ) : null}
              <li>
                <span>Provider</span>
                <span className="end small">
                  {c.provider ? c.provider.name : "Not set"}
                  {c.provider?.npi ? <div className="quiet">NPI {c.provider.npi}</div> : null}
                </span>
              </li>
              <li>
                <span>Place</span>
                <span className="end small">
                  {c.place_of_service} {POS[c.place_of_service] ?? ""}
                </span>
              </li>
              {c.batch_number ? (
                <li>
                  <span>Sent</span>
                  <span className="end small">
                    <Link href={`${base}/claims/files#batch-${c.batch_number}`}>Batch {c.batch_number}</Link>
                    {c.submitted_at ? <div className="quiet">{shortDate(c.submitted_at, ws.timezone)}</div> : null}
                  </span>
                </li>
              ) : null}
              {c.clearinghouse_ref ? (
                <li>
                  <span>Clearinghouse reference</span>
                  <span className="end small">{c.clearinghouse_ref}</span>
                </li>
              ) : null}
              {c.payer_claim_number ? (
                <li>
                  <span>Insurer&rsquo;s number</span>
                  <span className="end small">{c.payer_claim_number}</span>
                </li>
              ) : null}
              {c.status_note ? (
                <li style={{ display: "block" }}>
                  <span>Last word from the insurer</span>
                  <p className="status-note">
                    {c.status_note}
                    {c.status_checked_at ? <span className="quiet small"> Asked {when(c.status_checked_at, ws.timezone)}.</span> : null}
                  </p>
                </li>
              ) : null}
              {c.patient_invoice_id ? (
                <li>
                  <span>Patient bill</span>
                  <span className="end small">
                    <Link href={`${base}/billing/${c.patient_invoice_id}`}>Invoice {c.invoice_number}</Link>
                  </span>
                </li>
              ) : null}
            </ul>
          </section>

          {canBill ? (
            <section className="section">
              <div className="section-head">
                <h2>What next</h2>
              </div>
              <div className="form">
                {c.status === "draft" || c.status === "rejected" ? (
                  <ActionButton action={act("ready")} className="btn">
                    Mark ready to send
                  </ActionButton>
                ) : null}
                {c.status === "ready" ? (
                  <ActionButton action={act("draft")} className="btn ghost">
                    Back to draft
                  </ActionButton>
                ) : null}
                {["submitted", "accepted", "appealed", "denied", "partial"].includes(c.status) ? (
                  <ActionButton action={askInsurer.bind(null, slug, c.id)} className="btn" busy="Asking…">
                    Ask the insurer where it is
                  </ActionButton>
                ) : null}
                {c.status === "submitted" ? (
                  <ActionButton action={act("accepted")} className="btn ghost">
                    The clearinghouse accepted it
                  </ActionButton>
                ) : null}
                {c.status === "submitted" || c.status === "accepted" ? (
                  <details className="fold">
                    <summary>It was rejected</summary>
                    <ActionForm action={act("rejected")}>
                      <label className="field">
                        What the rejection said
                        <input name="reason" required placeholder="Subscriber ID not found" />
                      </label>
                      <div className="form-foot">
                        <Submit>Mark rejected</Submit>
                      </div>
                    </ActionForm>
                  </details>
                ) : null}
                {["submitted", "accepted", "appealed", "denied", "partial"].includes(c.status) ? <HandPost c={c} slug={slug} /> : null}
                {c.status === "denied" || c.status === "partial" ? (
                  <details className="fold">
                    <summary>Appeal it</summary>
                    <ActionForm action={act("appeal")}>
                      <Writing setup={writing}>
                        <WritingArea name="note" label="What you sent" rows={2} required placeholder="Appeal letter with the visit note and the strep result" />
                      </Writing>
                      <div className="form-foot">
                        <Submit>Mark appealed</Submit>
                      </div>
                    </ActionForm>
                  </details>
                ) : null}
                {["paid", "partial", "denied", "accepted", "appealed"].includes(c.status) ? (
                  <ActionButton action={act("replace")} className="btn ghost" confirm="Make a corrected claim? It replaces this one with the insurer, using their claim number.">
                    Send a corrected claim
                  </ActionButton>
                ) : null}
                {["denied", "partial", "appealed", "accepted", "submitted", "rejected"].includes(c.status) ? (
                  <details className="fold">
                    <summary>Write off what&rsquo;s left</summary>
                    <ActionForm action={act("write_off")}>
                      <label className="field">
                        Why
                        <input name="note" required placeholder="Past the appeal deadline" />
                      </label>
                      <div className="form-foot">
                        <Submit className="btn danger">Write off {money(Math.max(owed, 0))}</Submit>
                      </div>
                    </ActionForm>
                  </details>
                ) : null}
                {(c.status === "paid" || c.status === "partial") && !c.patient_invoice_id && c.patient_resp > 0 ? (
                  <ActionButton action={act("bill_patient")} className="btn ghost">
                    Bill the patient their share
                  </ActionButton>
                ) : null}
                {["draft", "ready", "rejected"].includes(c.status) ? (
                  <ActionButton action={act("void")} className="btn ghost" confirm="Void this claim? The visit goes back to the coding queue.">
                    Void the claim
                  </ActionButton>
                ) : null}
                <details className="fold">
                  <summary>Add a note</summary>
                  <ActionForm action={act("note")}>
                    <Writing setup={writing}>
                      <WritingArea name="note" label="Note" hideLabel rows={2} required placeholder="Called Aetna, reference 4471, reprocessing in 10 days" />
                    </Writing>
                    <div className="form-foot">
                      <Submit>Add note</Submit>
                    </div>
                  </ActionForm>
                </details>
              </div>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}

/** Posting a paper EOB by hand, line by line. */
function HandPost({ c, slug }: { c: ClaimView; slug: string }) {
  return (
    <details className="fold">
      <summary>Post a paper EOB by hand</summary>
      <ActionForm action={postByHand.bind(null, slug, c.id, c.lines.length)}>
        {c.lines.map((l, i) => (
          <fieldset key={l.id} className="inline" style={{ border: 0 }}>
            <input type="hidden" name={`charge_${i + 1}`} value={l.charge} />
            <span className="small" style={{ flexBasis: "100%" }}>
              <strong>{l.code}</strong> charged {money(l.charge)}
              {c.rates[l.code] !== undefined ? `, contract ${money(Number(c.rates[l.code]) * Number(l.units))}` : ""}
            </span>
            <label className="field">
              Allowed
              <input name={`allowed_${i + 1}`} inputMode="decimal" defaultValue={c.rates[l.code] !== undefined ? String(Number(c.rates[l.code]) * Number(l.units)) : ""} />
            </label>
            <label className="field">
              Paid
              <input name={`paid_${i + 1}`} inputMode="decimal" />
            </label>
            <label className="field">
              Patient owes
              <input name={`pr_${i + 1}`} inputMode="decimal" />
            </label>
            <label className="field">
              Because
              <select name={`why_${i + 1}`} defaultValue="3">
                <option value="3">Copay</option>
                <option value="2">Coinsurance</option>
                <option value="1">Deductible</option>
              </select>
            </label>
          </fieldset>
        ))}
        <div className="grid-2">
          <label className="field">
            Insurer&rsquo;s claim number
            <input name="payer_claim_number" defaultValue={c.payer_claim_number} />
          </label>
          <label className="field">
            Or it was denied
            <select name="denial" defaultValue="">
              <option value="">Not denied</option>
              {["16", "18", "22", "27", "29", "50", "96", "97", "109", "151", "197", "204", "242"].map((r) => (
                <option key={r} value={r}>
                  {r}: {carc(r)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="small quiet">The rest of each charge is written off as contractual (CO-45). A gap between allowed and paid plus the patient&rsquo;s share posts as a reduction.</p>
        <div className="form-foot">
          <Submit>Post it</Submit>
        </div>
      </ActionForm>
    </details>
  );
}
