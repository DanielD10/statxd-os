import { addLabResults, labStep, orderLabs, reviewLab } from "@/lib/act/clinic-connect";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { shortDate, when } from "@/lib/format";
import { COMMON_TESTS, FLAG, LAB_STATUS } from "@/lib/labs";
import type { Ctx } from "@/lib/workspace";

export type LabResult = { id: string; code: string; name: string; value: string; units: string; ref_range: string; flag: string; final: boolean; observed_at: string | null; note: string };
export type LabOrder = {
  id: string;
  number: number;
  lab: string;
  tests: { code: string; name: string }[];
  diagnoses: string[];
  priority: string;
  fasting: boolean;
  status: string;
  accession: string;
  notes: string;
  ordered_at: string;
  collected_at: string | null;
  resulted_at: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  provider: string | null;
  results: LabResult[] | null;
};

const LABS = ["In-house", "Quest Diagnostics", "LabCorp", "BioReference", "Clinical Pathology Laboratories"];

const statusTag = (s: string) => {
  const cls = s === "reviewed" ? "tag ok" : s === "resulted" ? "tag wait" : s === "cancelled" ? "tag off" : "tag";
  return <span className={cls}>{LAB_STATUS[s] ?? s}</span>;
};

/** The flag column: high and low in red, critical highlighted because someone has to act on it today. */
export function Flag({ flag }: { flag: string }) {
  if (!flag || flag === "N") return null;
  const words = FLAG[flag] ?? flag;
  return flag === "HH" || flag === "LL" ? <span className="mark lab-critical">{words}</span> : <span className="lab-flag">{words}</span>;
}

