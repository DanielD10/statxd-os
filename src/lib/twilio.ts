import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Twilio signs every webhook with the account's auth token: the full URL it
 * was given plus each posted field, sorted. Anything unsigned is turned away
 * before the database sees it.
 */
export function twilioSigned(req: Request, url: URL, params: [string, string][]): boolean {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return false;
  const sorted = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  const signed = `${site ? `${site.replace(/\/$/, "")}${url.pathname}${url.search}` : req.url}${sorted.map(([k, v]) => k + v).join("")}`;
  const expect = createHmac("sha1", token).update(signed).digest();
  const given = Buffer.from(req.headers.get("x-twilio-signature") ?? "", "base64");
  return given.length === expect.length && timingSafeEqual(given, expect);
}

export async function twilioForm(req: Request): Promise<{ form: Record<string, string>; params: [string, string][] }> {
  const fd = await req.formData();
  const params = [...fd.entries()].map(([k, v]) => [k, String(v)] as [string, string]);
  return { form: Object.fromEntries(params), params };
}
