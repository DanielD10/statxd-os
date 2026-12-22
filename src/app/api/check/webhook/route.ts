import { supabasePublic } from "@/lib/supabase/public";

export const dynamic = "force-dynamic";

/**
 * Check tells StatXD a payroll, a business's setup or a person's setup
 * changed. The database checks Check's signature before anything changes;
 * this just hands the exact bytes over.
 */
export async function POST(req: Request) {
  const body = await req.text();
  const signature = req.headers.get("check-signature") ?? "";
  if (!signature) return new Response("No signature", { status: 400 });
  const { data, error } = await supabasePublic().rpc("check_event", { p_body: body, p_signature: signature, p_event_id: req.headers.get("check-webhookevent-id") ?? "" });
  if (error) return new Response(error.message, { status: /set up/.test(error.message) ? 503 : 400 });
  return new Response(String(data ?? "ok"), { status: 200 });
}
