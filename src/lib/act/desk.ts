"use server";

import { done, must, text, type Result } from "@/lib/actions";
import { LEADS, MONEY, run } from "@/lib/act/run";
import { money } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { supabasePublic } from "@/lib/supabase/public";

/* ─────────── gift cards, at the desk ─────────── */

export async function sellGiftCard(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const amount = Number(text(fd, "amount").replace(/[$,\s]/g, ""));
      if (!Number.isFinite(amount) || amount < 5 || amount > 2000) throw new Error("A gift card is from $5 to $2,000.");
      const buyer = text(fd, "buyer") || null;
      const g = must(await supabase.rpc("gift_card_sell", { p_ws: ws.id, p_amount: amount, p_buyer: buyer as string, p_to: text(fd, "to_name"), p_message: text(fd, "message") })) as {
        id: string;
        code: string;
        invoice_id: string;
      };
      const paid = text(fd, "paid");
      if (paid === "cash" || paid === "card" || paid === "check") {
        must(await supabase.from("payments").insert({ workspace_id: ws.id, invoice_id: g.invoice_id, amount, method: paid }));
        return done(`Sold: ${money(amount)} gift card ${g.code}, paid by ${paid}. It's ready to spend.`, `${base}/gift-cards`);
      }
      return done(`Gift card ${g.code} made. It can be spent once its sale is paid.`, `${base}/billing/${g.invoice_id}`);
    },
    MONEY,
  );
}

/** Pays what a gift card covers of a bill. */
export async function spendGiftCard(slug: string, invoiceId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const code = text(fd, "code");
      if (!code) throw new Error("Enter the code on the card.");
      const r = must(await supabase.rpc("gift_card_spend", { p_invoice: invoiceId, p_code: code })) as { applied: number; left: number; code: string };
      return `${money(r.applied)} paid from gift card ${r.code}. ${Number(r.left) > 0 ? `${money(r.left)} is left on it.` : "It's used up."}`;
    },
    MONEY,
  );
}

export async function findGiftCard(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const g = must(await supabase.rpc("gift_card_find", { p_ws: ws.id, p_code: text(fd, "code") })) as { code: string; amount: number; balance: number; status: string; to_name: string } | null;
      if (!g) return { error: "No gift card with that code.", at: Date.now() };
      const was = `${money(g.amount)} card${g.to_name ? ` for ${g.to_name}` : ""}`;
      return g.status === "pending"
        ? `${g.code}: ${was}, not paid for yet.`
        : g.status === "void"
          ? `${g.code}: ${was}, called off.`
          : `${g.code}: ${money(g.balance)} left of a ${was}.`;
    },
    MONEY,
  );
}

export async function voidGiftCard(slug: string, cardId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("gift_card_void", { p_card: cardId }));
      return "Called off, with its sale.";
    },
    LEADS,
  );
}

/* ─────────── kiosks ─────────── */

/** A tablet for the door: the link is shown once, to open on the tablet. */
export async function addKiosk(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const key = must(await supabase.rpc("kiosk_add", { p_ws: ws.id, p_label: text(fd, "label") }));
      return { ok: "Open this link on the tablet and bookmark it, or add it to the home screen. It's shown only now.", links: [{ label: "The tablet's link", url: `${siteUrl()}/kiosk/${key}` }], at: Date.now() };
    },
    LEADS,
  );
}

export async function kioskOff(slug: string, id: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("kiosk_off", { p_kiosk: id }));
      return "Turned off. That tablet's link no longer works.";
    },
    LEADS,
  );
}

export type KioskAnswer = { ok: boolean; reason?: string; first_name?: string; plan?: string; visits_left?: number | null; pick?: { id: string; name: string }[] };

/** From the tablet by the door: no sign-in, just the tablet's own key. */
export async function kioskCheckIn(key: string, phone: string, code: string, pick: string | null): Promise<KioskAnswer> {
  const { data, error } = await supabasePublic().rpc("kiosk_check_in", { p_key: key, p_phone: phone, p_code: code, p_pick: pick as string });
  if (error) return { ok: false, reason: error.message };
  return (data ?? { ok: false, reason: "Something went wrong. See the front desk." }) as KioskAnswer;
}
