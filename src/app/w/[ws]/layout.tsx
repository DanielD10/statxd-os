import Link from "next/link";
import { IdleSignOut } from "@/components/idle-signout";
import { MobileMenu, Nav, type NavEntry } from "@/components/nav";
import { can, ROLE_LABEL, SETTINGS, SHARED, TOP } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";

export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { ws, role, words, base } = ctx;

  const counts = await attention(ctx);
  const [first, ...rest] = words.nav;
  const items: NavEntry[] = [first, ...TOP, ...rest, ...SHARED, SETTINGS].filter((n) => can(role, n.roles)).map((n) => ({ href: n.href, label: n.label, count: counts[n.href] }));

  const foot = (
    <div className="rail-foot">
      <div>
        <strong>{ctx.myName || ctx.user.email}</strong>
        {ROLE_LABEL[role]}
      </div>
      <div className="rail-links">
        <Link href="/">All workspaces</Link>
        <form action="/auth/signout" method="post">
          <button className="linkish">Sign out</button>
        </form>
      </div>
    </div>
  );

  return (
    <div className="app">
      {ws.idle_minutes && !ws.is_demo ? <IdleSignOut minutes={ws.idle_minutes} /> : null}
      <aside className="rail">
        <Link href={base} className="rail-brand">
          <b>{ws.name}</b>
          <span>{ws.is_demo ? `${words.label} demo` : words.label}</span>
        </Link>
        <Nav base={base} items={items} />
        {foot}
        <MobileMenu>
          <Nav base={base} items={items} />
          {foot}
        </MobileMenu>
      </aside>
      <main className="main">
        <div className="page">
          {ws.is_demo ? (
            <p className="notice">
              <strong>This is a demo.</strong> Everyone in it is made up, and it goes back to how it started every night. Change anything you like.{" "}
              <Link href="/">See the other demos</Link>
            </p>
          ) : ws.industry === "clinic" && !ws.phi_enabled ? (
            <p className="notice">
              <strong>Keep real patient information out for now.</strong> The privacy checklist in Settings has to be finished first.
            </p>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}

/** Small yellow counts on the rail: things waiting on someone. */
async function attention(ctx: Awaited<ReturnType<typeof loadWorkspace>>): Promise<Record<string, number>> {
  const { supabase, ws } = ctx;
  const out: Record<string, number> = {};
  const { data: waiting } = await supabase.rpc("inbox_waiting", { p_ws: ws.id });
  if (waiting) out.inbox = Number(waiting);
  if (ws.industry === "restaurant") {
    const { count } = await supabase.from("orders").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).in("status", ["new", "preparing"]);
    if (count) out.orders = count;
  }
  if (ws.industry === "clinic" && ["owner", "provider", "front_desk", "billing"].includes(ctx.role)) {
    const { data } = await supabase.rpc("clinic_counts", { p_ws: ws.id });
    const n = Number((data as { refills?: number } | null)?.refills ?? 0);
    if (n) out.refills = n;
  }
  if (ws.industry === "clinic" && ["owner", "provider"].includes(ctx.role)) {
    const { count } = await supabase.from("lab_orders").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("status", "resulted");
    if (count) out.labs = count;
  }
  if (ws.industry === "clinic" && ["owner", "manager", "billing"].includes(ctx.role)) {
    const { data } = await supabase.rpc("billing_counts", { p_ws: ws.id });
    const b = (data as { to_code?: number; attention?: number } | null) ?? {};
    const n = Number(b.to_code ?? 0) + Number(b.attention ?? 0);
    if (n) out.claims = n;
  }
  return out;
}
