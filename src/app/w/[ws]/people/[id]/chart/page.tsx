import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { chart, decideRefill, note, stopMedication } from "@/lib/act/clinic";
import { readCard } from "@/lib/act/ai";
import { checkCoverage, prescribe } from "@/lib/act/clinic-connect";
import { aiOffered } from "@/lib/aide/gate";
import { agreements, phiAllowed } from "@/lib/baa";
import { speechReady } from "@/lib/deepgram";
import { CardReader } from "@/components/card-reader";
import { LabsSection } from "@/components/labs";
import { Scribe, type ScribeView } from "@/components/scribe";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { NoteReadiness, TrackedInput, Writing, WritingArea } from "@/components/writing";
import { age, dateYear, fullName, money, phone, qty, shortDate, when } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Chart" };
// AIDE drafting a note from a long visit can take most of a minute.
export const maxDuration = 120;

type Note = { subjective: string; objective: string; assessment: string; plan: string; instructions: string; status: string; scribe_drafted?: boolean; codes: { code: string; label: string }[]; addenda: { text: string; at: string }[] };
type Encounter = { id: string; visit_type: string; reason: string; status: string; started_at: string; signed_at: string | null; provider: string | null; codes: { code: string; label: string }[] | null; note: Note | null };
type Chart = {
  patient: { id: string; first_name: string; last_name: string; dob: string | null; phone: string | null; lang: string };
  role: string;
  insurance: {
    id: string;
    payer: string;
    member_id: string;
    group_no: string;
    active: boolean;
    relationship: string;
    subscriber_name: string;
    copay: number;
    coinsurance: number;
    deductible: number;
    deductible_met: number;
    eligibility: string;
    eligibility_note: string;
    checked_at: string | null;
  }[];
  refills: { id: string; medication: string; pharmacy: string; question: string; status: string; created_at: string; decided_at: string | null }[];
  encounters: Encounter[];
  allergies?: { id: string; substance: string; reaction: string; severity: string }[];
  medications?: { id: string; name: string; dose: string; frequency: string; status: string; started_on: string }[];
  problems?: { id: string; icd10: string; description: string; status: string; noted_on: string }[];
  vitals?: { id: string; taken_at: string; temp_f: number | null; hr: number | null; bp_sys: number | null; bp_dia: number | null; spo2: number | null; weight_lb: number | null }[];
  immunizations?: { id: string; vaccine: string; lot: string; site: string; given_at: string; expires_on: string | null }[];
};

const CODES = [
  "J02.0 Streptococcal pharyngitis",
  "J06.9 Acute upper respiratory infection, unspecified",
  "I10 Essential (primary) hypertension",
  "E11.9 Type 2 diabetes mellitus without complications",
  "Z00.00 General adult medical exam without abnormal findings",
  "Z23 Encounter for immunization",
  "M54.50 Low back pain, unspecified",
  "J45.909 Unspecified asthma, uncomplicated",
  "R05.9 Cough, unspecified",
  "N39.0 Urinary tract infection, site not specified",
];

