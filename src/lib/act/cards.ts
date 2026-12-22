"use server";

import { revalidatePath } from "next/cache";
import { must, number, text, type Result } from "@/lib/actions";
import { cancelOnReader, chargeSaved, ensureLocation, presentTestCard, readerState, refusal, registerReader, retryOnReader, startOnReader, type ChargeStart } from "@/lib/cards";
import { money } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { stripeReady, stripeTestMode } from "@/lib/stripe";
import { canText, personFor, textPerson } from "@/lib/text-person";
import { loadWorkspace } from "@/lib/workspace";
import { LEADS, MONEY, run } from "./run";

/** Charges the card on file now. Only with the person's OK: the desk says so before it's sent. */
export async function chargeCardOnFile(slug: string, contactId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      if (fd.get("ok") !== "yes") throw new Error("Check that they said yes to this charge first.");
      const amount = number(fd, "amount");
      const ch = must(await supabase.rpc("card_charge_start", { p_ws: ws.id, p_kind: "card_on_file", p_contact: contactId, p_amount: amount })) as unknown as ChargeStart;
      if (ch.demo) {
        must(await supabase.rpc("demo_card_charge", { p_charge: ch.id }));
        return `Charged ${money(ch.amount)} to the card on file. In the demo it goes through on the spot.`;
      }
      if (!stripeReady()) {
        await supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "cancelled" });
        throw new Error("Card payments aren't switched on yet.");
      }
      try {
        const pi = await chargeSaved({ id: ch.id, workspaceId: ws.id, account: ch.account!, customer: ch.customer!, paymentMethod: ch.payment_method!, amount: ch.amount, business: ch.business, kind: "card_on_file" });
        await supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "processing", p_payment_intent: pi.id });
        return pi.status === "succeeded" ? `Approved: ${money(ch.amount)}. It posts to their bills in a moment.` : `Sent to the card. Stripe says it's ${pi.status.replace(/_/g, " ")}.`;
      } catch (e) {
        const why = refusal(e);
        if (!why.final) throw new Error("Stripe didn't answer. Look at their account in a minute before trying again, in case it went through.");
        await supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "failed", p_payment_intent: why.paymentIntent ?? undefined, p_error: why.message, p_code: why.code ?? undefined });
        throw new Error(`Declined: ${why.message}`);
      }
    },
    MONEY,
  );
}

export async function setCard(slug: string, cardId: string, autopay: boolean, remove = false): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("saved_card_set", { p_card: cardId, p_autopay: autopay, p_remove: remove }));
      return remove ? "Removed. Nothing more is charged to it." : autopay ? "Autopay is on." : "Autopay is off. The card stays on file for charges they OK.";
    },
    MONEY,
  );
}

/** Texts the person their pay link, opened where they save a card for autopay. */
export async function textAutopayLink(slug: string, contactId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const c = await personFor(ctx, contactId);
      canText(c);
      const token = must(await ctx.supabase.rpc("pay_link", { p_ws: ctx.ws.id, p_contact: contactId }));
      const url = `${siteUrl()}/pay/${token}#autopay`;
      const body =
        c.lang === "es"
          ? `${ctx.ws.name}: hola ${c.first_name}, aquí puede guardar una tarjeta para pagos automáticos: ${url}`
          : `${ctx.ws.name}: hi ${c.first_name}, you can save a card for automatic payments here: ${url}`;
      return (await textPerson(ctx, contactId, c, body)).note;
    },
    MONEY,
  );
}

export async function saveAutopaySettings(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const cap = number(fd, "cap");
      if (cap < 1 || cap > 100000) throw new Error("Set a limit between $1 and $100,000.");
      must(await supabase.rpc("autopay_settings", { p_ws: ws.id, p_on: fd.get("on") === "yes", p_cap: cap }));
      return "Saved.";
    },
    LEADS,
  );
}

/* ─────────────── card readers ─────────────── */

export async function addReader(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      if (ws.is_demo) throw new Error("The demo's Front counter reader is already set up. A real business adds its own here.");
      const code = text(fd, "code").toLowerCase();
      const label = text(fd, "label").slice(0, 60) || "Front counter";
      if (!/^[a-z0-9-]{3,40}$/.test(code)) throw new Error("Enter the code the reader shows when you open Settings on it and choose Generate pairing code.");
      const simulated = code.startsWith("simulated-");
      if (simulated && !stripeTestMode()) throw new Error("A simulated reader only works with Stripe's test keys.");
      if (!stripeReady()) throw new Error("Card payments aren't switched on yet.");
      const { data: ps } = await supabase.from("payment_settings").select("stripe_account, charges_enabled, terminal_location").eq("workspace_id", ws.id).maybeSingle();
      if (!ps?.stripe_account || !ps.charges_enabled) throw new Error("Finish setting up card payments with Stripe first.");
      const location = await ensureLocation(ps.stripe_account, ws, ps.terminal_location);
      if (location !== ps.terminal_location) must(await supabase.rpc("terminal_location_set", { p_ws: ws.id, p_location: location }));
      const r = await registerReader(ps.stripe_account, location, code, label);
      must(await supabase.rpc("reader_add", { p_ws: ws.id, p_stripe_reader: r.id, p_label: r.label || label, p_device: r.device_type ?? "", p_serial: r.serial_number ?? "", p_simulated: simulated }));
      return `${label} is ready to take cards.`;
    },
    LEADS,
  );
}

export async function removeReader(slug: string, readerId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("reader_remove", { p_reader: readerId }));
      return "Removed.";
    },
    LEADS,
  );
}

export type ReaderNow = { state: "waiting" | "approved" | "paid" | "declined" | "cancelled"; message?: string; error?: string };

