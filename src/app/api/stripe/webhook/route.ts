import { supabasePublic } from "@/lib/supabase/public";

export const dynamic = "force-dynamic";

/**
 * Stripe tells StatXD a payment went through. The database checks Stripe's
 * signature itself before it posts anything, so nothing here can be faked
 * past it; this just hands the exact bytes over.
 */
export async function POST(req: Request) {
  const body = await req.text();
  const signature = req.headers.get("stripe-signature") ?? "";
  if (!signature) return new Response("No signature", { status: 400 });
  const { data, error } = await supabasePublic().rpc("stripe_event", { p_body: body, p_signature: signature });
  if (error) {
    const msg = error.message;
    // Nothing to retry for a session that isn't one of ours.
    if (/Not one of ours/.test(msg)) return new Response("Not ours", { status: 200 });
    return new Response(msg, { status: /set up/.test(msg) ? 503 : 400 });
  }
  return new Response(String(data ?? "ok"), { status: 200 });
}
