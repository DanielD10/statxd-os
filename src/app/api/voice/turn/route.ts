import { after } from "next/server";
import { claude } from "@/lib/aide/claude";
import { respond, wantsSpanish } from "@/lib/voice/agent";
import { voiceRequest } from "@/lib/voice/route";
import { goodbye, listen, transfer, twiml } from "@/lib/voice/twiml";

export const maxDuration = 30;

/** The caller said something (or nothing): AIDE answers and listens again, hands off, or says goodbye. */
export async function POST(req: Request) {
  const r = await voiceRequest(req);
  if ("bad" in r) return r.bad;
  const { form, db, here, call } = r;
  const said = (form.SpeechResult ?? "").trim();
  let c;
  try {
    c = await db.context(call);
  } catch {
    return twiml(goodbye("Sorry, something went wrong on our end. Please call back.", "en"));
  }
  const again = here("/api/voice/turn", { call });
  const hints = [...c.business.services.map((s) => s.name), ...c.business.staff];

  if (!said) {
    await db.note(call, "silence");
    if (c.silences >= 1) {
      return c.transfer_to
        ? twiml(transfer(c.lang === "es" ? "Le comunico con alguien del equipo." : "Let me connect you with someone on the team.", c.lang, c.transfer_to, ""))
        : twiml(goodbye(c.lang === "es" ? "No le escucho. Llámenos de nuevo cuando guste. Adiós." : "I can't hear you, so I'll let you go. Please call back anytime. Goodbye.", c.lang));
    }
    return twiml(listen(c.lang === "es" ? "¿Sigue ahí?" : "Are you still there?", c.lang, again, hints));
  }

  const spanish = c.lang === "en" && wantsSpanish(said) && said.split(/\s+/).length <= 4;
  await db.note(call, "caller", said, spanish ? "es" : undefined);
  if (spanish) return twiml(listen("Claro. ¿En qué le puedo ayudar?", "es", again, hints));

  const fresh = await db.context(call);
  let reply;
  try {
    reply = await respond(fresh, claude(), db.backend(call), { model: process.env.VOICE_MODEL || "claude-haiku-5-5" });
  } catch {
    reply = { say: c.lang === "es" ? "Perdón, no le entendí bien. ¿Me lo repite?" : "Sorry, I didn't catch that. Could you say it again?", next: "listen" as const, lang: c.lang, tools: [] };
  }
  after(() => db.note(call, "aide", reply.say, reply.lang !== c.lang ? reply.lang : undefined).catch(() => undefined));
  if (reply.next === "transfer" && c.transfer_to) {
    return twiml(transfer(reply.say, reply.lang, c.transfer_to, reply.lang === "es" ? "Nadie pudo contestar. Le pasamos su mensaje al equipo." : "No one could pick up. The team will call you back."));
  }
  if (reply.next === "end") return twiml(goodbye(reply.say, reply.lang));
  return twiml(listen(reply.say, reply.lang, again, hints));
}
