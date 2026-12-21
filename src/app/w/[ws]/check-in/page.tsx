import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { checkIn, dropIn } from "@/lib/act/wellness";
import { ActionButton, AutoRefresh } from "@/components/forms";
import { dayBounds, fullName, phone, plural, shortDate, time } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Check-in" };

export default async function CheckIn({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ q?: string }> }) {
  const { ws: slug } = await params;
  const { q = "" } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (ws.industry !== "wellness") redirect(base);
  const { start, end } = dayBounds(today, ws.timezone);

  const term = q.trim().replace(/[%,()*"\\]/g, " ").replace(/\s+/g, " ").trim();
  let found: { id: string; first_name: string; last_name: string; phone: string | null }[] = [];
  if (term) {
    const d = term.replace(/\D/g, "");
    const [first, ...rest] = term.split(" ");
    const parts = [`first_name.ilike.%${term}%`, `last_name.ilike.%${term}%`];
    if (rest.length) parts.push(`and(first_name.ilike.%${first}%,last_name.ilike.%${rest.join(" ")}%)`);
    if (d.length >= 3) parts.push(`phone.like.%${d}%`);
    const { data } = await supabase.from("contacts").select("id, first_name, last_name, phone").eq("workspace_id", ws.id).eq("archived", false).or(parts.join(",")).order("first_name").limit(12);
    found = data ?? [];
  }
  const ids = found.map((f) => f.id);
  const [{ data: memberships }, { data: door }] = await Promise.all([
    ids.length
      ? supabase.from("memberships").select("id, contact_id, status, renews_on, visits_left, plan:membership_plans(name)").in("contact_id", ids).eq("status", "active")
      : Promise.resolve({ data: [] as { id: string; contact_id: string; status: string; renews_on: string | null; visits_left: number | null; plan: { name: string } | null }[] }),
    supabase
      .from("check_ins")
      .select("id, at, contact:contacts(id, first_name, last_name), membership:memberships(plan:membership_plans(name))")
      .eq("workspace_id", ws.id)
      .gte("at", start.toISOString())
      .lt("at", end.toISOString())
      .order("at", { ascending: false })
      .limit(40),
  ]);

  return (
    <>
      <AutoRefresh seconds={30} />
      <div className="head">
        <div>
          <h1>Check-in</h1>
          <p className="lede">{plural(door?.length ?? 0, "check-in")} today. Type a name or the last four of a phone number.</p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <form className="inline" role="search" action={`${base}/check-in`} style={{ marginBottom: 18 }}>
            <label className="field" style={{ flex: "1 1 320px" }}>
              <span className="sr-only">Name or phone</span>
              <input name="q" type="search" defaultValue={q} placeholder="Maria, or 1141" autoFocus style={{ fontSize: 20, padding: "12px 14px" }} />
            </label>
            <button className="btn" style={{ padding: "13px 20px" }}>
              Find
            </button>
          </form>

          {term ? (
            <ul className="lines">
              {found.map((p) => {
                const m = (memberships ?? []).filter((x) => x.contact_id === p.id);
                const good = m.find((x) => (!x.renews_on || x.renews_on >= today) && (x.visits_left == null || x.visits_left > 0));
                const lapsed = m.find((x) => x.renews_on && x.renews_on < today);
                return (
                  <li key={p.id} style={{ alignItems: "center" }}>
                    <span>
                      <Link href={`${base}/people/${p.id}`} style={{ fontSize: 17, fontWeight: 600 }}>
                        {fullName(p)}
                      </Link>
                      <span className="sub">
                        {phone(p.phone)}
                        {good ? `. ${good.plan?.name}${good.visits_left != null ? `, ${good.visits_left} visits left` : good.renews_on ? `, through ${shortDate(good.renews_on)}` : ""}` : ""}
                        {!good && lapsed ? `. ${lapsed.plan?.name} lapsed ${shortDate(lapsed.renews_on)}` : ""}
                        {!m.length ? ". No membership" : ""}
                      </span>
                    </span>
                    <span className="end row-actions">
                      {good ? (
                        <ActionButton action={checkIn.bind(null, slug, p.id)} className="btn" busy="Checking in…">
                          Check in
                        </ActionButton>
                      ) : (
                        <>
                          <ActionButton action={dropIn.bind(null, slug, p.id)} className="btn ghost" busy="Selling…">
                            Sell a drop-in
                          </ActionButton>
                          <Link className="btn ghost" href={`${base}/people/${p.id}`}>
                            {lapsed ? "Renew" : "Sell a plan"}
                          </Link>
                        </>
                      )}
                    </span>
                  </li>
                );
              })}
              {!found.length ? (
                <li className="quiet">
                  Nobody by that name or number. <Link href={`${base}/people`}>Add them as a member</Link>.
                </li>
              ) : null}
            </ul>
          ) : (
            <p className="empty">Search for someone to check them in.</p>
          )}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>In today</h2>
            </div>
            <ul className="lines">
              {(door ?? []).map((c) => (
                <li key={c.id}>
                  <span>
                    {fullName(c.contact)}
                    <span className="sub">{c.membership?.plan?.name ?? "Drop-in"}</span>
                  </span>
                  <span className="end small">{time(c.at, ws.timezone)}</span>
                </li>
              ))}
              {!door?.length ? <li className="quiet">Nobody yet.</li> : null}
            </ul>
          </section>
        </aside>
      </div>
    </>
  );
}
