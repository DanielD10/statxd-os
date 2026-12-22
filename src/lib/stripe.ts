import "server-only";

/**
 * Stripe, by plain fetch: StatXD's platform key, acting for each business's
 * own connected account where the money goes.
 */
export const stripeReady = () => Boolean(process.env.STRIPE_SECRET_KEY);

/** Stripe's refusal, with what it said and the payment it was about, if any. */
export class StripeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly declineCode?: string,
    readonly paymentIntent?: string,
  ) {
    super(message);
  }
}

export async function stripe<T = Record<string, unknown>>(
  path: string,
  params: Record<string, string> | null,
  opts: { account?: string; method?: "GET" | "POST"; fetcher?: typeof fetch; idempotencyKey?: string } = {},
): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Card payments aren't switched on: STRIPE_SECRET_KEY isn't set on the server.");
  const method = opts.method ?? (params ? "POST" : "GET");
  const r = await (opts.fetcher ?? fetch)(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(opts.account ? { "Stripe-Account": opts.account } : {}),
      ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
    },
    body: params ? new URLSearchParams(params) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await r.json()) as T & { error?: { message?: string; code?: string; decline_code?: string; payment_intent?: { id?: string } } };
  if (!r.ok) throw new StripeError(data.error?.message ?? `Stripe said no (${r.status}).`, r.status, data.error?.code, data.error?.decline_code, data.error?.payment_intent?.id);
  return data;
}

/** Whether this key is Stripe's test mode, where readers can be simulated. */
export const stripeTestMode = () => (process.env.STRIPE_SECRET_KEY ?? "").startsWith("sk_test_");

/** The parameters for a Checkout page that pays one person's balance, on the business's own account. */
export function checkoutParams(o: { business: string; cents: number; site: string; token: string; workspaceId: string; contactId: string }): Record<string, string> {
  return {
    mode: "payment",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(o.cents),
    // What shows on the card statement and the receipt: who was paid, never what for.
    "line_items[0][price_data][product_data][name]": `Payment to ${o.business}`.slice(0, 120),
    success_url: `${o.site}/pay/${o.token}?paid=1`,
    cancel_url: `${o.site}/pay/${o.token}?canceled=1`,
    "metadata[workspace_id]": o.workspaceId,
    "metadata[contact_id]": o.contactId,
    "metadata[token]": o.token,
    "payment_intent_data[description]": `Payment to ${o.business}`.slice(0, 120),
  };
}
