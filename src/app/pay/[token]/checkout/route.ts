import { siteUrl } from "@/lib/site";
import { checkoutParams, stripe, stripeReady } from "@/lib/stripe";
import { loadPay } from "@/lib/pay";

/** "Pay": opens Stripe's checkout for the amount chosen, on the business's own Stripe account. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const back = (q: string) => Response.redirect(new URL(`/pay/${token}?${q}`, req.url), 303);
  const v = await loadPay(token);
  if (!v) return new Response("Not found", { status: 404 });
  const balance = Number(v.balance);
  const form = await req.formData();
  const asked = String(form.get("amount") ?? "").trim();
  const amount = asked ? Math.round(Number(asked) * 100) / 100 : balance;
  if (!Number.isFinite(amount) || amount < 0.5 || amount > balance + 0.001) return back("amount=1");
  if (v.business.demo) return back("demo=1");
  if (!v.stripe_account || !stripeReady()) return back("offline=1");
  try {
    const session = await stripe<{ url: string }>(
      "checkout/sessions",
      checkoutParams({ business: v.business.name, cents: Math.round(amount * 100), site: siteUrl() || new URL(req.url).origin, token, workspaceId: v.workspace_id, contactId: v.contact_id }),
      { account: v.stripe_account },
    );
    return Response.redirect(session.url, 303);
  } catch {
    return back("error=1");
  }
}
