"use server";

import { must, text, type Result } from "@/lib/actions";
import type { Json } from "@/lib/database.types";
import { run } from "@/lib/act/run";

const SAID: Record<string, string> = {
  insurance: "Insurance added.",
  eligibility: "Coverage check saved.",
  refill_request: "Refill request taken. It's in the queue for a provider.",
  allergy: "Allergy added.",
  medication: "Medication added.",
  medication_stop: "Medication stopped.",
  problem: "Problem added.",
  vitals: "Vitals saved.",
  encounter: "Visit started. Write the note below.",
  note_save: "Draft saved.",
  note_sign: "Signed. The note is locked now; corrections go in as addenda.",
  addendum: "Addendum added.",
  immunization: "Given and recorded. The dose came out of the soonest-expiring good lot.",
  refill_decide: "Decided.",
};

/** Every chart write goes through one database function, which checks the role and logs it. */
export async function chart(slug: string, contactId: string, kind: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    const data: Record<string, Json> = {};
    for (const [k, v] of fd.entries()) if (typeof v === "string") data[k] = v.trim();
    if (kind === "note_save" || kind === "note_sign") {
      const code = text(fd, "code");
      data.codes = code ? [{ code: code.split(" ")[0].toUpperCase(), label: code.split(" ").slice(1).join(" ") }] : [];
      delete data.code;
    }
    must(await supabase.rpc("chart_action", { p_contact: contactId, p_kind: kind, p_data: data }));
    return SAID[kind] ?? "Saved.";
  });
}

/** One note form, two buttons: save the draft, or sign it. */
export async function note(slug: string, contactId: string, fd: FormData): Promise<Result> {
  const intent = fd.get("intent") === "sign" ? "note_sign" : "note_save";
  fd.delete("intent");
  return chart(slug, contactId, intent, fd);
}

export async function decideRefill(slug: string, contactId: string, id: string, status: "approved" | "denied"): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("chart_action", { p_contact: contactId, p_kind: "refill_decide", p_data: { id, status } }));
    return status === "approved" ? "Approved. Call it in to the pharmacy." : "Denied. Let the patient know why.";
  });
}

export async function stopMedication(slug: string, contactId: string, id: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("chart_action", { p_contact: contactId, p_kind: "medication_stop", p_data: { id } }));
    return "Stopped.";
  });
}

/** From the refill queue: the patient is picked in the form. */
export async function takeRefill(slug: string, fd: FormData): Promise<Result> {
  const contactId = text(fd, "contact_id");
  fd.delete("contact_id");
  if (!contactId) return { error: "Pick the patient.", at: Date.now() };
  return chart(slug, contactId, "refill_request", fd);
}
