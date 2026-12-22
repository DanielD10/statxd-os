"use server";

import { must, text, type Result } from "@/lib/actions";
import { deliver, type Sent } from "@/lib/aide/deliver";
import { agreements } from "@/lib/baa";
import { cleanFields, FORM_KINDS } from "@/lib/forms";
import { siteUrl } from "@/lib/site";
import type { Ctx } from "@/lib/workspace";
import { LEADS, MONEY, run } from "./run";

type Contact = { first_name: string; phone: string | null; email: string | null; lang: string; sms_opt_out: boolean };

async function contact({ supabase, ws }: Ctx, id: string): Promise<Contact> {
  const { data: c } = await supabase.from("contacts").select("first_name, phone, email, lang, sms_opt_out").eq("id", id).eq("workspace_id", ws.id).single();
  if (!c) throw new Error("That person isn't in this business.");
  return c;
}

function canText(c: Contact) {
  if (!c.phone) throw new Error("There's no mobile number on their record. Copy the link below and send it another way.");
  if (c.sms_opt_out) throw new Error("They texted STOP, so StatXD won't text them. Copy the link below and send it another way.");
}

/** Texts a link the way every message from the business goes: through the agreements, and kept in the conversation. */
async function textIt(ctx: Ctx, contactId: string, c: Contact, body: string): Promise<Sent> {
  const { supabase, ws } = ctx;
  const sent = await deliver(ws, { phone: c.phone, email: c.email }, "sms", body, await agreements(supabase));
  must(
    await supabase.from("messages").insert({
      workspace_id: ws.id,
      contact_id: contactId,
      direction: "out",
      body,
      channel: "sms",
      status: sent.status === "sent" ? "sent" : sent.status === "failed" ? "failed" : "logged",
    }),
  );
  return sent;
}

const formText = (ws: string, c: Contact, title: string, url: string) =>
  c.lang === "es" ? `${ws}: hola ${c.first_name}, por favor llene y firme ${title}: ${url}` : `${ws}: hi ${c.first_name}, please fill out and sign ${title}: ${url}`;

/** Sends a form to someone: a link only they get, texted if asked. */
export async function sendForm(slug: string, contactId: string, fd: FormData): Promise<Result> {
  return run(slug, async (ctx) => {
    const templateId = text(fd, "template_id");
    if (!templateId) throw new Error("Pick a form to send.");
    const c = await contact(ctx, contactId);
    const texting = fd.get("text") === "yes";
    if (texting) canText(c);
    const r = must(await ctx.supabase.rpc("form_send", { p_ws: ctx.ws.id, p_template: templateId, p_contact: contactId })) as { id: string; token: string; title: string };
    const url = `${siteUrl()}/sign/${r.token}`;
    let ok = `${r.title} is ready. Copy the link to send it another way, or open it on a tablet at the desk.`;
    if (texting) {
      const sent = await textIt(ctx, contactId, c, formText(ctx.ws.name, c, r.title, url));
      if (sent.status === "sent") await ctx.supabase.rpc("form_texted", { p_request: r.id, p_detail: "" });
      ok = sent.note;
    }
    return { ok, links: [{ label: `Their link to ${r.title}`, url }], at: Date.now() };
  });
}

/** Texts the link to a form that's still waiting on them. */
export async function textForm(slug: string, requestId: string): Promise<Result> {
  return run(slug, async (ctx) => {
    const { data: r } = await ctx.supabase.from("form_requests").select("contact_id, token, title, status, expires_at").eq("id", requestId).single();
    if (!r || !["sent", "viewed"].includes(r.status) || new Date(r.expires_at) <= new Date()) throw new Error("That form isn't waiting on them anymore. Send a new one.");
    const c = await contact(ctx, r.contact_id);
    canText(c);
    const sent = await textIt(ctx, r.contact_id, c, formText(ctx.ws.name, c, r.title, `${siteUrl()}/sign/${r.token}`));
    if (sent.status === "sent") await ctx.supabase.rpc("form_texted", { p_request: requestId, p_detail: "" });
    return sent.note;
  });
}

export async function voidForm(slug: string, requestId: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("form_void", { p_request: requestId }));
    return "Called off. The link no longer works.";
  });
}

