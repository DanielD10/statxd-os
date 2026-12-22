"use server";

import { done, maybe, must, text } from "@/lib/actions";
import { sendSoon } from "@/lib/outbox";
import { zoned } from "@/lib/format";
import { run } from "@/lib/act/run";

export async function book(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws, words }) => {
    const service = must(await supabase.from("services").select("id, name, minutes, price").eq("id", text(fd, "service_id")).single());
    const [h, m] = text(fd, "time").split(":").map(Number);
    if (!Number.isFinite(h)) throw new Error("Pick a time.");
    const starts = zoned(text(fd, "date"), h * 60 + (m || 0), ws.timezone);
    const ends = new Date(starts.getTime() + service.minutes * 60000);
    must(
      await supabase.from("appointments").insert({
        workspace_id: ws.id,
        contact_id: maybe(fd, "contact_id"),
        staff_id: text(fd, "staff_id"),
        service_id: service.id,
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        price: service.price,
        source: (maybe(fd, "source") as "staff" | "phone" | "walk_in" | null) ?? "staff",
        notes: text(fd, "notes"),
      }),
    );
    sendSoon();
    return `Booked ${service.name.toLowerCase()} for the ${words.person}.`;
  });
}

const LABEL: Record<string, string> = { checked_in: "Checked in.", no_show: "Marked as a no-show.", cancelled: "Cancelled.", booked: "Back on the books." };

export async function setApptStatus(slug: string, id: string, status: "checked_in" | "no_show" | "cancelled" | "booked") {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("appointments").update({ status }).eq("id", id));
    sendSoon();
    return LABEL[status];
  });
}

/** Finishing an appointment bills it in the same step. */
export async function finishAppt(slug: string, id: string) {
  return run(slug, async ({ supabase }) => {
    const { data, error } = await supabase.rpc("complete_appointment", { p_appt: id });
    if (error) throw error;
    if (data) return done("Done and billed.");
    // Paid by a package or a membership: say which, and what's left on it.
    const { data: a } = await supabase.from("appointments").select("membership:memberships(visits_left, plan:membership_plans(name))").eq("id", id).maybeSingle();
    const m = a?.membership;
    if (m?.plan) return done(`Done. Paid by their ${m.plan.name}${m.visits_left != null ? `: ${m.visits_left} left` : ""}.`);
    return done("Done. Nothing to collect today.");
  });
}
