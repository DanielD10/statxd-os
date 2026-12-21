"use server";

import { done, maybe, must, text, type Result } from "@/lib/actions";
import { deliver } from "@/lib/aide/deliver";
import { agreements } from "@/lib/baa";
import { money } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { LEADS, MONEY, run } from "@/lib/act/run";

const FIELDS = ["outcome", "note", "amount", "on_date", "installment", "every", "starts_on", "until", "reason", "agency"] as const;

/** Anything done to someone's account: a call, a promise, a plan, a pause, an agency, a write-off. */
export async function collectionAction(slug: string, contactId: string, kind: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, myName, user }) => {
      const data: Record<string, string> = { by: myName || user.email || "" };
      for (const k of FIELDS) {
        const v = maybe(fd, k);
        if (v) data[k] = v;
      }
      const msg = must(await supabase.rpc("collection_action", { p_ws: ws.id, p_contact: contactId, p_kind: kind, p_data: data }));
      return done(String(msg));
    },
    MONEY,
  );
}

/** The link that pays everything this person owes. */
export async function payLinkFor(slug: string, contactId: string): Promise<{ link?: string; error?: string }> {
  const r = await run(
    slug,
    async ({ supabase, ws }) => {
      const token = must(await supabase.rpc("pay_link", { p_ws: ws.id, p_contact: contactId }));
      return { ok: "Link ready.", link: `${siteUrl()}/pay/${token}`, at: Date.now() };
    },
    MONEY,
  );
  return r?.error ? { error: r.error } : { link: r?.link };
}

/** Text them the pay link now, and keep it in their conversation and their account's history. */
export async function textPayLink(slug: string, contactId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, myName, user }) => {
      const { data: c } = await supabase.from("contacts").select("first_name, phone, email, lang, sms_opt_out").eq("id", contactId).eq("workspace_id", ws.id).single();
      if (!c) throw new Error("That person isn't in this business.");
      if (!c.phone) throw new Error("There's no mobile number on their record.");
      if (c.sms_opt_out) throw new Error("They texted STOP, so StatXD won't text them. Call or mail a statement instead.");
      const token = must(await supabase.rpc("pay_link", { p_ws: ws.id, p_contact: contactId }));
      const { data: bills } = await supabase.from("invoices").select("total, paid").eq("workspace_id", ws.id).eq("contact_id", contactId).eq("status", "open").in("kind", ["invoice", "sale"]);
      const balance = (bills ?? []).reduce((s, b) => s + Number(b.total) - Number(b.paid), 0);
      if (balance <= 0) throw new Error("They don't owe anything right now.");
      const link = `${siteUrl()}/pay/${token}`;
      const body =
        c.lang === "es"
          ? `${ws.name}: hola ${c.first_name}, su saldo es de ${money(balance)}. Puede pagar aquí: ${link}`
          : `${ws.name}: hi ${c.first_name}, your balance is ${money(balance)}. You can pay it here: ${link}`;
      const sent = await deliver(ws, { phone: c.phone, email: c.email }, "sms", body, await agreements(supabase));
      must(await supabase.from("messages").insert({ workspace_id: ws.id, contact_id: contactId, direction: "out", body, channel: "sms", status: sent.status === "sent" ? "sent" : sent.status === "failed" ? "failed" : "logged" }));
      must(await supabase.rpc("collection_action", { p_ws: ws.id, p_contact: contactId, p_kind: "text", p_data: { by: myName || user.email || "", note: "Texted the pay link" } }));
      return sent.note;
    },
    MONEY,
  );
}

/** How reminders go out: on, which days, the smallest balance worth a text, when to suggest an agency. */
export async function saveReminders(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, today }) => {
      const on = fd.get("reminders_on") === "on";
      const steps = [...new Set(text(fd, "steps").split(/[^\d-]+/).filter(Boolean).map(Number))].filter((n) => Number.isInteger(n) && n >= -30 && n <= 365).sort((a, b) => a - b);
      if (!steps.length) throw new Error("List the days to send reminders, like -3, 0, 7, 14, 30.");
      if (steps.length > 12) throw new Error("Up to 12 reminder days.");
      const min = Number(text(fd, "min_balance") || 5);
      const agency = Number(text(fd, "agency_after") || 90);
      if (!Number.isFinite(min) || min < 0) throw new Error("Enter the smallest balance to remind about.");
      if (!Number.isInteger(agency) || agency < 30 || agency > 365) throw new Error("Suggest an agency after 30 to 365 days.");
      const { data: was } = await supabase.from("collection_settings").select("reminders_on").eq("workspace_id", ws.id).maybeSingle();
      must(
        await supabase.from("collection_settings").upsert({
          workspace_id: ws.id,
          reminders_on: on,
          steps,
          min_balance: min,
          agency_after: agency,
          // Switching reminders on starts them from today, so old balances aren't all texted at once.
          ...(on && !was?.reminders_on ? { started_on: today } : {}),
          updated_at: new Date().toISOString(),
        }),
      );
      return on ? "Saved. Reminders go out on those days." : "Saved. Automatic reminders are off.";
    },
    ["owner", "manager", "billing"],
  );
}

/** Settings for the texts that go out on their own around appointments. */
export async function saveAutoTexts(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const mins = (k: string) => {
        const [h, m] = text(fd, k).split(":").map(Number);
        if (!Number.isFinite(h)) throw new Error("Pick a time.");
        return h * 60 + (m || 0);
      };
      const dayBefore = mins("day_before_at");
      if (dayBefore < 480 || dayBefore > 1200) throw new Error("Send the day-before reminder between 8 AM and 8 PM.");
      const hours = Number(text(fd, "hours_before") || 0);
      must(
        await supabase.from("auto_texts").upsert({
          workspace_id: ws.id,
          confirm_on: fd.get("confirm_on") === "on",
          day_before_on: fd.get("day_before_on") === "on",
          day_before_at: dayBefore,
          hours_before: Math.max(0, Math.min(12, Math.round(hours))),
          no_show_on: fd.get("no_show_on") === "on",
          waitlist_on: fd.get("waitlist_on") === "on",
          quiet_start: mins("quiet_start"),
          quiet_end: mins("quiet_end"),
          updated_at: new Date().toISOString(),
        }),
      );
      return "Saved. New bookings follow these settings.";
    },
    LEADS,
  );
}

export async function cancelText(slug: string, id: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("outbox_cancel", { p_id: id }));
    return "Cancelled. It won't go out.";
  });
}

export async function addToWaitlist(slug: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase, ws, today }) => {
    const contact = text(fd, "contact_id");
    if (!contact) throw new Error("Pick who's waiting.");
    const from = text(fd, "from_on") || today;
    const to = text(fd, "to_on") || from;
    if (to < from) throw new Error("The last day can't be before the first.");
    must(await supabase.from("waitlist").insert({ workspace_id: ws.id, contact_id: contact, service_id: maybe(fd, "service_id"), from_on: from, to_on: to, note: text(fd, "note").slice(0, 300) }));
    return "On the waitlist. If a spot opens in those days, StatXD texts them the opening.";
  });
}

export async function removeFromWaitlist(slug: string, id: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("waitlist").update({ status: "removed" }).eq("id", id));
    return "Taken off the waitlist.";
  });
}

/** A printed statement went in the mail. */
export async function logStatement(slug: string, contactId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, myName, user }) => {
      must(await supabase.rpc("collection_action", { p_ws: ws.id, p_contact: contactId, p_kind: "statement", p_data: { by: myName || user.email || "", note: "Statement mailed" } }));
      return "Logged as mailed.";
    },
    MONEY,
  );
}