/** An estimate or change order goes out to be accepted and signed online. Signing it makes the invoice. */
export async function sendEstimate(slug: string, invoiceId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const { data: inv } = await ctx.supabase.from("invoices").select("contact_id").eq("id", invoiceId).single();
      if (!inv?.contact_id) throw new Error("Pick who the estimate is for first.");
      const c = await contact(ctx, inv.contact_id);
      const texting = fd.get("text") === "yes";
      if (texting) canText(c);
      const r = must(await ctx.supabase.rpc("estimate_send", { p_ws: ctx.ws.id, p_invoice: invoiceId })) as { id: string; token: string; title: string };
      const url = `${siteUrl()}/sign/${r.token}`;
      let ok = `${r.title} is ready to sign. When they sign, it becomes the invoice.`;
      if (texting) {
        const body =
          c.lang === "es"
            ? `${ctx.ws.name}: hola ${c.first_name}, aquí está su ${r.title.toLowerCase()} para revisar y firmar: ${url}`
            : `${ctx.ws.name}: hi ${c.first_name}, here's your ${r.title.replace(/^Estimate/, "estimate").replace(/^Change order/, "change order")} to look over and sign: ${url}`;
        const sent = await textIt(ctx, inv.contact_id, c, body);
        if (sent.status === "sent") await ctx.supabase.rpc("form_texted", { p_request: r.id, p_detail: "" });
        ok = sent.note;
      }
      return { ok, links: [{ label: `Their link to ${r.title}`, url }], at: Date.now() };
    },
    MONEY,
  );
}

/** The customer's own page: appointments, bills and forms. */
export async function portalLink(slug: string, contactId: string): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    const token = must(await supabase.rpc("portal_link", { p_ws: ws.id, p_contact: contactId }));
    return {
      ok: ws.industry === "clinic" ? "Their page asks for their birth date before it opens." : "Anyone with this link sees their page, so send it only to them.",
      links: [{ label: "Their page", url: `${siteUrl()}/me/${token}` }],
      at: Date.now(),
    };
  });
}

export async function textPortal(slug: string, contactId: string): Promise<Result> {
  return run(slug, async (ctx) => {
    const c = await contact(ctx, contactId);
    canText(c);
    const token = must(await ctx.supabase.rpc("portal_link", { p_ws: ctx.ws.id, p_contact: contactId }));
    const url = `${siteUrl()}/me/${token}`;
    const body =
      c.lang === "es"
        ? `${ctx.ws.name}: hola ${c.first_name}, aquí puede ver sus citas, pagar y llenar formularios: ${url}`
        : `${ctx.ws.name}: hi ${c.first_name}, see your appointments, pay bills and fill out forms here: ${url}`;
    return (await textIt(ctx, contactId, c, body)).note;
  });
}

/** A new link when the old one went somewhere it shouldn't have. */
export async function resetPortal(slug: string, contactId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const token = must(await supabase.rpc("portal_reset", { p_ws: ws.id, p_contact: contactId }));
      return { ok: "The old link stopped working. Here's the new one.", links: [{ label: "Their new page", url: `${siteUrl()}/me/${token}` }], at: Date.now() };
    },
    ["owner", "manager", "front_desk"],
  );
}

/** Adds or changes a form template. Forms already sent keep the version they were sent with. */
export async function saveTemplate(slug: string, id: string | null, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const name = text(fd, "name").slice(0, 80);
      if (!name) throw new Error("Give the form a name.");
      const kind = text(fd, "kind") as keyof typeof FORM_KINDS;
      if (!(kind in FORM_KINDS)) throw new Error("Pick what kind of form it is.");
      let raw: unknown;
      try {
        raw = JSON.parse(text(fd, "fields") || "[]");
      } catch {
        throw new Error("The questions didn't come through. Try again.");
      }
      const fields = cleanFields(raw);
      const needsSignature = fd.get("needs_signature") === "yes";
      const body = text(fd, "body").slice(0, 20000);
      if (!fields.length && !body) throw new Error("Add a question or the terms people agree to.");
      const row = {
        name,
        kind,
        intro: text(fd, "intro").slice(0, 2000),
        body,
        fields,
        needs_signature: needsSignature,
        auto_send: fd.get("auto_send") === "yes",
        active: fd.get("active") !== "no",
        updated_at: new Date().toISOString(),
      };
      if (id) {
        must(await supabase.from("form_templates").update(row).eq("id", id).eq("workspace_id", ws.id));
        return `Saved ${name}. Forms already sent keep the version they went out with.`;
      }
      const made = must(await supabase.from("form_templates").insert({ ...row, workspace_id: ws.id }).select("id").single());
      return { ok: `Made ${name}.`, go: `${base}/settings/forms/${made.id}`, at: Date.now() };
    },
    LEADS,
  );
}
