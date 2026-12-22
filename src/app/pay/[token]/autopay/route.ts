import { headers } from "next/headers";
import { loadPay } from "@/lib/pay";
import { siteUrl } from "@/lib/site";
import { stripe, stripeReady } from "@/lib/stripe";
import { supabasePublic } from "@/lib/supabase/public";

/**
 * Autopay from a pay link: the person agrees to the terms here, then saves a
 * card on Stripe's own page (StatXD never sees the number). Stripe's signed
 * event is what puts the card on file. Or: the person turns autopay off.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const back = (q: string) => Response.redirect(new URL(`/pay/${token}?${q}#autopay`, req.url), 303);
  const v = await loadPay(token);
  if (!v) return new Response("Not found", { status: 404 });
  const form = await req.formData();
  const db = supabasePublic();
  if (form.get("do") === "stop") {
    const { error } = await db.rpc("autopay_stop", { p_token: token });
    return back(error ? "error=1" : "stopped=1");
  }
  if (form.get("agree") !== "yes") return back("agree=1");
  if (v.business.demo) return back("demo_card=1");
  if (!v.stripe_account || !stripeReady()) return back("offline=1");
  const h = await headers();
  const { data: consent, error } = await db.rpc("autopay_consent", {
    p_token: token,
    p_ip: ((h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "").slice(0, 80),
    p_agent: (h.get("user-agent") ?? "").slice(0, 400),
  });
  if (error || !consent) return back("error=1");
  const site = siteUrl() || new URL(req.url).origin;
  try {
    const customer = await stripe<{ id: string }>(
      "customers",
      { name: v.first_name.slice(0, 100), "metadata[workspace_id]": v.workspace_id, "metadata[contact_id]": v.contact_id },
      { account: v.stripe_account },
    );
    const session = await stripe<{ url: string }>(
      "checkout/sessions",
      {
        mode: "setup",
        currency: "usd",
        customer: customer.id,
        "payment_method_types[0]": "card",
        "setup_intent_data[description]": `Autopay for ${v.business.name}`.slice(0, 120),
        "setup_intent_data[metadata][purpose]": "autopay",
        "setup_intent_data[metadata][workspace_id]": v.workspace_id,
        "setup_intent_data[metadata][contact_id]": v.contact_id,
        "setup_intent_data[metadata][token]": token,
        "setup_intent_data[metadata][consent]": String(consent),
        success_url: `${site}/pay/${token}?saved=1#autopay`,
        cancel_url: `${site}/pay/${token}#autopay`,
      },
      { account: v.stripe_account },
    );
    return Response.redirect(session.url, 303);
  } catch {
    return back("error=1");
  }
}
