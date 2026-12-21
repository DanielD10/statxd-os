import { aideReady, claude, type Turn } from "@/lib/aide/claude";
import { converse } from "@/lib/aide/converse";
import { aideSystem, aideTools } from "@/lib/aide/tools";
import { loadWorkspace } from "@/lib/workspace";

export const maxDuration = 60;

const say = (status: number, error: string) => Response.json({ error }, { status });

/** One message to AIDE: it looks things up as the person asking, answers, and lays out anything it would do. */
export async function POST(req: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, user } = ctx;
  if (!aideReady()) return say(503, "AIDE isn't switched on yet: add ANTHROPIC_API_KEY on the server.");
  if (ws.industry === "clinic" && ws.phi_enabled && process.env.AIDE_BAA !== "yes") return say(403, "With real patient records in, AIDE waits for a HIPAA agreement with the AI provider (set AIDE_BAA once it's signed).");
  const body = (await req.json().catch(() => ({}))) as { message?: string };
  const message = String(body.message ?? "").trim().slice(0, 4000);
  if (!message) return say(400, "Ask AIDE something.");
  if (!(await supabase.rpc("aide_take", { p_ws: ws.id, p_calls: 1 })).data) return say(429, "AIDE has hit today's limit for this business. It resets tomorrow.");

  const { data: past } = await supabase.from("aide_messages").select("role, body").eq("workspace_id", ws.id).eq("user_id", user.id).order("created_at", { ascending: false }).limit(16);
  await supabase.from("aide_messages").insert({ workspace_id: ws.id, user_id: user.id, role: "user", body: message });
  const history: Turn[] = [...(past ?? []).reverse().map((m) => ({ role: m.role as "user" | "assistant", content: m.body })), { role: "user", content: message }];
  // The model needs the conversation to start with the person, and to alternate.
  while (history.length && history[0].role !== "user") history.shift();
  const turns = history.filter((t, i) => i === 0 || t.role !== history[i - 1].role);

  try {
    const out = await converse(claude(), aideSystem(ctx), turns, aideTools(ctx));
    if (out.calls > 1) await supabase.rpc("aide_take", { p_ws: ws.id, p_calls: out.calls - 1 });
    const { data: saved } = await supabase
      .from("aide_messages")
      .insert({ workspace_id: ws.id, user_id: user.id, role: "assistant", body: out.text || (out.proposals.length ? "Here's what I'd do:" : "I don't have an answer for that."), actions: out.proposals as unknown as never })
      .select("id, body, actions, created_at")
      .single();
    return Response.json({ message: saved });
  } catch (e) {
    return say(502, e instanceof Error ? e.message : "AIDE couldn't answer just now.");
  }
}
