import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { authorizeUrl, qboEnv } from "@/lib/qbo";
import { siteUrl } from "@/lib/site";
import { loadWorkspace } from "@/lib/workspace";

/** Off to Intuit to approve the connection; the state cookie proves the answer comes back to the same person. */
export async function GET(req: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const { ws, role } = await loadWorkspace(slug);
  const back = new URL(`/w/${ws.slug}/books/quickbooks`, req.url);
  if (role !== "owner" && role !== "manager") return NextResponse.redirect(new URL("?qbo=role", back));
  if (ws.is_demo) return NextResponse.redirect(new URL("?qbo=demo", back));
  const env = qboEnv();
  const site = siteUrl();
  if (!env || !site) return NextResponse.redirect(new URL("?qbo=off", back));
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set("qbo_state", `${state}.${ws.slug}`, { httpOnly: true, secure: site.startsWith("https"), sameSite: "lax", path: "/api/qbo", maxAge: 600 });
  return NextResponse.redirect(authorizeUrl(env, `${site}/api/qbo/callback`, state));
}
