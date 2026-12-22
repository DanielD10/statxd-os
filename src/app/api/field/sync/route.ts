import { supabaseServer } from "@/lib/supabase/server";

/**
 * Readings sent from the field app's queue, from the page or its service worker. Each reading carries
 * its own id, so a batch sent twice is saved once.
 */
export async function POST(req: Request) {
  // Only this site's own pages send here.
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) return Response.json({ error: "Not allowed" }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return Response.json({ error: "Send JSON" }, { status: 415 });
  let body: { slug?: unknown; rows?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Send JSON" }, { status: 400 });
  }
  if (typeof body.slug !== "string" || !Array.isArray(body.rows) || body.rows.length > 200) return Response.json({ error: "Send a slug and at most 200 readings" }, { status: 400 });
  const supabase = await supabaseServer();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims) return Response.json({ error: "Sign in again to send readings" }, { status: 401 });
  const { data: ws } = await supabase.from("workspaces").select("id").eq("slug", body.slug).maybeSingle();
  if (!ws) return Response.json({ error: "Not allowed" }, { status: 403 });
  const rows = body.rows.map((r) => {
    const x = (r ?? {}) as Record<string, unknown>;
    const s = (k: string) => (x[k] == null ? "" : String(x[k]).slice(0, 300));
    return { client_id: s("client_id"), well_id: s("well_id"), day: s("day"), oil: s("oil"), gas: s("gas"), water: s("water"), tubing: s("tubing"), casing: s("casing"), hours: s("hours"), reason: s("reason"), note: s("note"), captured_at: s("captured_at") };
  });
  const { data, error } = await supabase.rpc("readings_sync", { p_ws: ws.id, p_rows: rows });
  if (error) return Response.json({ error: error.message }, { status: 400 });
  return Response.json({ results: data }, { headers: { "cache-control": "no-store" } });
}
