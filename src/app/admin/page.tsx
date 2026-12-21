import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { newWorkspace } from "@/app/actions/auth";
import { ActionForm, Submit } from "@/components/forms";
import { dateYear } from "@/lib/format";
import { INDUSTRY, ROLE_LABEL, type Industry } from "@/lib/industry";
import { supabaseServer } from "@/lib/supabase/server";
import { currentUser } from "@/lib/workspace";

export const metadata: Metadata = { title: "Admin" };

export default async function Admin() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/admin");
  const supabase = await supabaseServer();
  const { data: pa } = await supabase.from("platform_admins").select("user_id").maybeSingle();
  if (!pa) notFound();

  const [{ data: workspaces }, { data: invites }] = await Promise.all([
    supabase.from("workspaces").select("id, name, slug, industry, is_demo, phi_enabled, created_at").order("is_demo").order("created_at", { ascending: false }),
    supabase.from("invitations").select("id, email, role, expires_at, accepted_at, workspace_id, created_at").order("created_at", { ascending: false }).limit(40),
  ]);
  const nameOf = new Map((workspaces ?? []).map((w) => [w.id, w.name]));
  const now = new Date().toISOString();

  return (
    <div className="door-page">
      <header className="door-top">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <form action="/auth/signout" method="post">
          <button className="linkish">Sign out</button>
        </form>
      </header>
      <main style={{ paddingTop: 36 }}>
        <div className="head">
          <div>
            <h1>Admin</h1>
            <p className="lede">Set up a business, then send its owner the link. They choose their own password; nobody else ever sees it.</p>
          </div>
        </div>

        <div className="cols">
          <div>
            <section className="section">
              <div className="section-head">
                <h2>Businesses</h2>
                <span className="aside">{workspaces?.length ?? 0}</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Kind</th>
                      <th>Address</th>
                      <th>Since</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(workspaces ?? []).map((w) => (
                      <tr key={w.id}>
                        <td>
                          {w.name} {w.is_demo ? <span className="tag off">demo</span> : null}
                          {w.industry === "clinic" && !w.is_demo ? (
                            <span className={`tag ${w.phi_enabled ? "ok" : "wait"}`} style={{ marginLeft: 6 }}>
                              {w.phi_enabled ? "patient data on" : "checklist open"}
                            </span>
                          ) : null}
                        </td>
                        <td>{INDUSTRY[w.industry as Industry].label}</td>
                        <td className="quiet">/w/{w.slug}</td>
                        <td className="num">{dateYear(w.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="section">
              <div className="section-head">
                <h2>Invites</h2>
                <span className="aside">Links aren&apos;t stored, so a lost one means a new invite.</span>
              </div>
              <ul className="lines">
                {(invites ?? []).map((i) => (
                  <li key={i.id}>
                    <span>
                      {i.email}
                      <span className="sub">
                        {ROLE_LABEL[i.role]} at {nameOf.get(i.workspace_id) ?? "a business"}
                      </span>
                    </span>
                    <span className="end">
                      {i.accepted_at ? <span className="tag ok">joined</span> : i.expires_at < now ? <span className="tag off">expired</span> : <span className="tag wait">waiting</span>}
                    </span>
                  </li>
                ))}
                {!invites?.length ? <li className="quiet">No invites yet.</li> : null}
              </ul>
            </section>
          </div>

          <aside>
            <section className="section">
              <div className="section-head">
                <h2>New business</h2>
              </div>
              <ActionForm action={newWorkspace}>
                <label className="field">
                  Business name
                  <input name="name" required minLength={2} maxLength={80} />
                </label>
                <label className="field">
                  Kind of business
                  <select name="industry" required defaultValue="clinic">
                    {(Object.keys(INDUSTRY) as Industry[]).map((k) => (
                      <option key={k} value={k}>
                        {INDUSTRY[k].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Web address
                  <input name="slug" required pattern="[a-z0-9-]{3,40}" placeholder="fellows-massage" />
                  <span className="hint">Lowercase letters, numbers and dashes. It becomes /w/your-address.</span>
                </label>
                <label className="field">
                  Owner&apos;s email
                  <input name="email" type="email" required />
                </label>
                <div className="form-foot">
                  <Submit busy="Making it…">Make business and invite link</Submit>
                </div>
              </ActionForm>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
