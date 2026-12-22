import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { postPayments } from "@/lib/act/claims";
import { fetchPayments } from "@/lib/act/clinic-connect";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { demo835, type DemoRemitClaim } from "@/lib/claims/x12";
import { money, plural, shortDate } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Claim and payment files" };

type Sample = { payer: { name: string; code: string; kind: string }; practice: { legal_name: string; npi: string | null }; claims: DemoRemitClaim[] };

export default async function Files({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ sample?: string }> }) {
  const { ws: slug } = await params;
  const { sample } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing"]);

  const [{ data: batches }, { data: remits }, { data: profile }] = await Promise.all([
    supabase.from("claim_batches").select("id, number, created_at, claim_count, total").eq("workspace_id", ws.id).order("number", { ascending: false }).limit(60),
    supabase.from("remittances").select("id, payer_name, trace, paid_on, amount, claim_count, posted_at").eq("workspace_id", ws.id).order("posted_at", { ascending: false }).limit(60),
    supabase.from("billing_profiles").select("clearinghouse").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  const direct = profile?.clearinghouse === "stedi";

  let sampleText = "";
  let sampleNote = "";
  if (sample && ws.is_demo) {
    const { data, error } = await supabase.rpc("demo_remit_claims", { p_ws: ws.id });
    if (error) sampleNote = error.message;
    else {
      const s = data as unknown as Sample;
      sampleText = demo835(s.payer, s.practice, s.claims, new Date());
      sampleNote = `A payment file ${s.payer.name} would send for the ${plural(s.claims.length, "claim")} it has. Post it to see payments, write-offs and patient balances land.`;
    }
  }

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/claims`}>Claims</Link>
          </p>
          <h1>Claim and payment files</h1>
          <p className="lede">
            {direct
              ? "Claims go straight to the clearinghouse, and insurers' payment files come back each morning on their own. You can also bring them in now, or post a file by hand."
              : "Claims go to your clearinghouse as 837P files. Insurers answer with 835 payment files; post one here and every claim in it updates itself."}
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {direct ? (
            <section className="section">
              <div className="section-head">
                <h2>Payments from the clearinghouse</h2>
                <span className="aside">Checked every morning</span>
              </div>
              <p className="small">Payment files waiting at the clearinghouse for this practice post themselves: claims paid, write-offs taken, and what patients owe sent to their bills.</p>
              <ActionButton action={fetchPayments.bind(null, slug)} className="btn" busy="Checking…">
                Bring them in now
              </ActionButton>
            </section>
          ) : null}

          <section className="section">
            <div className="section-head">
              <h2>{direct ? "Post a payment file by hand" : "Post a payment file"}</h2>
              {ws.is_demo ? (
                <Link href={`${base}/claims/files?sample=1`} className="aside">
                  Fill in a sample from the demo
                </Link>
              ) : null}
            </div>
            {sampleNote ? <p className="small" style={{ marginBottom: 10 }}>{sampleNote}</p> : null}
            <ActionForm action={postPayments.bind(null, slug)}>
              <label className="field">
                The 835 file
                <input type="file" name="file" accept=".835,.txt,.edi,.x12,text/plain" />
              </label>
              <label className="field">
                Or paste it
                <textarea name="text" rows={sampleText ? 12 : 5} defaultValue={sampleText} spellCheck={false} style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12.5 }} />
              </label>
              <div className="form-foot">
                <Submit busy="Posting…">Post the payments</Submit>
              </div>
            </ActionForm>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Payments posted</h2>
            </div>
            {remits?.length ? (
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Insurer</th>
                      <th>Paid</th>
                      <th>Trace</th>
                      <th className="num">Claims</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {remits.map((r) => (
                      <tr key={r.id}>
                        <td>{r.payer_name}</td>
                        <td>{r.paid_on ? shortDate(r.paid_on) : shortDate(r.posted_at, ws.timezone)}</td>
                        <td className="small">{r.trace}</td>
                        <td className="num">{r.claim_count}</td>
                        <td className="num">{money(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">No payment files posted yet.</p>
            )}
          </section>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Claim files sent</h2>
            </div>
            {batches?.length ? (
              <ul className="lines">
                {batches.map((b) => (
                  <li key={b.id} id={`batch-${b.number}`}>
                    <span>
                      Batch {b.number}
                      <span className="sub">
                        {shortDate(b.created_at, ws.timezone)}, {plural(b.claim_count, "claim")}, {money(b.total)}
                      </span>
                    </span>
                    <span className="end small">
                      <a href={`${base}/claims/files/837/${b.id}`} download>
                        Download 837
                      </a>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">No claims sent yet.</p>
            )}
            <p className="small quiet" style={{ marginTop: 10 }}>
              Upload each file to your clearinghouse. They check it, send back acceptances and rejections, and pass the claims on to each insurer.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
