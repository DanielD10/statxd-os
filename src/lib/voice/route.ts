import "server-only";
import { supabasePublic } from "@/lib/supabase/public";
import { twilioForm, twilioSigned } from "@/lib/twilio";
import { voiceDb } from "@/lib/voice/backend";

/** Every call webhook starts the same way: Twilio's signature checked, then the business's key. */
export async function voiceRequest(req: Request) {
  const url = new URL(req.url);
  const { form, params } = await twilioForm(req);
  if (!twilioSigned(req, url, params)) return { bad: new Response("Bad signature", { status: 403 }) } as const;
  const slug = url.searchParams.get("ws") ?? "";
  const key = url.searchParams.get("key") ?? "";
  const call = url.searchParams.get("call") ?? "";
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? url.origin).replace(/\/$/, "");
  const here = (path: string, extra: Record<string, string> = {}) => {
    const u = new URL(`${site}${path}`);
    u.searchParams.set("ws", slug);
    u.searchParams.set("key", key);
    for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
    return u.toString();
  };
  return { form, slug, key, call, db: voiceDb(supabasePublic(), slug, key), here } as const;
}
