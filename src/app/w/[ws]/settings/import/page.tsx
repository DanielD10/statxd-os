import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/forms";
import { ImportWizard, type ImportChoice } from "@/components/import-wizard";
import { undoImport } from "@/lib/act/import";
import { LEADS } from "@/lib/act/run";
import { when } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Bring your data over" };

export default async function ImportPage({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, LEADS);
  const { supabase, ws, words } = ctx;
  const base = `/w/${ws.slug}`;

  const [{ count: team }, { data: batches }, { data: members }] = await Promise.all([
    supabase.from("staff").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("active", true).eq("bookable", true),
    supabase.from("import_batches").select("*").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(25),
    supabase.from("members").select("user_id, name").eq("workspace_id", ws.id),
  ]);
  const nameOf = new Map((members ?? []).map((m) => [m.user_id, m.name]));

  const job = words.job?.many.toLowerCase();
  const choices: ImportChoice[] = [
    { entity: "people", title: words.people, blurb: "Names, phones, emails, birthdays and addresses.", href: `${base}/people`, noun: words.people },
    ...(ws.industry === "restaurant"
      ? []
      : [{ entity: "balances" as const, title: "What people owe you", blurb: "Open balances, so collections start on day one.", href: `${base}/collections`, noun: "Balances" }]),
    ...(has(ws.industry, "schedule")
      ? [{ entity: "appointments" as const, title: "Bookings", blurb: `Upcoming ${job ?? "visits"} and past ones for history. Nobody gets texted.`, href: `${base}/schedule`, noun: "Bookings" }]
      : []),
    { entity: "items", title: words.stock, blurb: "Parts, supplies and products, with counts and reorder points.", href: `${base}/inventory`, noun: "Items" },
    { entity: "staff", title: ws.industry === "contractor" ? "Your crew" : "Your team", blurb: "Everyone who takes bookings or clocks in.", href: `${base}/team`, noun: "Team members" },
  ];
  const label = Object.fromEntries(choices.map((c) => [c.entity, c.title]));

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/settings`}>
            Settings
          </Link>
          <h1>Bring your data over</h1>
          <p className="lede">
            Move in from a spreadsheet or the system you&apos;re leaving. Nothing is saved until you check it, and every import can be undone.
          </p>
        </div>
      </div>

      <ImportWizard slug={ws.slug} tz={ws.timezone} choices={choices} hasTeam={(team ?? 0) > 0} />

      <section className="section">
        <div className="section-head">
          <h2>Past imports</h2>
        </div>
        {batches?.length ? (
          <div className="table-wrap">
            <table className="ledger middle">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What</th>
                  <th>File</th>
                  <th className="num">Brought in</th>
                  <th className="num">Left as they were</th>
                  <th>By</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td>{when(b.created_at, ws.timezone)}</td>
                    <td>
                      {label[b.entity] ?? b.entity}
                      {b.source ? <span className="quiet"> from {b.source}</span> : null}
                    </td>
                    <td className="import-sample">{b.file_name || <span className="quiet">No name</span>}</td>
                    <td className="num">{b.imported.toLocaleString()}</td>
                    <td className="num">{b.skipped.toLocaleString()}</td>
                    <td>{(b.created_by && nameOf.get(b.created_by)) || <span className="quiet">Someone</span>}</td>
                    <td className="num">
                      {b.status === "undone" ? (
                        <span className="tag off">Undone</span>
                      ) : b.imported ? (
                        <ActionButton
                          className="btn ghost small"
                          action={undoImport.bind(null, ws.slug, b.id)}
                          confirm="Undo this import? Everything it brought in is removed, except anything that's been used since."
                          busy="Undoing"
                        >
                          Undo
                        </ActionButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">Nothing brought in yet.</p>
        )}
      </section>
    </>
  );
}
