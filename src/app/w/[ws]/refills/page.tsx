import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { decideRefill, takeRefill } from "@/lib/act/clinic";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { dateYear, plural, when } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Refills" };

type Queue = {
  refills: { id: string; contact_id: string; patient: string; medication: string; pharmacy: string; question: string; source: string; created_at: string }[];
  unsigned: { encounter_id: string; contact_id: string; patient: string; visit_type: string; started_at: string; provider: string | null }[];
};

const SOURCE: Record<string, string> = { aide: "via AIDE", phone: "by phone", portal: "online", walk_in: "at the desk" };

export default async function Refills({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "provider", "front_desk", "billing"]);
  const clinical = role === "owner" || role === "provider";

  const [{ data }, { data: people }] = await Promise.all([
    supabase.rpc("clinic_queue", { p_ws: ws.id }),
    supabase.from("contacts").select("id, first_name, last_name, dob").eq("workspace_id", ws.id).eq("archived", false).order("last_name").order("first_name").limit(2000),
  ]);
  const q = (data as Queue | null) ?? { refills: [], unsigned: [] };

  return (
    <>
      <div className="head">
        <div>
          <h1>Refills</h1>
          <p className="lede">
            {q.refills.length ? `${plural(q.refills.length, "request")} waiting on a provider, oldest first.` : "No refill requests waiting."}
            {clinical && q.unsigned.length ? ` ${plural(q.unsigned.length, "visit note")} still to sign.` : ""}
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Patient</th>
                  <th>Medication</th>
                  <th>Pharmacy</th>
                  <th>Came in</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {q.refills.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`${base}/people/${r.contact_id}/chart`}>{r.patient}</Link>
                    </td>
                    <td>
                      {r.medication}
                      {r.question ? <div className="small quiet">Asks: “{r.question}”</div> : null}
                    </td>
                    <td>{r.pharmacy}</td>
                    <td>
                      <span className="mark">{when(r.created_at, ws.timezone)}</span>
                      <div className="small quiet">{SOURCE[r.source] ?? r.source}</div>
                    </td>
                    <td className="num">
                      {clinical ? (
                        <span className="row-actions">
                          <ActionButton action={decideRefill.bind(null, slug, r.contact_id, r.id, "approved")} className="btn small">
                            Approve
                          </ActionButton>
                          <ActionButton action={decideRefill.bind(null, slug, r.contact_id, r.id, "denied")} className="btn ghost small">
                            Deny
                          </ActionButton>
                        </span>
                      ) : (
                        <span className="tag wait">with a provider</span>
                      )}
                    </td>
                  </tr>
                ))}
                {!q.refills.length ? (
                  <tr>
                    <td colSpan={5} className="quiet">
                      The queue is clear. Requests taken by phone, at the desk or by AIDE land here.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {clinical && q.unsigned.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Notes to sign</h2>
              </div>
              <ul className="lines">
                {q.unsigned.map((u) => (
                  <li key={u.encounter_id}>
                    <span>
                      <Link href={`${base}/people/${u.contact_id}/chart#visit-${u.encounter_id}`}>{u.patient}</Link>
                      <span className="sub">
                        {u.visit_type}
                        {u.provider ? `, ${u.provider}` : ""}
                      </span>
                    </span>
                    <span className="end small">
                      <span className="mark">{when(u.started_at, ws.timezone)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Take a request</h2>
            </div>
            <ActionForm action={takeRefill.bind(null, slug)}>
              <label className="field">
                Patient
                <select name="contact_id" required defaultValue="">
                  <option value="" disabled>
                    Choose…
                  </option>
                  {(people ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.last_name}, {p.first_name}
                      {p.dob ? ` (born ${dateYear(p.dob)})` : ""}
                    </option>
                  ))}
                </select>
                <span className="hint">Check the date of birth before you pick.</span>
              </label>
              <label className="field">
                Medication
                <input name="medication" required placeholder="Metformin 500 mg" />
              </label>
              <label className="field">
                Pharmacy
                <input name="pharmacy" placeholder="Walgreens, Culebra Rd" />
              </label>
              <label className="field">
                Their question, if any
                <input name="question" />
              </label>
              <input type="hidden" name="source" value="phone" />
              <div className="form-foot">
                <Submit>Send to a provider</Submit>
              </div>
            </ActionForm>
            <p className="quiet small" style={{ marginTop: 12 }}>
              Looking at this list is logged, like opening a chart.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
