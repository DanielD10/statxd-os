import { afterEach, describe, expect, it } from "vitest";
import { cardName } from "@/lib/card-text";
import { refusal, splitAddress } from "@/lib/cards";
import { stripe, StripeError } from "@/lib/stripe";

const KEY = process.env.STRIPE_SECRET_KEY;
afterEach(() => {
  if (KEY === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = KEY;
});

describe("cards", () => {
  it("reads a saved card the way people say it", () => {
    expect(cardName({ brand: "visa", last4: "4242", exp_month: 8, exp_year: 2029 })).toBe("Visa ending 4242, expires 8/29");
    expect(cardName({ brand: "amex", last4: "0005" }, false)).toBe("American Express ending 0005");
    expect(cardName({ brand: null, last4: null })).toBe("Card");
  });

  it("splits a business address into what Stripe needs to register a reader", () => {
    expect(splitAddress("4800 Fredericksburg Rd, Suite 210, San Antonio, TX 78229")).toEqual({ line1: "4800 Fredericksburg Rd, Suite 210", city: "San Antonio", state: "TX", postal_code: "78229" });
    expect(splitAddress("12 Main St, Austin, tx 78701-1234")).toEqual({ line1: "12 Main St", city: "Austin", state: "TX", postal_code: "78701" });
    expect(splitAddress("Somewhere in Texas")).toBeNull();
  });

  it("tells a decline from Stripe not answering, and keeps the payment it was about", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_unit";
    const declined = (async () =>
      new Response(JSON.stringify({ error: { message: "Your card has insufficient funds.", code: "card_declined", decline_code: "insufficient_funds", payment_intent: { id: "pi_123abc" } } }), {
        status: 402,
      })) as unknown as typeof fetch;
    let caught: unknown;
    try {
      await stripe("payment_intents", { amount: "100" }, { fetcher: declined, idempotencyKey: "k1" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StripeError);
    expect(refusal(caught)).toEqual({ final: true, message: "Your card has insufficient funds.", code: "insufficient_funds", paymentIntent: "pi_123abc" });
    expect(refusal(new Error("fetch failed"))).toMatchObject({ final: false });
  });

  it("sends the idempotency key and the business's account with each charge", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_unit";
    let seen: Headers | null = null;
    const ok = (async (_url: string, init: RequestInit) => {
      seen = new Headers(init.headers);
      return new Response(JSON.stringify({ id: "pi_ok", status: "succeeded" }), { status: 200 });
    }) as unknown as typeof fetch;
    await stripe("payment_intents", { amount: "100" }, { fetcher: ok, account: "acct_1Biz", idempotencyKey: "statxd-charge-1" });
    expect(seen!.get("Idempotency-Key")).toBe("statxd-charge-1");
    expect(seen!.get("Stripe-Account")).toBe("acct_1Biz");
  });
});
