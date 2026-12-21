import { createHmac, timingSafeEqual } from "node:crypto";
import { sendSoon } from "@/lib/outbox";
import { supabasePublic } from "@/lib/supabase/public";

/**
 * Texts coming in from the business's Twilio number. Twilio signs every
 * request with the account's auth token; anything unsigned is turned away
 * before the database sees it. The workspace's own key (in the URL Twilio
 * was given) decides where the text is filed.
 */
export async function POST(req: Request) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return new Response("Texting isn't connected", { status: 503 });
  const url = new URL(req.url);
  const form = await req.formData();
  const params = [...form.entries()].map(([k, v]) => [k, String(v)] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // Twilio signs the full URL it called (as configured) plus every posted field, in order.
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  const signed = `${site ? `${site}${url.pathname}${url.search}` : req.url}${params.map(([k, v]) => k + v).join("")}`;
  const expect = createHmac("sha1", token).update(signed).digest();
  const given = Buffer.from(req.headers.get("x-twilio-signature") ?? "", "base64");
  if (given.length !== expect.length || !timingSafeEqual(given, expect)) return new Response("Bad signature", { status: 403 });

  const { error } = await supabasePublic().rpc("inbound_message", {
    p_slug: url.searchParams.get("ws") ?? "",
    p_key: url.searchParams.get("key") ?? "",
    p_channel: "sms",
    p_from: String(form.get("From") ?? ""),
    p_body: String(form.get("Body") ?? ""),
  });
  if (error) return new Response("Not filed", { status: 403 });
  // A reply like C or R lines up an answer; send it now.
  sendSoon();
  // An empty reply: a person (or AIDE, with them) answers from the inbox.
  return new Response("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>", { headers: { "content-type": "text/xml" } });
}
