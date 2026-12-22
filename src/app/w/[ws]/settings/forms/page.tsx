import type { Metadata } from "next";
import Link from "next/link";
import { LEADS } from "@/lib/act/run";
import { FORM_KINDS, type FormField } from "@/lib/forms";
import { dateYear, plural } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Forms" };

export default async function FormsSettings({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, LEADS);
  const { supabase, ws, words } = ctx;
  const base = `/w/${ws.slug}`;
  const [{ data: templates }, { data: sent }] = await Promise.all([
    supabase.from("form_templates").select("id, name, kind, fields, needs_signature, auto_send, active, updated_at").eq("workspace_id", ws.id).order("active", { ascending: false }).order("name"),
    supabase.from("form_requests").select("template_id, status").eq("workspace_id", ws.id).not("template_id", "is", null),
  ]);
  const count = new Map<string, { out: number; signed: number }>();
  for (const r of sent ?? []) {
    const c = count.get(r.template_id!) ?? { out: 0, signed: 0 };
    c.out++;
    if (r.status === "completed") c.signed++;
    count.set(r.template_id!, c);
  }

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/settings`}>
            Settings
          </Link>
          <h1>Forms</h1>
          <p className="lede">
            Intake forms, consents, waivers and agreements that {words.people.toLowerCase()} fill out and sign on their phone. Each one is kept exactly as it was signed, with who signed it, when and from where.
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/settings/forms/new`}>
            New form
          </Link>
          <Link className="btn ghost" href={`${base}/forms`}>
            What&apos;s been sent
          </Link>
        </div>
      </div>

      <section className="section">
        {templates?.length ? (
          <div className="table-wrap">
            <table className="ledger middle">
              <thead>
                <tr>
                  <th>Form</th>
                  <th>Kind</th>
                  <th>Asks</th>
                  <th>Goes out</th>
                  <th className="num">Sent</th>
                  <th className="num">Signed</th>
                  <th>Changed</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((t) => {
                  const n = ((t.fields ?? []) as FormField[]).length;
                  const c = count.get(t.id);
                  return (
                    <tr key={t.id} className={t.active ? "" : "off"}>
                      <td>
                        <Link href={`${base}/settings/forms/${t.id}`}>{t.name}</Link>
                        {t.active ? null : <span className="tag off">Put away</span>}
                      </td>
                      <td>{FORM_KINDS[t.kind as keyof typeof FORM_KINDS] ?? t.kind}</td>
                      <td>
                        {n ? plural(n, "question") : "Terms only"}
                        {t.needs_signature ? ", signed" : ""}
                      </td>
                      <td>{t.auto_send ? "On its own, after a first booking" : "When someone sends it"}</td>
                      <td className="num">{c?.out ?? 0}</td>
                      <td className="num">{c?.signed ?? 0}</td>
                      <td>{dateYear(t.updated_at, ws.timezone)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="quiet">No forms yet. Make one, and send it from anyone&apos;s page.</p>
        )}
      </section>
    </>
  );
}
