import "server-only";
import { must } from "@/lib/actions";
import { deliver, type Sent } from "@/lib/aide/deliver";
import { agreements } from "@/lib/baa";
import type { Ctx } from "@/lib/workspace";

export type Person = { first_name: string; phone: string | null; email: string | null; lang: string; sms_opt_out: boolean };

export async function personFor({ supabase, ws }: Ctx, id: string): Promise<Person> {
  const { data: c } = await supabase.from("contacts").select("first_name, phone, email, lang, sms_opt_out").eq("id", id).eq("workspace_id", ws.id).single();
  if (!c) throw new Error("That person isn't in this business.");
  return c;
}

export function canText(c: Person) {
  if (!c.phone) throw new Error("There's no mobile number on their record. Copy the link below and send it another way.");
  if (c.sms_opt_out) throw new Error("They texted STOP, so StatXD won't text them. Copy the link below and send it another way.");
}

/** Texts the person the way every message from the business goes: through the agreements, and kept in the conversation. */
export async function textPerson(ctx: Ctx, contactId: string, c: Person, body: string): Promise<Sent> {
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
