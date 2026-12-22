import { voiceRequest } from "@/lib/voice/route";
import { goodbye, listen, twiml } from "@/lib/voice/twiml";

/** Messages only: what the caller says goes to the inbox, word for word. */
export async function POST(req: Request) {
  const r = await voiceRequest(req);
  if ("bad" in r) return r.bad;
  const { form, db, here, call } = r;
  const said = (form.SpeechResult ?? "").trim();
  const c = await db.context(call).catch(() => null);
  const es = c?.lang === "es";
  if (!said) {
    if ((c?.silences ?? 1) >= 1) return twiml(goodbye(es ? "No escuché un mensaje. Adiós." : "I didn't hear a message. Goodbye.", es ? "es" : "en"));
    await db.note(call, "silence");
    return twiml(listen(es ? "Diga su nombre y su mensaje, por favor." : "Please say your name and your message.", es ? "es" : "en", here("/api/voice/message", { call })));
  }
  await db.note(call, "caller", said);
  await db.message(call, said);
  return twiml(goodbye(es ? "Gracias. Su mensaje está con el equipo. Adiós." : "Thank you. Your message is with the team. Goodbye.", es ? "es" : "en"));
}
