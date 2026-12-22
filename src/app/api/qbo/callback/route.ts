import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { exchangeCode, qboClient, qboEnv, sealTokens } from "@/lib/qbo";
import { siteUrl } from "@/lib/site";
import { loadWorkspace } from "@/lib/workspace";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Intuit sends the owner back here with a code: trade it for tokens, seal them, and remember the company. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const saved = jar.get("qbo_state")?.value ?? "";
  jar.delete({ name: "qbo_state", path: "/api/qbo" });
  const [state, slug] = [saved.slice(0, saved.indexOf(".")), saved.slice(saved.indexOf(".") + 1)];
  if (!saved || !slug) return NextResponse.redirect(new URL("/", req.url));
  const back = (q: string) => NextResponse.redirect(new URL(`/w/${slug}/books/quickbooks?qbo=${q}`, req.url));
  if (!same(state, url.searchParams.get("state") ?? "")) return back("state");
  if (url.searchParams.get("error")) return back("declined");
  const code = url.searchParams.get("code");
  const realm = url.searchParams.get("realmId") ?? "";
  const env = qboEnv();
  if (!code || !/^\d{1,30}$/.test(realm) || !env) return back("error");
  try {
    const { supabase, ws, role } = await loadWorkspace(slug);
    if (role !== "owner" && role !== "manager") return back("role");
    const tokens = await exchangeCode(env, code, `${siteUrl()}/api/qbo/callback`);
    const info = await qboClient(realm, tokens.access, env.sandbox).company();
    // A different company than before: what was matched and sent belongs to the old one.
    const { data: had } = await supabase.from("qbo_connections").select("realm_id").eq("workspace_id", ws.id).maybeSingle();
    if (had && had.realm_id !== realm) {
      await supabase.from("qbo_accounts").delete().eq("workspace_id", ws.id);
      await supabase.from("qbo_days").delete().eq("workspace_id", ws.id);
    }
    const { error } = await supabase.from("qbo_connections").upsert({
      workspace_id: ws.id,
      realm_id: realm,
      company_name: info.CompanyInfo.CompanyName.slice(0, 200),
      sandbox: env.sandbox,
      tokens: sealTokens(env, tokens),
      last_error: "",
    });
    if (error) return back("error");
    return back("connected");
  } catch {
    return back("error");
  }
}
