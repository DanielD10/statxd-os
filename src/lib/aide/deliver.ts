import "server-only";
import type { Workspace } from "@/lib/workspace";

export type Sent = { status: "sent" | "logged" | "failed"; note: string };

/**
 * Sends a message the business wrote, if a texting or email service is
 * connected; otherwise it's kept in the conversation and says so. Patients
 * are only messaged through services that sign a HIPAA agreement.
 */
export async function deliver(
  ws: Workspace,
  to: { phone: string | null; email: string | null },
  channel: "sms" | "email",
  body: string,
  signed: { texting: boolean; email: boolean },
  fetcher: typeof fetch = fetch,
): Promise<Sent> {
  if (ws.is_demo) return { status: "logged", note: "Saved. The demo doesn't send real texts or emails." };
  if (ws.industry === "clinic") {
    if (!ws.phi_enabled) return { status: "logged", note: "Saved. Patient messages go out once the practice switches on real patient data." };
    if (channel === "sms" && !signed.texting) return { status: "logged", note: "Saved. Patient texts go out once StatXD's texting agreement (BAA) is signed." };
    if (channel === "email") return { status: "logged", note: "Saved. Patient email goes out once a HIPAA email service (Paubox) is connected." };
  }
  try {
    return channel === "email" ? await sendEmail(ws.name, to.email, `A message from ${ws.name}`, body, fetcher) : await sendSms(to.phone, body, fetcher);
  } catch {
    return { status: "failed", note: "It couldn't be sent just now. It's saved here; try again in a minute." };
  }
}

/** A text through Twilio, if a number is connected. */
export async function sendSms(phone: string | null, body: string, fetcher: typeof fetch = fetch): Promise<Sent> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM;
  if (!sid || !token || !from) return { status: "logged", note: "Saved. Texting goes out once a phone number is connected." };
  if (!phone) return { status: "logged", note: "Saved. There's no phone number on their record." };
  const r = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: `+1${phone}`, From: from, Body: body }),
    signal: AbortSignal.timeout(15_000),
  });
  return r.ok ? { status: "sent", note: "Texted." } : { status: "failed", note: "The texting service turned it down. It's saved here; try again or call them." };
}

/** An email through Resend, if it's connected. */
export async function sendEmail(fromName: string, email: string | null, subject: string, body: string, fetcher: typeof fetch = fetch): Promise<Sent> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!key || !from) return { status: "logged", note: "Saved. Email goes out once an email service is connected." };
  if (!email) return { status: "logged", note: "Saved. There's no email address on their record." };
  const r = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: `${fromName} <${from}>`, to: [email], subject, text: body }),
    signal: AbortSignal.timeout(15_000),
  });
  return r.ok ? { status: "sent", note: "Emailed." } : { status: "failed", note: "The email service turned it down. It's saved here; try again or call them." };
}
