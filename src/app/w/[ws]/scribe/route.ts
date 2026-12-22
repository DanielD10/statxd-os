import { agreements, phiAllowed } from "@/lib/baa";
import { speechReady, transcribe } from "@/lib/deepgram";
import { supabaseServer } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const no = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/**
 * One part of a visit recording, from the chart's recorder. It's turned into text here and only the
 * text is kept; the audio is dropped as soon as Deepgram has heard it.
 */
export async function POST(req: Request, { params }: { params: Promise<{ ws: string }> }) {
  // Only this site's own pages send here.
  const origin = req.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(req.url).host) return no(403, "Not allowed");
  const { ws: slug } = await params;
  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return no(400, "Send the recording as a form");
  }
  const audio = fd.get("audio");
  const session = String(fd.get("session") ?? "");
  const seq = Number(fd.get("seq"));
  if (!(audio instanceof Blob) || !audio.size) return no(400, "That part of the recording was empty");
  if (audio.size > 4_000_000) return no(413, "That part of the recording is too big");
  if (!/^[0-9a-f-]{36}$/i.test(session) || !Number.isInteger(seq) || seq < 0 || seq > 99) return no(400, "That isn't a recording this page started");

  const supabase = await supabaseServer();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims?.sub;
  if (!uid) return no(401, "Sign in again to keep recording");
  const { data: ws } = await supabase.from("workspaces").select("id, industry, phi_enabled, is_demo").eq("slug", slug).maybeSingle();
  if (!ws) return no(403, "Not allowed");
  const { data: me } = await supabase.from("members").select("role").eq("workspace_id", ws.id).eq("user_id", uid).maybeSingle();
  if (!me || !["owner", "provider"].includes(me.role)) return no(403, "Only providers record visits");
  if (!speechReady()) return no(503, "Recording isn't switched on yet: add DEEPGRAM_API_KEY on the server.");
  if (!phiAllowed(ws, (await agreements(supabase)).speech)) return no(403, "Recording waits for StatXD's speech-to-text agreement (BAA) with Deepgram.");
  // The demo is for trying it, not for whole clinic days.
  if (ws.is_demo && seq >= 5) return no(400, "The demo records up to ten minutes. Stop and draft the note.");

  let heard: { text: string; seconds: number };
  try {
    heard = await transcribe(audio);
  } catch (e) {
    return no(502, e instanceof Error ? e.message : "Speech-to-text didn't answer");
  }
  const { error } = await supabase.rpc("scribe_part", { p_session: session, p_seq: seq, p_body: heard.text, p_seconds: heard.seconds });
  if (error) return no(400, error.message);
  return Response.json({ ok: true, seconds: heard.seconds, words: heard.text.split(/\s+/).filter(Boolean).length }, { headers: { "cache-control": "no-store" } });
}
