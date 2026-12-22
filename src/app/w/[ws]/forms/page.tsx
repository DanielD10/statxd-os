import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/forms";
import { textForm, voidForm } from "@/lib/act/forms";
import { LEADS } from "@/lib/act/run";
import { REQUEST_STATUS } from "@/lib/forms";
import { fullName, when } from "@/lib/format";
import { can } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Forms sent" };

const SHOW = {
  waiting: { label: "Waiting", statuses: ["sent", "viewed"] },
  signed: { label: "Signed", statuses: ["completed"] },
  other: { label: "Declined or called off", statuses: ["declined", "void"] },
} as const;

export default async function FormsSent({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ show?: string }> }) {
  const { ws: slug } = await params;
  const { show: raw } = await searchParams;
  const show = (raw && raw in SHOW ? raw : "waiting") as keyof typeof SHOW;
  const { supabase, ws, role, words } = await loadWorkspace(slug);
  const base = `/w/${ws.slug}`;
  const { data: rows } = await supabase
    .from("form_requests")
    .select("id, title, kind, status, created_at, viewed_at, completed_at, expires_at, contact:contacts(id, first_name, last_name)")
    .eq("workspace_id", ws.id)
    .in("status", [...SHOW[show].statuses])
    .order(show === "waiting" ? "created_at" : "completed_at", { ascending: false })
    .limit(200);
  const now = new Date().toISOString();

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/people`}>
            {words.people}
          </Link>
          <h1>Forms sent</h1>
          <p className="lede">Intake forms, consents and estimates out for signature, and who has signed.</p>
        </div>
        {can(role, LEADS) ? (
          <div className="actions">
            <Link className="btn ghost" href={`${base}/settings/forms`}>
              Edit the forms
            </Link>
          </div>
        ) : null}
      </div>

      <nav className="tabs" aria-label="Which forms">
        {(Object.keys(SHOW) as (keyof typeof SHOW)[]).map((k) => (
          <Link key={k} href={`${base}/forms?show=${k}`} aria-current={k === show ? "page" : undefined}>
            {SHOW[k].label}
          </Link>
        ))}
      </nav>

      <section className="section">
        {rows?.length ? (
          <div className="table-wrap">
            <table className="ledger middle">
              <thead>
                <tr>
                  <th>{words.person.charAt(0).toUpperCase() + words.person.slice(1)}</th>
                  <th>Form</th>
                  <th>Where it is</th>
                  <th>{show === "waiting" ? "Sent" : "When"}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const expired = (r.status === "sent" || r.status === "viewed") && r.expires_at <= now;
                  return (
                    <tr key={r.id}>
                      <td>{r.contact ? <Link href={`${base}/people/${r.contact.id}`}>{fullName(r.contact)}</Link> : "Removed"}</td>
                      <td>
                        <Link href={`${base}/forms/${r.id}`}>{r.title}</Link>
                      </td>
                      <td>
                        <span className={`tag ${r.status === "completed" ? "ok" : expired || r.status === "declined" ? "bad" : r.status === "void" ? "off" : "wait"}`}>
                          {expired ? "Expired" : (REQUEST_STATUS[r.status] ?? r.status)}
                        </span>
                        {r.status === "viewed" && r.viewed_at ? <span className="small quiet"> {when(r.viewed_at, ws.timezone)}</span> : null}
                      </td>
                      <td>{when(show === "waiting" ? r.created_at : (r.completed_at ?? r.created_at), ws.timezone)}</td>
                      <td className="row-actions">
                        {show === "waiting" && !expired ? (
                          <>
                            <ActionButton action={textForm.bind(null, slug, r.id)} className="btn ghost small" busy="Texting…">
                              Text it again
                            </ActionButton>
                            <ActionButton action={voidForm.bind(null, slug, r.id)} className="btn ghost small" busy="Calling off…" confirm={`Call off ${r.title}? The link will stop working.`}>
                              Call off
                            </ActionButton>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="quiet">
            {show === "waiting"
              ? `Nothing waiting. Send a form from anyone's page in ${words.people}.`
              : show === "signed"
                ? "Nothing signed yet."
                : "Nothing declined or called off."}
          </p>
        )}
      </section>
    </>
  );
}
