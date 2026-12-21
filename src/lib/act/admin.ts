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
