import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import type { Row } from "@/lib/database.types";
import { todayIn } from "@/lib/format";
import { INDUSTRY, type Role } from "@/lib/industry";
import { supabaseServer } from "@/lib/supabase/server";

export type Workspace = Row<"workspaces">;

/** Who's signed in, or null. Verified against the project's signing keys. */
export const currentUser = cache(async () => {
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return { id: claims.sub, email: (claims.email as string | undefined) ?? "" };
});

/**
 * The workspace a page belongs to, with the signed-in person's role in it.
 * Not a member: the page doesn't exist for them. Cached per request, so the
 * layout and the page share one lookup.
 */
export const loadWorkspace = cache(async (slug: string) => {
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/w/${slug}`)}`);
  const supabase = await supabaseServer();
  const { data: ws } = await supabase.from("workspaces").select("*").eq("slug", slug).maybeSingle();
  if (!ws) {
    // A member of a business that requires two-step sign-in, signed in with a password only.
    const { data: gate } = await supabase.rpc("mfa_gate", { p_slug: slug });
    const g = gate as { member: boolean; required: boolean; aal2: boolean } | null;
    if (g?.member && g.required && !g.aal2) redirect(`/verify?next=${encodeURIComponent(`/w/${slug}`)}`);
    notFound();
  }
  const { data: me } = await supabase.from("members").select("role, name").eq("workspace_id", ws.id).eq("user_id", user.id).maybeSingle();
  if (!me) notFound();
  return {
    supabase,
    ws,
    user,
    role: me.role as Role,
    myName: me.name,
    words: INDUSTRY[ws.industry],
    today: todayIn(ws.timezone),
    base: `/w/${ws.slug}`,
  };
});

export type Ctx = Awaited<ReturnType<typeof loadWorkspace>>;

/** For pages a role shouldn't open: send them to Today instead of an error. */
export function requireRole(ctx: Ctx, roles: Role[]) {
  if (!roles.includes(ctx.role)) redirect(ctx.base);
}
