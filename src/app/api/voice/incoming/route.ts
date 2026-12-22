import { greeting } from "@/lib/voice/agent";
import { voiceRequest } from "@/lib/voice/route";
import { goodbye, listen, transfer, twiml } from "@/lib/voice/twiml";
import { aideReady } from "@/lib/aide/claude";

/**
 * A call to the business's number. AIDE answers if the business turned it on
 * (and, for a clinic with real patient data, the agreements are signed);
 * otherwise the call goes straight to the front desk, or a message is taken.
 */
export async function POST(req: Request) {
  const r = await voiceRequest(req);
  if ("bad" in r) return r.bad;
  const { form, db, here } = r;
  let c;
  try {
    c = await db.start(form.CallSid ?? "", form.From ?? "");
  } catch {
    return twiml(goodbye("Sorry, this number isn't set up to take calls yet. Please try again later.", "en"));
  }
  const deskOnly = !c.answering || !aideReady();
  if (deskOnly) {
    return c.transfer_to
      ? twiml(transfer("", "en", c.transfer_to, "Sorry, no one could take your call. Please try again later."))
      : twiml(goodbye(`Thanks for calling ${c.business.name}. Please call back during business hours.`, "en"));
  }
  if (!c.ai_ok || (!c.open_now && c.after_hours === "message")) {
    const text =
      c.lang === "es"
        ? `Gracias por llamar a ${c.business.name}. Después del tono, diga su nombre y un mensaje corto, y le devolvemos la llamada.`
        : `Thanks for calling ${c.business.name}. Please say your name and a short message, and someone will call you back.`;
    return twiml(listen(text, c.lang, here("/api/voice/message", { call: c.call })));
  }
  const hello = greeting(c);
  await db.note(c.call, "aide", hello).catch(() => undefined);
  return twiml(listen(hello, c.lang, here("/api/voice/turn", { call: c.call }), [...c.business.services.map((s) => s.name), ...c.business.staff, "español"]));
}
