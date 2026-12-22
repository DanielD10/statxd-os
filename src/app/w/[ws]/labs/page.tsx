import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { importLabFile, labStep } from "@/lib/act/clinic-connect";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { plural, when } from "@/lib/format";
import { LAB_STATUS } from "@/lib/labs";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Labs" };

type Review = { id: string; number: number; contact_id: string; patient: string; tests: { name: string }[]; resulted_at: string; abnormal: number; critical: number };

export default async function Labs({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "provider", "front_desk"]);
  const clinical = role === "owner" || role === "provider";

  const [{ data: queue }, { data: open }, { data: done }] = await Promise.all([
    clinical ? supabase.rpc("labs_to_review", { p_ws: ws.id }) : Promise.resolve({ data: [] }),
    supabase
      .from("lab_orders")
      .select("id, number, lab, tests, status, priority, accession, ordered_at, collected_at, contact:contacts(id, first_name, last_name)")
      .eq("workspace_id", ws.id)
      .in("status", ["ordered", "collected", "sent"])
      .order("ordered_at"),
    supabase
      .from("lab_orders")
      .select("id, number, lab, tests, reviewed_at, contact:contacts(id, first_name, last_name)")
      .eq("workspace_id", ws.id)
      .eq("status", "reviewed")
      .order("reviewed_at", { ascending: false })
      .limit(10),
  ]);
  const review = (queue ?? []) as unknown as Review[];
  const names = (t: unknown) => (t as { name: string }[]).map((x) => x.name).join(", ");
  const critical = review.filter((r) => r.critical > 0).length;

  return (
    <>
      <div className="head">
        <div>
          <h1>Labs</h1>
          <p className="lede">
            {clinical ? (review.length ? `${plural(review.length, "result")} waiting on review${critical ? `, ${critical} critical` : ""}. ` : "No results waiting on review. ") : ""}
            {open?.length ? `${plural(open.length, "order")} still out.` : "No orders out."}
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {clinical ? (
            <section className="section">
              <div className="section-head">
                <h2>Waiting on review</h2>
                <span className="aside">Critical first, then oldest</span>
              </div>
              <ul className="lines">
                {review.map((r) => (
                  <li key={r.id}>
                    <span>
                      <Link href={`${base}/people/${r.contact_id}/chart#lab-${r.number}`}>{r.patient}</Link>
                      <span className="sub">
                        {names(r.tests)}, order {r.number}
                      </span>
                    </span>
                    <span className="end small">
                      {r.critical ? <span className="mark lab-critical">{plural(r.critical, "critical value")}</span> : r.abnormal ? <span className="lab-flag">{plural(r.abnormal, "abnormal value")}</span> : <span className="tag ok">all normal</span>}
                      <div className="quiet">back {when(r.resulted_at, ws.timezone)}</div>
                    </span>
                  </li>
                ))}
                {!review.length ? <li className="quiet">Nothing to read. Results land here as they come in.</li> : null}
              </ul>
            </section>
          ) : null}

          <section className="section">
            <div className="section-head">
              <h2>Still out</h2>
              <span className="aside">Ordered, collected or at the lab</span>
            </div>
            <div className="table-wrap">
              <table className="ledger middle">
                <thead>
                  <tr>
                    <th>Patient</th>
                    <th>Tests</th>
                    <th>Lab</th>
                    <th>Where it is</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(open ?? []).map((o) => (
                    <tr key={o.id}>
                      <td>
                        {o.contact ? <Link href={`${base}/people/${o.contact.id}/chart#lab-${o.number}`}>{`${o.contact.first_name} ${o.contact.last_name}`}</Link> : "—"}
                        <span className="sub">
                          Order {o.number}
                          {o.priority === "stat" ? ", STAT" : ""}
                        </span>
                      </td>
                      <td>{names(o.tests)}</td>
                      <td>
                        {o.lab}
                        {o.accession ? <span className="sub">{o.accession}</span> : null}
                      </td>
                      <td>
                        <span className="tag">{LAB_STATUS[o.status]}</span>
                        <span className="sub">{when(o.collected_at ?? o.ordered_at, ws.timezone)}</span>
                      </td>
                      <td>
                        <div className="row-actions">
                          {o.status === "ordered" ? (
                            <ActionButton action={labStep.bind(null, slug, o.id, "collected")} className="btn small ghost">
                              Collected
                            </ActionButton>
                          ) : null}
                          {o.status !== "sent" ? (
                            <ActionButton action={labStep.bind(null, slug, o.id, "sent")} className="btn small ghost">
                              Sent
                            </ActionButton>
                          ) : null}
                          <Link className="btn small ghost" href={`${base}/labs/${o.id}`}>
                            Requisition
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!open?.length ? (
                    <tr>
                      <td colSpan={5} className="quiet">
                        Nothing out. Order labs from a patient&rsquo;s chart.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside>
          {clinical ? (
            <section className="section">
              <div className="section-head">
                <h2>Bring in results</h2>
              </div>
              <p className="small">
                Labs send results as an HL7 file. Each result files itself on the right patient by the order number on the requisition, and waits here for review.
              </p>
              <ActionForm action={importLabFile.bind(null, slug)}>
                <label className="field">
                  Results file
                  <input type="file" name="file" accept=".hl7,.txt,.oru,text/plain" />
                </label>
                <details className="fold">
                  <summary>Or paste it</summary>
                  <label className="field" style={{ marginTop: 8 }}>
                    HL7 text
                    <textarea name="text" rows={5} spellCheck={false} placeholder="MSH|^~\&|…" />
                  </label>
                </details>
                <div className="form-foot">
                  <Submit busy="Reading…">File the results</Submit>
                </div>
              </ActionForm>
            </section>
          ) : null}
          <section className="section">
            <div className="section-head">
              <h2>Signed off lately</h2>
            </div>
            <ul className="lines">
              {(done ?? []).map((o) => (
                <li key={o.id}>
                  <span>
                    {o.contact ? <Link href={`${base}/people/${o.contact.id}/chart#lab-${o.number}`}>{`${o.contact.first_name} ${o.contact.last_name}`}</Link> : "—"}
                    <span className="sub">{names(o.tests)}</span>
                  </span>
                  <span className="end small quiet">{o.reviewed_at ? when(o.reviewed_at, ws.timezone) : ""}</span>
                </li>
              ))}
              {!done?.length ? <li className="quiet">None yet.</li> : null}
            </ul>
          </section>
        </aside>
      </div>
    </>
  );
}