export function ResultsTable({ results }: { results: LabResult[] }) {
  return (
    <div className="table-wrap">
      <table className="ledger lab-results">
        <thead>
          <tr>
            <th>Test</th>
            <th className="num">Result</th>
            <th>Units</th>
            <th>Normal range</th>
            <th>Flag</th>
          </tr>
        </thead>
        <tbody>
          {results.map((r) => (
            <tr key={r.id} className={r.flag && r.flag !== "N" ? "abnormal" : undefined}>
              <td>
                {r.name}
                {r.note ? <span className="sub">{r.note}</span> : null}
                {!r.final ? <span className="sub">Preliminary</span> : null}
              </td>
              <td className="num">{r.value}</td>
              <td>{r.units}</td>
              <td>{r.ref_range}</td>
              <td>
                <Flag flag={r.flag} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A patient's labs on their chart: what's ordered, where it is, and (for providers) the results to sign off. */
export async function LabsSection({ ctx, slug, contactId, problems }: { ctx: Ctx; slug: string; contactId: string; problems: string[] }) {
  const { supabase, ws, base, role } = ctx;
  const clinical = role === "owner" || role === "provider";
  const { data } = await supabase.rpc("labs_for", { p_contact: contactId });
  const orders = (data ?? []) as unknown as LabOrder[];
  const open = orders.filter((o) => o.status !== "cancelled");

  return (
    <section className="section" id="labs">
      <div className="section-head">
        <h2>Labs</h2>
        <span className="aside">{clinical ? "Results wait here for the ordering provider to sign off." : "Results are for providers. You can track where each order is."}</span>
      </div>
      {open.map((o) => (
        <article className="note lab-order" key={o.id} id={`lab-${o.number}`}>
          <div className="note-head">
            <span>
              <b>{o.tests.map((t) => t.name).join(", ")}</b>
              <span className="quiet">
                {" "}
                Order {o.number}, {o.lab}
                {o.priority === "stat" ? ", STAT" : ""}
                {o.provider ? `, ${o.provider}` : ""}
              </span>
            </span>
            {statusTag(o.status)}
          </div>
          <p className="small quiet lab-dates">
            Ordered {when(o.ordered_at, ws.timezone)}
            {o.collected_at ? `. Collected ${when(o.collected_at, ws.timezone)}` : ""}
            {o.accession ? `, accession ${o.accession}` : ""}
            {o.resulted_at ? `. Results ${when(o.resulted_at, ws.timezone)}` : ""}
            {o.fasting ? ". Fasting" : ""}
            {o.diagnoses.length ? `. For ${o.diagnoses.join(", ")}` : ""}.
          </p>
          {clinical && o.results?.length ? <ResultsTable results={o.results} /> : null}
          {o.status === "reviewed" && clinical ? (
            <p className="small review-note">
              Signed off {o.reviewed_at ? shortDate(o.reviewed_at, ws.timezone) : ""}
              {o.review_note ? `: ${o.review_note}` : "."}
            </p>
          ) : null}
          <div className="lab-actions">
            {o.status === "ordered" ? (
              <details className="fold">
                <summary>Mark collected</summary>
                <ActionForm action={labStep.bind(null, slug, o.id, "collected")} className="form tight">
                  <label className="field">
                    Specimen or accession number, if there is one
                    <input name="accession" maxLength={40} />
                  </label>
                  <div className="form-foot">
                    <Submit>Mark collected</Submit>
                  </div>
                </ActionForm>
              </details>
            ) : null}
            {o.status === "ordered" || o.status === "collected" ? (
              <details className="fold">
                <summary>Sent to {o.lab === "In-house" ? "the lab" : o.lab}</summary>
                <ActionForm action={labStep.bind(null, slug, o.id, "sent")} className="form tight">
                  <label className="field">
                    The lab&rsquo;s accession number
                    <input name="accession" maxLength={40} defaultValue={o.accession} />
                  </label>
                  <div className="form-foot">
                    <Submit>Mark sent</Submit>
                  </div>
                </ActionForm>
              </details>
            ) : null}
            {clinical && ["ordered", "collected", "sent", "resulted"].includes(o.status) ? (
              <details className="fold">
                <summary>{o.status === "resulted" ? "Add more results" : "Enter results"}</summary>
                <ActionForm action={addLabResults.bind(null, slug, o.id)} className="form tight">
                  <div className="lab-entry">
                    <span className="small quiet">Test</span>
                    <span className="small quiet">Result</span>
                    <span className="small quiet">Units</span>
                    <span className="small quiet">Range</span>
                    <span className="small quiet">Flag</span>
                    {[...o.tests.map((t) => t.name), "", ""].map((name, i) => (
                      <EntryRow key={i} name={name} />
                    ))}
                  </div>
                  <p className="small quiet">From a lab&rsquo;s results file, use Labs, Bring in results, and it files itself.</p>
                  <div className="form-foot">
                    <Submit>Save results</Submit>
                  </div>
                </ActionForm>
              </details>
            ) : null}
            {clinical && o.status === "resulted" ? (
              <details className="fold" open={o.results?.some((r) => r.flag === "HH" || r.flag === "LL")}>
                <summary>Sign off</summary>
                <ActionForm action={reviewLab.bind(null, slug, o.id)} className="form tight">
                  <label className="field">
                    What you&rsquo;ll do about it
                    <textarea name="note" rows={2} maxLength={1000} placeholder="Normal. Told the patient by phone." />
                  </label>
                  <div className="form-foot">
                    <Submit>Sign off</Submit>
                  </div>
                </ActionForm>
              </details>
            ) : null}
            {["ordered", "collected", "sent"].includes(o.status) ? (
              <ActionButton action={labStep.bind(null, slug, o.id, "cancelled")} className="linkish small" confirm="Cancel this lab order?">
                Cancel order
              </ActionButton>
            ) : null}
            <a className="small" href={`${base}/labs/${o.id}`}>
              Requisition
            </a>
          </div>
        </article>
      ))}
      {!open.length ? <p className="empty">No labs ordered.</p> : null}
      {clinical ? (
        <details className="drawer" style={{ marginTop: 10 }}>
          <summary>Order labs</summary>
          <ActionForm action={orderLabs.bind(null, slug, contactId)}>
            <fieldset className="lab-picks">
              <legend>Tests</legend>
              {COMMON_TESTS.map((t) => (
                <label key={t.code} className="check">
                  <input type="checkbox" name="test" value={t.code} /> {t.name}
                </label>
              ))}
            </fieldset>
            <label className="field">
              Other tests, one per line
              <textarea name="other" rows={2} placeholder="Magnesium" />
            </label>
            <div className="grid-2">
              <label className="field">
                Lab
                <input name="lab" list="labs-list" defaultValue="In-house" maxLength={60} />
              </label>
              <label className="field">
                For diagnoses
                <input name="diagnoses" defaultValue={problems.join(", ")} placeholder="E11.9, I10" />
              </label>
            </div>
            <datalist id="labs-list">
              {LABS.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
            <div className="checks-row">
              <label className="check">
                <input type="checkbox" name="stat" value="yes" /> STAT
              </label>
              <label className="check">
                <input type="checkbox" name="fasting" value="yes" /> Fasting
              </label>
            </div>
            <label className="field">
              Note to the lab
              <input name="notes" maxLength={1000} />
            </label>
            <div className="form-foot">
              <Submit busy="Ordering…">Order</Submit>
            </div>
          </ActionForm>
        </details>
      ) : null}
    </section>
  );
}

function EntryRow({ name }: { name: string }) {
  return (
    <>
      <input name="name" defaultValue={name} aria-label="Test" maxLength={120} />
      <input name="value" aria-label="Result" maxLength={200} />
      <input name="units" aria-label="Units" maxLength={40} />
      <input name="ref_range" aria-label="Normal range" maxLength={60} />
      <select name="flag" aria-label="Flag" defaultValue="">
        <option value="">Normal</option>
        <option value="H">High</option>
        <option value="L">Low</option>
        <option value="HH">Critical high</option>
        <option value="LL">Critical low</option>
        <option value="A">Abnormal</option>
      </select>
    </>
  );
}
