import { after } from "next/server";
import { aideReady, claude } from "@/lib/aide/claude";
import { summarize } from "@/lib/voice/agent";
import { voiceRequest } from "@/lib/voice/route";

/** Twilio says the call ended: log how long it ran and write a few lines on it for the team. */
export async function POST(req: Request) {
  const r = await voiceRequest(req);
  if ("bad" in r) return r.bad;
  const { form, db } = r;
  if (form.CallStatus !== "completed" && form.CallStatus !== "no-answer" && form.CallStatus !== "busy" && form.CallStatus !== "failed" && form.CallStatus !== "canceled") {
    return new Response(null, { status: 204 });
  }
  const sid = form.CallSid ?? "";
  const id = await db.end(sid, form.CallDuration ? Number(form.CallDuration) : null).catch(() => null);
  if (id && aideReady()) {
    after(async () => {
      try {
        const c = await db.context(id);
        if (!c.ai_ok || !c.transcript.length) return;
        const summary = await summarize(c, claude(), process.env.VOICE_MODEL || "claude-haiku-5-5");
        if (summary) await db.end(sid, null, summary);
      } catch {
        // A call without a summary still has its transcript.
      }
    });
  }
  return new Response(null, { status: 204 });
}
