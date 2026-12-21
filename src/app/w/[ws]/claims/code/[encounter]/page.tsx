import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { billSelfPay, noCharge, saveClaim } from "@/lib/act/claims";
import { ClaimForm } from "@/components/claim-form";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { DATA_NAME, MDM_NAME, PROBLEMS_NAME, RISK_NAME } from "@/lib/coding/codes";
import { suggest, type CodingContext } from "@/lib/coding/engine";
import { dateYear, money, shortDate } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Code a visit" };

export default async function CodeVisit({ params }: { params: Promise<{ ws: string; encounter: string }> }) {
  const { ws: slug, encounter } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing", "provider"]);
  const canBill = role !== "provider";

  const { data, error } = await supabase.rpc("coding_context", { p_encounter: encounter });
  if (error || !data) notFound();
  const c = data as unknown as CodingContext;
  if (c.claim_id) redirect(`${base}/claims/${c.claim_id}`);
  const s = suggest(c);

  const [{ data: staff }] = await Promise.all([supabase.from("staff").select("id, name, npi").eq("workspace_id", ws.id).eq("active", true).not("npi", "is", null).order("name")]);
  const fees = Object.entries(c.fees)
    .map(([code, f]) => ({ code, description: f.description, charge: Number(f.charge) }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const note = c.note;

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/claims`}>Claims</Link>
          </p>
          <h1>Code {c.patient.name}&rsquo;s visit</h1>
          <p className="lede">
            {c.encounter.visit_type} on {shortDate(c.encounter.service_date)}. {c.patient.age !== null ? `Age ${c.patient.age}, ` : ""}
            {c.patient.new_patient ? "new to the practice" : "established patient"}.{" "}
            {c.policy ? `${c.policy.payer}, member ${c.policy.member_id || "ID missing"}.` : "No insurance on file."}
          </p>
        </div>
        <div className="actions">
          <Link href={`${base}/people/${c.patient.id}/chart#visit-${c.encounter.id}`} className="btn ghost">
            Open the chart
          </Link>
        </div>
      </div>

      <div className="cols even">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>The signed note</h2>
              <span className="aside">{note?.codes.map((d) => d.code).join(", ")}</span>
            </div>
            {note ? (
              <dl className="soap">
                {(["subjective", "objective", "assessment", "plan"] as const).map((k) =>
                  note[k] ? (
                    <div key={k}>
                      <dt>{k[0].toUpperCase() + k.slice(1)}</dt>
                      <dd>{note[k]}</dd>
                    </div>
                  ) : null,
                )}
              </dl>
            ) : (
              <p className="empty">This visit has no note.</p>
            )}
            {c.immunizations.length ? (
              <p className="small" style={{ marginTop: 12 }}>
                Given that day: {c.immunizations.map((i) => i.vaccine).join(", ")}.
              </p>
            ) : null}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>How the level was set</h2>
              <span className="aside">{s.em?.code}</span>
            </div>
            {s.mdm ? (
              <dl className="mdm">
                <div>
                  <dt>Problems</dt>
                  <dd>{s.mdm.problems.why}</dd>
                  <span className="lvl">{PROBLEMS_NAME[s.mdm.problems.level]}</span>
                </div>
                <div>
                  <dt>Data</dt>
                  <dd>{s.mdm.data.why}</dd>
                  <span className="lvl">{DATA_NAME[s.mdm.data.level]}</span>
                </div>
                <div>
                  <dt>Risk</dt>
                  <dd>{s.mdm.risk.why}</dd>
                  <span className="lvl">{RISK_NAME[s.mdm.risk.level]}</span>
                </div>
                <div className="total">
                  <dt>Level</dt>
                  <dd>{s.em?.basis === "time" ? s.em.why : `Two of three: ${MDM_NAME[s.mdm.level]} decision making.`}</dd>
                  <span className="lvl">{s.em?.code}</span>
                </div>
              </dl>
            ) : (
              <p>{s.em?.why ?? "No office visit code: the note doesn't support one."}</p>
            )}
            {s.notes.length ? (
              <ul className="issues" style={{ marginTop: 14 }}>
                {s.notes.map((n) => (
                  <li key={n} className="warning">
                    {n}
                  </li>
                ))}
              </ul>
            ) : null}
            {s.expected ? (
              <p className="small" style={{ marginTop: 10 }}>
                At {c.policy?.payer}&rsquo;s contracted rates, expect about {money(s.expected.insurer)} from the insurer and {money(s.expected.patient)} from the patient, before any
                deductible.
              </p>
            ) : null}
          </section>
        </div>

        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>{c.policy ? "The claim" : "Bill it"}</h2>
              <span className="aside">Suggested from the note. Change anything before you save.</span>
            </div>
            {!canBill ? (
              <p className="quiet">Billing makes the claim. You can see what the note supports here.</p>
            ) : c.policy ? (
              <ClaimForm
                action={saveClaim.bind(null, slug, encounter, null)}
                diagnoses={s.diagnoses}
                lines={s.lines}
                pos={s.pos}
                providerId={c.encounter.provider_id}
                providers={(staff ?? []).map((p) => ({ id: p.id, name: p.name }))}
                fees={fees}
                saveLabel="Make the claim"
                readyLabel="Make it and mark ready"
              />
            ) : (
              <ActionForm action={billSelfPay.bind(null, slug, encounter)} reset={false}>
                <p>No insurance on file, so the visit is billed to the patient at the self-pay price.</p>
                {s.lines.map((l) => (
                  <label key={l.code} className="check">
                    <input type="checkbox" name="code" value={l.code} defaultChecked />
                    <span>
                      {l.code} {l.description}, {money(l.charge)} before the self-pay discount
                    </span>
                  </label>
                ))}
                <div className="form-foot">
                  <Submit>Bill the patient</Submit>
                </div>
              </ActionForm>
            )}
            {canBill ? (
              <p className="small quiet" style={{ marginTop: 14 }}>
                Nothing to bill for this visit?{" "}
                <ActionButton action={noCharge.bind(null, slug, encounter)} className="linkish" confirm="Mark this visit as no charge? It leaves the coding queue.">
                  Mark it no charge
                </ActionButton>
                . Born {dateYear(c.patient.dob)}, {c.patient.sex === "F" ? "female" : c.patient.sex === "M" ? "male" : "sex not on file"}.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}
