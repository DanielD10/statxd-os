import { siteUrl } from "@/lib/site";
import { stripe, stripeReady } from "@/lib/stripe";
import { loadWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

/**
 * Card payments for one business: StatXD makes it a Stripe account of its
 * own (its money goes straight to it) and sends the owner to Stripe to
 * finish signing up. Stripe sends them back here.
 */
async function link(slug: string, account: string, base: string) {
  const l = await stripe<{ url: string }>("account_links", {
    account,
    refresh_url: `${base}/w/${slug}/settings/stripe`,
    return_url: `${base}/w/${slug}/settings/stripe?back=1`,
    type: "account_onboarding",
  });
  return l.url;
}

async function handle(req: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, role } = ctx;
  const base = siteUrl() || new URL(req.url).origin;
  const settings = (msg: string) => Response.redirect(`${base}/w/${slug}/settings?stripe=${msg}#payments`, 303);
  if (role !== "owner") return settings("owner");
  if (ws.is_demo) return settings("demo");
  if (!stripeReady()) return settings("off");
  try {
    const { data: ps } = await supabase.from("payment_settings").select("stripe_account").eq("workspace_id", ws.id).maybeSingle();
    let account = ps?.stripe_account ?? null;
    const url = new URL(req.url);
    if (req.method === "GET" && url.searchParams.get("back") && account) {
      const a = await stripe<{ charges_enabled: boolean }>(`accounts/${account}`, null);
      await supabase.from("payment_settings").update({ charges_enabled: a.charges_enabled, updated_at: new Date().toISOString() }).eq("workspace_id", ws.id);
      return settings(a.charges_enabled ? "ready" : "pending");
    }
    // Only the owner's own button (a POST) makes the account; a link that's opened just goes back to Settings.
    if (!account && req.method !== "POST") return settings("start");
    if (!account) {
      const a = await stripe<{ id: string }>("accounts", {
        country: "US",
        "controller[stripe_dashboard][type]": "full",
        "controller[fees][payer]": "account",
        "controller[losses][payments]": "stripe",
        "controller[requirement_collection]": "stripe",
        "business_profile[name]": ws.name,
        "metadata[workspace_id]": ws.id,
      });
      account = a.id;
      const { error } = await supabase.from("payment_settings").upsert({ workspace_id: ws.id, stripe_account: account, charges_enabled: false });
      if (error) throw new Error(error.message);
    }
    return Response.redirect(await link(slug, account, base), 303);
  } catch {
    return settings("error");
  }
}

export const GET = handle;
export const POST = handle;
