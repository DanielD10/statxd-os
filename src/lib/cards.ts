import "server-only";
import { flushOutbox } from "@/lib/outbox";
import { stripe, stripeReady, StripeError } from "@/lib/stripe";
import { supabasePublic } from "@/lib/supabase/public";

/**
 * Cards on file and card readers, on each business's own Stripe account.
 * StatXD asks Stripe for a charge here; the payment is posted only when
 * Stripe's signed event says it went through (see stripe_event).
 */

export type ChargeStart = {
  id: string;
  amount: number;
  account: string | null;
  customer: string | null;
  payment_method: string | null;
  reader: string | null;
  reader_label: string | null;
  simulated: boolean;
  location: string | null;
  business: string;
  demo: boolean;
  contact: string | null;
};

const cents = (n: number) => String(Math.round(Number(n) * 100));
// What shows on the card statement and the receipt: who was paid, never what for.
const description = (business: string) => `Payment to ${business}`.slice(0, 120);

/** A saved card, charged while the person isn't there: autopay, or the desk with their OK. */
export async function chargeSaved(c: { id: string; workspaceId: string; account: string; customer: string; paymentMethod: string; amount: number; business: string; kind: "autopay" | "card_on_file" }) {
  return stripe<{ id: string; status: string }>(
    "payment_intents",
    {
      amount: cents(c.amount),
      currency: "usd",
      customer: c.customer,
      payment_method: c.paymentMethod,
      "payment_method_types[0]": "card",
      off_session: "true",
      confirm: "true",
      description: description(c.business),
      "metadata[workspace_id]": c.workspaceId,
      "metadata[charge]": c.id,
      "metadata[kind]": c.kind,
    },
    // The charge's own id is the key: asked twice, Stripe makes one payment.
    { account: c.account, idempotencyKey: `statxd-charge-${c.id}` },
  );
}

/** How a refused charge reads, and whether it's a real answer (a decline) or something to try again. */
export function refusal(e: unknown): { final: boolean; message: string; code: string | null; paymentIntent: string | null } {
  if (e instanceof StripeError) {
    return {
      final: e.status === 402 || e.status === 400,
      message: e.message,
      code: e.declineCode ?? e.code ?? null,
      paymentIntent: e.paymentIntent ?? null,
    };
  }
  return { final: false, message: e instanceof Error ? e.message : "Stripe didn't answer", code: null, paymentIntent: null };
}

/* ─────────────── autopay, every morning ─────────────── */

type Due = { id: string; workspace_id: string; contact_id: string; account: string; customer: string; payment_method: string; amount: number; business: string };

export async function runAutopay(limit = 100): Promise<{ lined: number; charging: number; declined: number; waiting: number } | null> {
  const key = process.env.STATXD_CRON_KEY;
  if (!key) return null;
  // Without Stripe there's nothing to charge, and nothing is lined up to sit.
  if (!stripeReady()) return { lined: 0, charging: 0, declined: 0, waiting: 0 };
  const db = supabasePublic();
  const { data, error } = await db.rpc("autopay_due", { p_key: key, p_limit: limit });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as Due[];
  let charging = 0;
  let declined = 0;
  let waiting = 0;
  for (const r of rows) {
    try {
      const pi = await chargeSaved({ id: r.id, workspaceId: r.workspace_id, account: r.account, customer: r.customer, paymentMethod: r.payment_method, amount: Number(r.amount), business: r.business, kind: "autopay" });
      const ok = pi.status === "succeeded" || pi.status === "processing";
      await db.rpc("autopay_result", { p_key: key, p_charge: r.id, p_status: ok ? "processing" : "failed", p_payment_intent: pi.id, p_error: ok ? "" : `Stripe left it ${pi.status.replace(/_/g, " ")}`, p_code: "" });
      if (ok) charging++;
      else declined++;
    } catch (e) {
      const why = refusal(e);
      if (why.final) {
        declined++;
        await db.rpc("autopay_result", { p_key: key, p_charge: r.id, p_status: "failed", p_payment_intent: why.paymentIntent ?? "", p_error: why.message, p_code: why.code ?? "" });
      } else {
        // Stripe didn't answer: it stays lined up and goes again, under the same key, on the next run.
        waiting++;
      }
    }
  }
  // Declines text the person their pay link.
  if (declined) await flushOutbox(50).catch(() => null);
  return { lined: rows.length, charging, declined, waiting };
}

/* ─────────────── card readers ─────────────── */

/** "4800 Fredericksburg Rd, Suite 210, San Antonio, TX 78229" as Stripe wants an address. */
export function splitAddress(a: string | null | undefined) {
  const m = (a ?? "").trim().match(/^(.+),\s*([^,]+),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?$/);
  if (!m) return null;
  return { line1: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), postal_code: m[4] };
}

/** Every reader is registered to a place; the business's address is it. */
export async function ensureLocation(account: string, business: { name: string; address: string | null }, existing: string | null) {
  if (existing) return existing;
  const a = splitAddress(business.address);
  if (!a) throw new Error("Add the business's full address (street, city, state and ZIP) under The business first. Card readers are registered to it.");
  const loc = await stripe<{ id: string }>(
    "terminal/locations",
    {
      display_name: business.name.slice(0, 100),
      "address[line1]": a.line1,
      "address[city]": a.city,
      "address[state]": a.state,
      "address[postal_code]": a.postal_code,
      "address[country]": "US",
    },
    { account },
  );
  return loc.id;
}

export async function registerReader(account: string, location: string, code: string, label: string) {
  return stripe<{ id: string; device_type: string; serial_number: string | null; label: string }>("terminal/readers", { registration_code: code, label, location }, { account });
}

/** The bill goes to the reader; the person taps, inserts or swipes there. */
export async function startOnReader(ch: ChargeStart, workspaceId: string) {
  const pi = await stripe<{ id: string }>(
    "payment_intents",
    {
      amount: cents(ch.amount),
      currency: "usd",
      "payment_method_types[0]": "card_present",
      capture_method: "automatic",
      description: description(ch.business),
      "metadata[workspace_id]": workspaceId,
      "metadata[charge]": ch.id,
      "metadata[kind]": "reader",
    },
    { account: ch.account!, idempotencyKey: `statxd-charge-${ch.id}` },
  );
  await stripe(`terminal/readers/${ch.reader}/process_payment_intent`, { payment_intent: pi.id }, { account: ch.account! });
  return pi.id;
}

export type ReaderState = {
  status: string | null;
  action: { type: string; status: "in_progress" | "succeeded" | "failed"; failure_code: string | null; failure_message: string | null; process_payment_intent?: { payment_intent: string } } | null;
};

export const readerState = (account: string, reader: string) => stripe<ReaderState>(`terminal/readers/${reader}`, null, { account });
export const retryOnReader = (account: string, reader: string, paymentIntent: string) => stripe(`terminal/readers/${reader}/process_payment_intent`, { payment_intent: paymentIntent }, { account });
export const cancelOnReader = (account: string, reader: string) => stripe(`terminal/readers/${reader}/cancel_action`, {}, { account });
/** Stripe's test mode only: a simulated reader "sees" a test card. */
export const presentTestCard = (account: string, reader: string) => stripe(`test_helpers/terminal/readers/${reader}/present_payment_method`, {}, { account });
