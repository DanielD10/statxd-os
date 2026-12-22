import { portalSession } from "@/lib/portal";
import { supabasePublic } from "@/lib/supabase/public";

/** A photo the business shared from the customer's job, behind the same gate as their page. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string; photo: string }> }) {
  const { token, photo } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(photo)) return new Response("Not found", { status: 404 });
  const thumb = new URL(req.url).searchParams.get("size") === "thumb";
  const { data } = await supabasePublic().rpc("portal_photo", { p_token: token, p_session: (await portalSession(token)) as string, p_photo: photo, p_thumb: thumb });
  if (!data) return new Response("Not found", { status: 404 });
  const bytes = Buffer.from(data as string, "base64");
  return new Response(new Uint8Array(bytes), {
    headers: { "content-type": "image/jpeg", "content-length": String(bytes.length), "cache-control": "private, max-age=86400", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" },
  });
}
