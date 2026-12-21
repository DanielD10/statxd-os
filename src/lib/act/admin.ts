"use server";

import { revalidatePath } from "next/cache";
import { done, fail, maybe, text, type Result } from "@/lib/actions";
import { supabaseServer } from "@/lib/supabase/server";

/** StatXD's own agreements with its vendors, recorded by a platform admin. The database checks who's asking. */
export async function setAgreement(vendor: string, fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const status = text(fd, "status");
    const { error } = await supabase.rpc("set_vendor_agreement", { p_vendor: vendor, p_status: status, p_signed_on: maybe(fd, "signed_on") as string, p_note: text(fd, "note") });
    if (error) throw error;
    revalidatePath("/admin");
    return done(status === "signed" ? "Recorded as signed." : "Saved.");
  } catch (e) {
    return fail(e);
  }
}

/** The sending key for automatic texts: shown once, to set on the server. The database checks who's asking. */
export async function makeCronKey(): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const { data, error } = await supabase.rpc("cron_key_setup");
    if (error) throw error;
    revalidatePath("/admin");
    return { ok: "Set this as STATXD_CRON_KEY on the server, and in the scheduler (supabase/cron.sql). It's shown once; making another replaces it.", link: String(data), at: Date.now() };
  } catch (e) {
    return fail(e);
  }
}

/** Stripe's webhook signing secret, so the database can check that every payment event is really from Stripe. */
export async function saveStripeSecret(fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const secret = text(fd, "secret");
    if (!/^whsec_[A-Za-z0-9]{16,}$/.test(secret)) throw new Error("That doesn't look like a Stripe signing secret. It starts with whsec_.");
    const { error } = await supabase.rpc("set_stripe_webhook_secret", { p_secret: secret });
    if (error) throw error;
    revalidatePath("/admin");
    return done("Saved. Online payments now post to their bills by themselves.");
  } catch (e) {
    return fail(e);
  }
}