export default async function ChartPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, role } = ctx;
  if (ws.industry !== "clinic") redirect(`${base}/people/${id}`);
  if (!["owner", "provider", "front_desk", "billing"].includes(role)) redirect(`${base}/people/${id}`);

  const [{ data, error }, { data: vaccines }, { data: payers }] = await Promise.all([
    supabase.rpc("get_chart", { p_contact: id }),
    supabase.from("items").select("id, name, on_hand").eq("workspace_id", ws.id).eq("track_lots", true).eq("active", true).ilike("category", "%vaccin%").order("name"),
    supabase.from("payers").select("id, name").eq("workspace_id", ws.id).eq("active", true).order("name"),
  ]);
  if (error || !data) notFound();
  const c = data as unknown as Chart;
  const p = c.patient;
  const clinical = c.role === "owner" || c.role === "provider";
  const allergies = c.allergies ?? [];
  const activeMeds = (c.medications ?? []).filter((m) => m.status === "active");
  const activeProblems = (c.problems ?? []).filter((x) => x.status === "active");
  const v = c.vitals?.[0];
  const act = (kind: string) => chart.bind(null, slug, id, kind);
  // The scribe, on each visit still open: what it's heard and drafted so far, and whether it can record here.
  const open = clinical ? c.encounters.filter((e) => e.status === "open" && e.note) : [];
  const [ai, signed] = await Promise.all([aiOffered(ctx), agreements(supabase)]);
  const scribes = new Map<string, ScribeView>(
    await Promise.all(open.map(async (e) => [e.id, ((await supabase.rpc("scribe_view", { p_encounter: e.id })).data ?? null) as unknown as ScribeView] as const)),
  );
  const canRecord: true | string = !speechReady()
    ? "Recording turns on once DEEPGRAM_API_KEY is set on the server."
    : !phiAllowed(ws, signed.speech)
      ? "Recording waits for StatXD's speech-to-text agreement (BAA)."
      : true;
  // The speller learns this patient's name, medicines, allergies and problems, and who's seeing them.
  const writing = clinical
    ? await writingSetup(ctx, [
        p.first_name,
        p.last_name,
        ...(c.medications ?? []).map((m) => m.name),
        ...allergies.map((a) => `${a.substance} ${a.reaction}`),
        ...(c.problems ?? []).map((x) => x.description),
        ...c.encounters.map((e) => e.provider),
      ])
    : null;

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/people/${id}`}>
            {fullName(p)}
          </Link>
          <h1>Chart: {fullName(p)}</h1>
          <p className="lede">
            {p.dob ? `Born ${dateYear(p.dob)}, ${age(p.dob, today)} years old. ` : ""}
            {p.phone ? `${phone(p.phone)}. ` : ""}
            {p.lang === "es" ? "Prefers Spanish. " : ""}
            {clinical ? "" : "Your role sees the front-office part of the chart."}
          </p>
        </div>
        {clinical ? (
          <div className="actions">
            <details className="drawer" style={{ minWidth: 300 }}>
              <summary>Start a visit</summary>
              <ActionForm action={act("encounter")}>
                <label className="field">
                  Visit
                  <select name="visit_type" defaultValue="Sick visit">
                    <option>Sick visit</option>
                    <option>Follow-up</option>
                    <option>Annual physical</option>
                    <option>New patient</option>
                    <option>Flu shot</option>
                  </select>
                </label>
                <label className="field">
                  Reason
                  <input name="reason" placeholder="Sore throat for 2 days" />
                </label>
                <div className="form-foot">
                  <Submit busy="Starting…">Start visit</Submit>
                </div>
              </ActionForm>
            </details>
          </div>
        ) : null}
      </div>

      {clinical ? (
        <div className="alert-strip" aria-label="At a glance">
          <span>
            <b>Allergies:</b>{" "}
            {allergies.length
              ? allergies.map((a, i) => (
                  <span key={a.id}>
                    {i ? ", " : ""}
                    {a.severity === "severe" ? <span className="mark">{a.substance} (severe)</span> : a.substance}
                  </span>
                ))
              : "none known"}
          </span>
          <span>
            <b>Problems:</b> {activeProblems.length ? activeProblems.map((x) => x.description).join(", ") : "none listed"}
          </span>
          <span>
            <b>Medications:</b> {activeMeds.length ? activeMeds.map((m) => m.name).join(", ") : "none"}
          </span>
        </div>
      ) : null}

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>Visits</h2>
              <span className="aside">{clinical ? "Signed notes are locked. Corrections go in as addenda." : "Notes are for providers."}</span>
            </div>
            {c.encounters.map((e) => (
              <article className="note" key={e.id} id={`visit-${e.id}`}>
                <div className="note-head">
                  <span>
                    <b>{e.visit_type}</b>
                    <span className="quiet">
                      {" "}
                      {dateYear(e.started_at, ws.timezone)}
                      {e.provider ? `, ${e.provider}` : ""}
                    </span>
                  </span>
                  {e.status === "signed" ? <span className="tag ok">signed {e.signed_at ? shortDate(e.signed_at, ws.timezone) : ""}</span> : <span className="tag wait">not signed</span>}
                </div>
                {e.codes?.length ? (
                  <p className="small quiet" style={{ marginTop: -6, marginBottom: 10 }}>
                    {e.codes.map((x) => `${x.code} ${x.label}`).join("; ")}
                  </p>
                ) : null}
                {clinical && e.note ? (
                  e.status === "open" ? (
                    <ActionForm action={note.bind(null, slug, id)} reset={false}>
                      <input type="hidden" name="encounter_id" value={e.id} />
                      {e.reason && e.reason !== e.visit_type ? <p className="small quiet">Reason: {e.reason}</p> : null}
                      <Writing setup={writing!} after={<NoteReadiness codeField="code" />}>
                        {ai ? (
                          <Scribe
                            slug={slug}
                            encounterId={e.id}
                            reason={e.reason}
                            view={scribes.get(e.id) ?? null}
                            record={canRecord}
                            sample={ws.is_demo}
                            maxMinutes={ws.is_demo ? 10 : 90}
                          />
                        ) : null}
                        {e.note.scribe_drafted ? <p className="small quiet">Drafted from the visit recording. Check it against what happened before you sign.</p> : null}
                        <WritingArea name="subjective" label="Subjective" rows={3} defaultValue={e.note.subjective} placeholder="What the patient says, in their words" />
                        <WritingArea name="objective" label="Objective" rows={3} defaultValue={e.note.objective} placeholder="Exam and results (try .pe and a space)" />
                        <WritingArea name="assessment" label="Assessment" rows={2} defaultValue={e.note.assessment} />
                        <WritingArea name="plan" label="Plan" rows={3} defaultValue={e.note.plan} />
                        <div className="grid-2">
                          <label className="field">
                            Diagnosis code
                            <TrackedInput name="code" list="icd10" defaultValue={e.note.codes?.[0] ? `${e.note.codes[0].code} ${e.note.codes[0].label}` : ""} placeholder="J02.0 Streptococcal pharyngitis" />
                          </label>
                          <WritingArea single name="instructions" label="Instructions for the patient" defaultValue={e.note.instructions} />
                        </div>
                      </Writing>
                      <div className="form-foot">
                        <Submit name="intent" value="save" className="btn ghost">
                          Save draft
                        </Submit>
                        <Submit name="intent" value="sign" busy="Signing…">
                          Sign note
                        </Submit>
                      </div>
                    </ActionForm>
                  ) : (
                    <>
                      {e.note.scribe_drafted ? <p className="small quiet">Drafted from the visit recording, then reviewed and signed.</p> : null}
                      <dl className="soap">
                        {(["subjective", "objective", "assessment", "plan"] as const).map((k) =>
                          e.note![k] ? (
                            <div key={k}>
                              <dt>{k[0].toUpperCase() + k.slice(1)}</dt>
                              <dd>{e.note![k]}</dd>
                            </div>
                          ) : null,
                        )}
                        {e.note.instructions ? (
                          <div>
                            <dt>Instructions</dt>
                            <dd>{e.note.instructions}</dd>
                          </div>
                        ) : null}
                      </dl>
                      {e.note.addenda?.map((a, i) => (
                        <p className="addendum" key={i}>
                          <span className="quiet small">Addendum, {when(a.at, ws.timezone)}: </span>
                          {a.text}
                        </p>
                      ))}
                      <details className="fold">
                        <summary>Add an addendum</summary>
                        <ActionForm action={act("addendum")}>
                          <input type="hidden" name="encounter_id" value={e.id} />
                          <Writing setup={writing!}>
                            <WritingArea name="text" label="Addendum" hideLabel rows={2} required />
                          </Writing>
                          <div className="form-foot">
                            <Submit>Add addendum</Submit>
                          </div>
                        </ActionForm>
                      </details>
                    </>
                  )
                ) : null}
              </article>
            ))}
            {!c.encounters.length ? <p className="empty">No visits yet.</p> : null}
            <datalist id="icd10">
              {CODES.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </section>
          {c.role !== "billing" ? <LabsSection ctx={ctx} slug={slug} contactId={id} problems={activeProblems.map((x) => x.icd10).filter(Boolean)} /> : null}
        </div>

        <aside>
          {clinical ? (
            <>
              <section className="section">
                <div className="section-head">
                  <h2>Vitals</h2>
                  <span className="aside">{v ? when(v.taken_at, ws.timezone) : ""}</span>
                </div>
                {v ? (
                  <ul className="lines">
                    <li>
                      <span>Blood pressure</span>
                      <span className="end">
                        {v.bp_sys != null && v.bp_sys >= 140 ? <span className="mark">{`${v.bp_sys}/${v.bp_dia}`}</span> : v.bp_sys != null ? `${v.bp_sys}/${v.bp_dia}` : ""}
                      </span>
                    </li>
                    <li>
                      <span>Heart rate</span>
                      <span className="end">{v.hr ?? ""}</span>
                    </li>
                    <li>
                      <span>Temperature</span>
                      <span className="end">{v.temp_f != null ? (Number(v.temp_f) >= 100.4 ? <span className="mark">{qty(v.temp_f)} °F</span> : `${qty(v.temp_f)} °F`) : ""}</span>
                    </li>
                    <li>
                      <span>Oxygen</span>
                      <span className="end">{v.spo2 != null ? (v.spo2 < 94 ? <span className="mark">{v.spo2}%</span> : `${v.spo2}%`) : ""}</span>
                    </li>
                    <li>
                      <span>Weight</span>
                      <span className="end">{v.weight_lb != null ? `${qty(v.weight_lb)} lb` : ""}</span>
                    </li>
                  </ul>
                ) : (
                  <p className="empty">No vitals yet.</p>
                )}
                <details className="drawer" style={{ marginTop: 10 }}>
                  <summary>Take vitals</summary>
                  <ActionForm action={act("vitals")}>
                    <input type="hidden" name="encounter_id" value={c.encounters.find((e) => e.status === "open")?.id ?? ""} />
                    <div className="grid-2">
                      <label className="field">
                        Systolic
                        <input name="bp_sys" type="number" min="50" max="260" />
                      </label>
                      <label className="field">
                        Diastolic
                        <input name="bp_dia" type="number" min="30" max="160" />
                      </label>
                      <label className="field">
                        Heart rate
                        <input name="hr" type="number" min="20" max="250" />
                      </label>
                      <label className="field">
                        Temp, °F
                        <input name="temp_f" type="number" step="0.1" min="90" max="110" />
                      </label>
                      <label className="field">
                        Oxygen, %
                        <input name="spo2" type="number" min="50" max="100" />
                      </label>
                      <label className="field">
                        Weight, lb
                        <input name="weight_lb" type="number" step="0.1" min="1" max="900" />
                      </label>
                    </div>
                    <div className="form-foot">
                      <Submit>Save vitals</Submit>
                    </div>
                  </ActionForm>
                </details>
              </section>

              <section className="section">
                <div className="section-head">
                  <h2>Allergies</h2>
                </div>
                <ul className="lines">
                  {allergies.map((a) => (
                    <li key={a.id}>
                      <span>
                        {a.substance}
                        {a.reaction ? <span className="sub">{a.reaction}</span> : null}
                      </span>
                      <span className="end">{a.severity === "severe" ? <span className="tag bad">severe</span> : <span className="tag">{a.severity}</span>}</span>
                    </li>
                  ))}
                  {!allergies.length ? <li className="quiet">None known.</li> : null}
                </ul>
                <details className="drawer" style={{ marginTop: 10 }}>
                  <summary>Add an allergy</summary>
                  <ActionForm action={act("allergy")}>
                    <label className="field">
                      Substance
                      <input name="substance" required />
                    </label>
                    <div className="grid-2">
                      <label className="field">
                        Reaction
                        <input name="reaction" placeholder="Hives" />
                      </label>
                      <label className="field">
                        Severity
                        <select name="severity" defaultValue="moderate">
                          <option value="mild">Mild</option>
                          <option value="moderate">Moderate</option>
                          <option value="severe">Severe</option>
                        </select>
                      </label>
                    </div>
                    <div className="form-foot">
                      <Submit>Add allergy</Submit>
                    </div>
                  </ActionForm>
                </details>
              </section>

              <section className="section">
                <div className="section-head">
                  <h2>Medications</h2>
                  <ActionButton action={prescribe.bind(null, slug, id)} className="linkish small" busy="Opening…">
                    Prescribe electronically
                  </ActionButton>
                </div>
                <ul className="lines">
                  {(c.medications ?? []).map((m) => (
                    <li key={m.id} style={m.status === "stopped" ? { opacity: 0.55 } : undefined}>
                      <span>
                        {m.name} {m.dose}
                        <span className="sub">
                          {m.frequency}
                          {m.status === "stopped" ? ", stopped" : `, since ${shortDate(m.started_on)}`}
                        </span>
                      </span>
                      <span className="end">
                        {m.status === "active" ? (
                          <ActionButton action={stopMedication.bind(null, slug, id, m.id)} className="linkish small" confirm={`Stop ${m.name}?`}>
                            Stop
                          </ActionButton>
                        ) : null}
                      </span>
                    </li>
                  ))}
                  {!c.medications?.length ? <li className="quiet">None.</li> : null}
                </ul>
                <details className="drawer" style={{ marginTop: 10 }}>
                  <summary>Add a medication</summary>
                  <ActionForm action={act("medication")}>
                    <label className="field">
                      Medication
                      <input name="name" required placeholder="Lisinopril" />
                    </label>
                    <div className="grid-2">
                      <label className="field">
                        Dose
                        <input name="dose" placeholder="10 mg" />
                      </label>
                      <label className="field">
                        How often
                        <input name="frequency" placeholder="Once a day" />
                      </label>
                    </div>
                    <div className="form-foot">
                      <Submit>Add medication</Submit>
                    </div>
                  </ActionForm>
                </details>
              </section>

              <section className="section">
                <div className="section-head">
                  <h2>Problems</h2>
                </div>
                <ul className="lines">
                  {(c.problems ?? []).map((x) => (
                    <li key={x.id}>
                      <span>
                        {x.description}
                        <span className="sub">
                          {x.icd10 ? `${x.icd10}, ` : ""}since {shortDate(x.noted_on)}
                        </span>
                      </span>
                      <span className="end">{x.status === "resolved" ? <span className="tag off">resolved</span> : null}</span>
                    </li>
                  ))}
                  {!c.problems?.length ? <li className="quiet">None listed.</li> : null}
                </ul>
                <details className="drawer" style={{ marginTop: 10 }}>
                  <summary>Add a problem</summary>
                  <ActionForm action={act("problem")}>
                    <div className="grid-2" style={{ gridTemplateColumns: "110px minmax(0,1fr)" }}>
                      <label className="field">
                        ICD-10
                        <input name="icd10" placeholder="I10" />
                      </label>
                      <label className="field">
                        Problem
                        <input name="description" required placeholder="Essential hypertension" />
                      </label>
                    </div>
                    <div className="form-foot">
                      <Submit>Add problem</Submit>
                    </div>
                  </ActionForm>
                </details>
              </section>

              <section className="section">
                <div className="section-head">
                  <h2>Vaccines</h2>
                </div>
                <ul className="lines">
                  {(c.immunizations ?? []).map((x) => (
                    <li key={x.id}>
                      <span>
                        {x.vaccine}
                        <span className="sub">
                          Lot {x.lot}
                          {x.site ? `, ${x.site}` : ""}
                        </span>
                      </span>
                      <span className="end small">{dateYear(x.given_at, ws.timezone)}</span>
                    </li>
                  ))}
                  {!c.immunizations?.length ? <li className="quiet">None recorded here.</li> : null}
                </ul>
                {vaccines?.length ? (
                  <details className="drawer" style={{ marginTop: 10 }}>
                    <summary>Give a vaccine</summary>
                    <ActionForm action={act("immunization")}>
                      <label className="field">
                        Vaccine
                        <select name="item_id" required>
                          {vaccines.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name} ({qty(x.on_hand)} on hand)
                            </option>
                          ))}
                        </select>
                        <span className="hint">The dose comes out of the soonest-expiring good lot, and the lot goes on the chart.</span>
                      </label>
                      <label className="field">
                        Site
                        <select name="site" defaultValue="Left deltoid">
                          <option>Left deltoid</option>
                          <option>Right deltoid</option>
                          <option>Left thigh</option>
                          <option>Right thigh</option>
                        </select>
                      </label>
                      <div className="form-foot">
                        <Submit busy="Recording…">Give and record</Submit>
                      </div>
                    </ActionForm>
                  </details>
                ) : null}
              </section>
            </>
          ) : null}

          <section className="section">
            <div className="section-head">
              <h2>Refills</h2>
            </div>
            <ul className="lines">
              {c.refills.map((r) => (
                <li key={r.id}>
                  <span>
                    {r.medication}
                    <span className="sub">
                      {r.pharmacy}
                      {r.question ? `. Asks: “${r.question}”` : ""}
                    </span>
                  </span>
                  <span className="end">
                    {r.status === "with_nurse" ? (
                      clinical ? (
                        <span className="row-actions">
                          <ActionButton action={decideRefill.bind(null, slug, id, r.id, "approved")} className="btn small">
                            Approve
                          </ActionButton>
                          <ActionButton action={decideRefill.bind(null, slug, id, r.id, "denied")} className="btn ghost small">
                            Deny
                          </ActionButton>
                        </span>
                      ) : (
                        <span className="tag wait">with a provider</span>
                      )
                    ) : (
                      <span className={`tag ${r.status === "approved" ? "ok" : "off"}`}>{r.status}</span>
                    )}
                  </span>
                </li>
              ))}
              {!c.refills.length ? <li className="quiet">No refill requests.</li> : null}
            </ul>
            <details className="drawer" style={{ marginTop: 10 }}>
              <summary>Take a refill request</summary>
              <ActionForm action={act("refill_request")}>
                <label className="field">
                  Medication
                  <input name="medication" required placeholder="Lisinopril 10 mg" list="meds" />
                  <datalist id="meds">
                    {activeMeds.map((m) => (
                      <option key={m.id} value={`${m.name} ${m.dose}`} />
                    ))}
                  </datalist>
                </label>
                <label className="field">
                  Pharmacy
                  <input name="pharmacy" placeholder="H-E-B Pharmacy, Bandera Rd" />
                </label>
                <label className="field">
                  Their question, if any
                  <input name="question" />
                </label>
                <div className="form-foot">
                  <Submit>Send to a provider</Submit>
                </div>
              </ActionForm>
            </details>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Insurance</h2>
            </div>
            <ul className="lines">
              {c.insurance.map((i) => (
                <li key={i.id} style={{ display: "block" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <span>
                      {i.payer}
                      <span className="sub">
                        Member {i.member_id || "ID missing"}
                        {i.group_no ? `, group ${i.group_no}` : ""}
                        {i.relationship !== "self" && i.subscriber_name ? `. Subscriber: ${i.subscriber_name} (${i.relationship})` : ""}
                      </span>
                      {i.active ? (
                        <span className="sub">
                          {i.copay ? `${money(i.copay)} copay` : "No copay"}
                          {i.coinsurance ? `, ${Number(i.coinsurance)}% coinsurance` : ""}
                          {i.deductible ? `, deductible ${money(i.deductible_met)} of ${money(i.deductible)} met` : ""}
                        </span>
                      ) : null}
                    </span>
                    <span className="end small">
                      {!i.active ? (
                        <span className="tag off">old plan</span>
                      ) : i.eligibility === "active" ? (
                        <span className="tag ok">covered</span>
                      ) : i.eligibility === "inactive" ? (
                        <span className="tag bad">not covered</span>
                      ) : (
                        <span className="mark">not checked</span>
                      )}
                      {i.active && i.checked_at ? <div className="quiet">checked {shortDate(i.checked_at, ws.timezone)}</div> : null}
                    </span>
                  </div>
                  {i.eligibility_note && i.active ? <p className="small quiet">{i.eligibility_note}</p> : null}
                  {i.active ? (
                    <p className="coverage-ask">
                      <ActionButton action={checkCoverage.bind(null, slug, id, i.id)} className="btn small ghost" busy="Asking the insurer…">
                        Check coverage now
                      </ActionButton>
                    </p>
                  ) : null}
                  {i.active ? (
                    <details className="fold">
                      <summary>Record a check made another way</summary>
                      <ActionForm action={act("eligibility")}>
                        <input type="hidden" name="policy_id" value={i.id} />
                        <div className="grid-2">
                          <label className="field">
                            What the insurer said
                            <select name="status" defaultValue="active">
                              <option value="active">Covered</option>
                              <option value="inactive">Not covered</option>
                            </select>
                          </label>
                          <label className="field">
                            Copay
                            <input name="copay" inputMode="decimal" defaultValue={String(i.copay)} />
                          </label>
                        </div>
                        <div className="grid-3">
                          <label className="field">
                            Coinsurance, %
                            <input name="coinsurance" inputMode="decimal" defaultValue={String(i.coinsurance)} />
                          </label>
                          <label className="field">
                            Deductible
                            <input name="deductible" inputMode="decimal" defaultValue={String(i.deductible)} />
                          </label>
                          <label className="field">
                            Met so far
                            <input name="deductible_met" inputMode="decimal" defaultValue={String(i.deductible_met)} />
                          </label>
                        </div>
                        <label className="field">
                          Reference or note
                          <input name="note" placeholder="Portal check, ref 88412" />
                        </label>
                        <div className="form-foot">
                          <Submit>Save the check</Submit>
                        </div>
                      </ActionForm>
                    </details>
                  ) : null}
                </li>
              ))}
              {!c.insurance.length ? <li className="quiet">Self-pay, or not on file.</li> : null}
            </ul>
            <details className="drawer" style={{ marginTop: 10 }}>
              <summary>Add insurance</summary>
              <ActionForm action={act("insurance")}>
                {ai ? <CardReader read={readCard.bind(null, slug, id)} /> : null}
                {payers?.length ? (
                  <label className="field">
                    Insurer
                    <select name="payer_id" required defaultValue="">
                      <option value="" disabled>
                        Choose…
                      </option>
                      {payers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <span className="hint">The list comes from Billing setup.</span>
                  </label>
                ) : (
                  <label className="field">
                    Insurer
                    <input name="payer" required placeholder="Blue Cross Blue Shield of Texas" />
                  </label>
                )}
                <div className="grid-2">
                  <label className="field">
                    Member ID
                    <input name="member_id" />
                  </label>
                  <label className="field">
                    Group
                    <input name="group_no" />
                  </label>
                </div>
                <div className="grid-2">
                  <label className="field">
                    Patient is the
                    <select name="relationship" defaultValue="self">
                      <option value="self">Subscriber</option>
                      <option value="spouse">Subscriber&rsquo;s spouse</option>
                      <option value="child">Subscriber&rsquo;s child</option>
                      <option value="other">Other dependent</option>
                    </select>
                  </label>
                  <label className="field">
                    Subscriber&rsquo;s name, if not the patient
                    <input name="subscriber_name" />
                  </label>
                </div>
                <div className="grid-3">
                  <label className="field">
                    Copay
                    <input name="copay" inputMode="decimal" />
                  </label>
                  <label className="field">
                    Coinsurance, %
                    <input name="coinsurance" inputMode="decimal" />
                  </label>
                  <label className="field">
                    Deductible
                    <input name="deductible" inputMode="decimal" />
                  </label>
                </div>
                <p className="small quiet">A new plan replaces the old one; the old one stays on file.</p>
                <div className="form-foot">
                  <Submit>Add insurance</Submit>
                </div>
              </ActionForm>
            </details>
          </section>
          <p className="quiet small" style={{ marginTop: 18 }}>
            Opening this chart was logged, with who and when.
          </p>
        </aside>
      </div>
    </>
  );
}