/** Sends a bill to a card reader. The person taps, inserts or swipes there; the page waits for the answer. */
export async function readerCharge(slug: string, invoiceId: string, fd: FormData): Promise<{ charge?: string; error?: string }> {
  try {
    const ctx = await loadWorkspace(slug);
    if (!MONEY.includes(ctx.role)) return { error: "Your role can't take payments." };
    const amount = Number(text(fd, "amount"));
    const { data, error } = await ctx.supabase.rpc("card_charge_start", { p_ws: ctx.ws.id, p_kind: "reader", p_contact: null as unknown as string, p_amount: amount, p_invoice: invoiceId, p_reader: text(fd, "reader_id") });
    if (error) return { error: error.message };
    const ch = data as unknown as ChargeStart;
    if (ch.demo) return { charge: ch.id };
    if (!stripeReady()) {
      await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "cancelled" });
      return { error: "Card payments aren't switched on yet." };
    }
    try {
      const pi = await startOnReader(ch, ctx.ws.id);
      await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "processing", p_payment_intent: pi });
      return { charge: ch.id };
    } catch (e) {
      const why = refusal(e);
      await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "cancelled", p_error: why.message });
      return { error: /offline|not.*online|timed out/i.test(why.message) ? `${ch.reader_label} isn't online. Check that it's on and connected to Wi-Fi.` : why.message };
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : "That didn't go through." };
  }
}

async function chargeRow(slug: string, chargeId: string) {
  const ctx = await loadWorkspace(slug);
  if (!MONEY.includes(ctx.role)) throw new Error("Your role can't take payments.");
  const { data: ch } = await ctx.supabase
    .from("card_charges")
    .select("id, status, error, payment_intent, created_at, invoice_id, reader:card_readers(stripe_reader, simulated, label)")
    .eq("id", chargeId)
    .eq("workspace_id", ctx.ws.id)
    .single();
  if (!ch) throw new Error("That charge wasn't found.");
  const { data: ps } = await ctx.supabase.from("payment_settings").select("stripe_account").eq("workspace_id", ctx.ws.id).maybeSingle();
  return { ctx, ch, account: ps?.stripe_account ?? null };
}

/** Where a reader charge stands. The payment itself posts from Stripe's signed event, so "approved" waits for "paid". */
export async function readerPoll(slug: string, chargeId: string): Promise<ReaderNow> {
  try {
    const { ctx, ch, account } = await chargeRow(slug, chargeId);
    if (ch.status === "succeeded") {
      if (ch.invoice_id) revalidatePath(`/w/${slug}/billing/${ch.invoice_id}`);
      return { state: "paid" };
    }
    if (ch.status === "failed") return { state: "declined", message: ch.error ?? "Declined." };
    if (ch.status === "cancelled") return { state: "cancelled" };
    if (ctx.ws.is_demo) {
      // The demo's reader "sees" a card after a few seconds.
      if (Date.now() - new Date(ch.created_at).getTime() < 3500) return { state: "waiting" };
      must(await ctx.supabase.rpc("demo_card_charge", { p_charge: ch.id }));
      return { state: "paid" };
    }
    if (!account || !ch.reader) return { state: "waiting" };
    const r = await readerState(account, ch.reader.stripe_reader);
    const a = r.action;
    if (!a || a.process_payment_intent?.payment_intent !== ch.payment_intent) return { state: "waiting" };
    if (a.status === "failed") {
      await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "failed", p_error: a.failure_message ?? "Declined.", p_code: a.failure_code ?? undefined });
      return { state: "declined", message: a.failure_message ?? "Declined." };
    }
    return { state: a.status === "succeeded" ? "approved" : "waiting" };
  } catch (e) {
    return { state: "waiting", error: e instanceof Error ? e.message : undefined };
  }
}

export async function readerCancel(slug: string, chargeId: string): Promise<ReaderNow> {
  try {
    const { ctx, ch, account } = await chargeRow(slug, chargeId);
    if (!ctx.ws.is_demo && account && ch.reader) await cancelOnReader(account, ch.reader.stripe_reader).catch(() => null);
    await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "cancelled" });
    return { state: "cancelled" };
  } catch (e) {
    return { state: "waiting", error: e instanceof Error ? e.message : undefined };
  }
}

/** After a decline: the same payment goes back to the reader for another card, so it can't be charged twice. */
export async function readerRetry(slug: string, chargeId: string): Promise<ReaderNow> {
  try {
    const { ctx, ch, account } = await chargeRow(slug, chargeId);
    if (ctx.ws.is_demo) {
      await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "processing" });
      return { state: "waiting" };
    }
    if (!account || !ch.reader || !ch.payment_intent) return { state: "declined", message: "Start a new charge." };
    await retryOnReader(account, ch.reader.stripe_reader, ch.payment_intent);
    await ctx.supabase.rpc("card_charge_update", { p_charge: ch.id, p_status: "processing" });
    return { state: "waiting" };
  } catch (e) {
    return { state: "declined", message: e instanceof Error ? e.message : "That didn't go through." };
  }
}

/** Stripe's test mode: a simulated reader taps a test card. */
export async function readerTestCard(slug: string, chargeId: string): Promise<ReaderNow> {
  try {
    const { ch, account } = await chargeRow(slug, chargeId);
    if (!account || !ch.reader?.simulated || !stripeTestMode()) return { state: "waiting", error: "Only a simulated reader in test mode takes a test card." };
    await presentTestCard(account, ch.reader.stripe_reader);
    return { state: "waiting" };
  } catch (e) {
    return { state: "waiting", error: e instanceof Error ? e.message : undefined };
  }
}
