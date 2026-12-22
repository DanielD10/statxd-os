import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton, CopyLink } from "@/components/forms";
import { PrintButton } from "@/components/print";
import { Signature } from "@/components/signature";
import { textForm, voidForm } from "@/lib/act/forms";
import { answerText, EVENT_LABEL, REQUEST_STATUS, type Snapshot } from "@/lib/forms";
import { dateYear, fullName, money, qty, time } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Signed copy" };

/** The form as it was sent, what was answered, the signature, and the record of how it was signed. */
export default async function FormCopy({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const { supabase, ws } = await loadWorkspace(slug);
  const base = `/w/${ws.slug}`;
  const { data: r } = await supabase
    .from("form_requests")
    .select("id, title, kind, status, token, snapshot, sign_method, sign_path, signer_name, signer_ip, signer_agent, doc_hash, decline_reason, created_at, viewed_at, completed_at, expires_at, invoice_id, contact:contacts(id, first_name, last_name)")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (!r) notFound();
  const [{ data: opened }, { data: events }] = await Promise.all([
    supabase.rpc("form_open", { p_request: id }),
    supabase.from("form_events").select("event, detail, at").eq("request_id", id).order("at").order("id"),
  ]);
  const o = (opened ?? {}) as { answers?: Record<string, string> | null; hidden?: boolean };
  const s = r.snapshot as unknown as Snapshot;
  const tz = ws.timezone;
  const stamp = (iso: string) => `${dateYear(iso, tz)}, ${time(iso, tz)}`;
  const waiting = (r.status === "sent" || r.status === "viewed") && new Date(r.expires_at) > new Date();
  const status = (r.status === "sent" || r.status === "viewed") && !waiting ? "expired" : r.status;

  return (
    <>
      <div className="head no-print">
        <div>
          <Link className="back" href={`${base}/forms`}>
            Forms sent
          </Link>
          <h1>{r.title}</h1>
          <p className="lede form-who">
            {r.contact ? <Link href={`${base}/people/${r.contact.id}`}>{fullName(r.contact)}</Link> : null}
            <span className={`tag ${status === "completed" ? "ok" : status === "declined" || status === "expired" ? "bad" : status === "void" ? "off" : "wait"}`}>{REQUEST_STATUS[status] ?? status}</span>
          </p>
        </div>
        <div className="actions">
          {r.status === "completed" ? <PrintButton label="Print the signed copy" /> : null}
          {r.kind === "estimate" && r.invoice_id ? (
            <Link className="btn ghost" href={`${base}/billing/${r.invoice_id}`}>
              The estimate
            </Link>
          ) : null}
        </div>
      </div>

      {waiting ? (
        <section className="section no-print">
          <div className="section-head">
            <h2>Waiting on them</h2>
          </div>
          <p className="small quiet" style={{ marginTop: 0 }}>
            The link works until {dateYear(r.expires_at, tz)}. Text it, copy it, or open it on a tablet at the desk and hand it over.
          </p>
          <CopyLink url={`${siteUrl()}/sign/${r.token}`} label="Their link" />
          <div className="actions" style={{ marginTop: 10 }}>
            <ActionButton action={textForm.bind(null, slug, r.id)} className="btn small" busy="Texting…">
              Text it to them
            </ActionButton>
            <ActionButton action={voidForm.bind(null, slug, r.id)} className="btn ghost small" busy="Calling off…" confirm="Call this off? The link will stop working.">
              Call it off
            </ActionButton>
          </div>
        </section>
      ) : null}

      <article className="signed-copy">
        <header className="print-only">
          <h1>{ws.name}</h1>
          <h2>{r.title}</h2>
        </header>
        {s.intro ? <p className="quiet">{s.intro}</p> : null}

        {r.kind === "estimate" ? (
          <table className="ledger">
            <thead>
              <tr>
                <th>Line</th>
                <th className="num">Qty</th>
                <th className="num">Price</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {(s.lines ?? []).map((l, i) => (
                <tr key={i}>
                  <td>{l.description}</td>
                  <td className="num">{qty(Number(l.qty))}</td>
                  <td className="num">{money(Number(l.unit_price))}</td>
                  <td className="num">{money(Number(l.amount))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>Total{Number(s.tax) > 0 ? `, with ${money(Number(s.tax))} sales tax` : ""}</td>
                <td className="num">{money(Number(s.total))}</td>
              </tr>
            </tfoot>
          </table>
        ) : null}

        {s.fields?.length ? (
          <dl className="answers">
            {s.fields.map((f) => (
              <div key={f.key}>
                <dt>{f.label}</dt>
                <dd>{o.hidden ? <span className="quiet">Medical answers: the owner and providers see these.</span> : answerText(f, o.answers?.[f.key]) || <span className="quiet">—</span>}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {s.body ? (
          <section className="sign-terms">
            {s.body.split(/\n{2,}/).map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </section>
        ) : null}

        {r.status === "completed" ? (
          <div className="sign-sealed">
            <Signature method={r.sign_method} path={r.sign_path} name={r.signer_name} />
            <p>
              {r.sign_method ? "Signed" : "Sent"} by <strong>{r.signer_name}</strong>, {stamp(r.completed_at!)}
              {r.sign_method === "typed" ? ", typed" : r.sign_method === "drawn" ? ", drawn" : ""}
            </p>
          </div>
        ) : r.status === "declined" ? (
          <p className="pay-note">Declined {r.completed_at ? stamp(r.completed_at) : ""}{r.decline_reason ? `: ${r.decline_reason}` : "."}</p>
        ) : null}

        <section className="section signing-record">
          <div className="section-head">
            <h2>Signing record</h2>
          </div>
          <table className="ledger">
            <tbody>
              {(events ?? []).map((e, i) => (
                <tr key={i}>
                  <td>{stamp(e.at)}</td>
                  <td>{EVENT_LABEL[e.event] ?? e.event}</td>
                  <td className="quiet">{e.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.status === "completed" ? (
            <dl className="answers record">
              <div>
                <dt>From</dt>
                <dd>{r.signer_ip ?? "Not recorded"}</dd>
              </div>
              <div>
                <dt>Browser</dt>
                <dd className="mono-break">{r.signer_agent ?? "Not recorded"}</dd>
              </div>
              <div>
                <dt>Consent</dt>
                <dd>{r.sign_method ? "Agreed to sign electronically, with the right to a paper copy" : "No signature asked"}</dd>
              </div>
              <div>
                <dt>Seal</dt>
                <dd className="mono-break">{r.doc_hash}</dd>
              </div>
              <div>
                <dt>Record</dt>
                <dd className="mono-break">{r.id}</dd>
              </div>
            </dl>
          ) : null}
          <p className="small quiet">
            The seal is a SHA-256 hash of the document as sent, the answers, the signature and the moment it was signed. Change any of them and the seal no longer matches.
          </p>
        </section>
      </article>
    </>
  );
}
