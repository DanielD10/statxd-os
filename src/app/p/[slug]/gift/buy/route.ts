import { siteUrl } from "@/lib/site";
import { stripe, stripeReady } from "@/lib/stripe";
import { supabasePublic } from "@/lib/supabase/public";

type Bought = { card: string; key: string; amount: number; workspace_id: string; business: string; demo: boolean; stripe_account: string | null };

/** The gift card form: the card is made, waiting; then Stripe takes the payment, or the demo pretends to. */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const site = siteUrl() || new URL(req.url).origin;
  const back = (e: string) => Response.redirect(new URL(`/p/${slug}/gift?e=${encodeURIComponent(e)}`, site), 303);
  const fd = await req.formData();
  const s = (k: string) => String(fd.get(k) ?? "").trim();
  const amount = s("amount") === "other" ? Number(s("other").replace(/[$,\s]/g, "")) : Number(s("amount"));
  if (!Number.isFinite(amount) || amount < 5 || amount > 2000) return back("Pick an amount from $5 to $2,000.");
  const db = supabasePublic();
  const { data, error } = await db.rpc("gift_card_buy", {
    p_slug: slug,
    p_data: {
      amount: String(Math.round(amount * 100) / 100),
      first_name: s("first_name"),
      last_name: s("last_name"),
      phone: s("phone"),
      email: s("email"),
      to_name: s("to_name"),
      message: s("message"),
      website: s("website"),
    },
  });
  if (error || !data) return back(error?.message ?? "That didn't go through. Please call us.");
  const g = data as unknown as Bought;
  const done = `${site}/p/${slug}/gift/done?c=${g.card}&k=${encodeURIComponent(g.key)}`;
  if (g.demo) {
    await db.rpc("gift_card_demo_pay", { p_card: g.card, p_key: g.key });
    return Response.redirect(done, 303);
  }
  if (!g.stripe_account || !stripeReady()) return back("Online payment isn't working right now. Please call us.");
  try {
    const session = await stripe<{ url: string }>(
      "checkout/sessions",
      {
        mode: "payment",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(Math.round(Number(g.amount) * 100)),
        "line_items[0][price_data][product_data][name]": `Gift card, ${g.business}`.slice(0, 120),
        success_url: done,
        cancel_url: `${site}/p/${slug}/gift?canceled=1`,
        "metadata[workspace_id]": g.workspace_id,
        "metadata[gift_card]": g.card,
        "metadata[key]": g.key,
        "payment_intent_data[description]": `Gift card, ${g.business}`.slice(0, 120),
      },
      { account: g.stripe_account, idempotencyKey: `gift-${g.card}` },
    );
    return Response.redirect(session.url, 303);
  } catch {
    return back("The card payment couldn't start. Please try again, or call us.");
  }
}
