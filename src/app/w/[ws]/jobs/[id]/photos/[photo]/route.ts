import { supabaseServer } from "@/lib/supabase/server";

/** A job photo, for someone signed in to the business: ?size=thumb for the small copy. */
export async function GET(req: Request, { params }: { params: Promise<{ photo: string }> }) {
  const { photo } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(photo)) return new Response("Not found", { status: 404 });
  const thumb = new URL(req.url).searchParams.get("size") === "thumb";
  const supabase = await supabaseServer();
  const { data } = await supabase.rpc("photo_get", { p_photo: photo, p_thumb: thumb });
  if (!data) return new Response("Not found", { status: 404 });
  const bytes = Buffer.from(data as string, "base64");
  // A photo never changes once it's taken; only its caption does.
  return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg", "content-length": String(bytes.length), "cache-control": "private, max-age=604800, immutable" } });
}
