"use server";

import { revalidatePath } from "next/cache";
import { done, fail, must, text, type Result } from "@/lib/actions";
import { run } from "@/lib/act/run";
import { supabaseServer } from "@/lib/supabase/server";

const safeNext = (next: string) => (next.startsWith("/") && !next.startsWith("//") ? next : "/");

export type Enrollment = { ok: boolean; error?: string; factorId?: string; qr?: string; secret?: string };

/** Start setting up an authenticator app: a QR code to scan and the secret to type if scanning fails. */
export async function enrollTotp(): Promise<Enrollment> {
  try {
    const supabase = await supabaseServer();
    const { data: list } = await supabase.auth.mfa.listFactors();
    // Half-finished setups from before are cleared so they don't pile up.
    for (const f of list?.all ?? []) if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    const n = (list?.totp?.length ?? 0) + 1;
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator app ${n}`, issuer: "StatXD OS" });
    if (error) throw error;
    // The QR code arrives as raw SVG behind a data: prefix; encoded, so a '#' in a color can't cut the image short.
    const raw = data.totp.qr_code.replace(/^data:image\/svg\+xml;utf-8,/, "");
    const qr = raw.startsWith("<") ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}` : data.totp.qr_code;
    return { ok: true, factorId: data.id, qr, secret: data.totp.secret };
  } catch (e) {
    return { ok: false, error: fail(e)?.error };
  }
}

/** The six-digit code proves the app is set up; the session moves up to two-step. */
export async function confirmTotp(factorId: string, code: string, next: string): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const c = code.replace(/\D/g, "");
    if (c.length !== 6) throw new Error("Enter the 6-digit code from the app.");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: c });
    if (error) throw new Error(/invalid/i.test(error.message) ? "That code didn't match. Codes change every 30 seconds; try the one showing now." : error.message);
    revalidatePath("/", "layout");
    return done("Two-step sign-in is on.", next ? safeNext(next) : undefined);
  } catch (e) {
    return fail(e);
  }
}

/** Signing in: the second step, with the code from the app. */
export async function verifyCode(fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const { data } = await supabase.auth.mfa.listFactors();
    const factor = data?.totp?.[0];
    if (!factor) return done("Set up two-step sign-in first.", `/account/security?next=${encodeURIComponent(safeNext(text(fd, "next")))}`);
    const code = text(fd, "code").replace(/\D/g, "");
    if (code.length !== 6) throw new Error("Enter the 6-digit code from your authenticator app.");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (error) throw new Error(/invalid/i.test(error.message) ? "That code didn't match. Try the one showing now." : error.message);
    return done("Verified.", safeNext(text(fd, "next")));
  } catch (e) {
    return fail(e);
  }
}

export async function removeFactor(factorId: string): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) throw new Error(/aal2|AAL2/.test(error.message) ? "Sign in with your code first, then remove it." : error.message);
    revalidatePath("/account/security");
    return done("Removed.");
  } catch (e) {
    return fail(e);
  }
}

export async function setRequireMfa(slug: string, on: boolean): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.rpc("set_require_mfa", { p_ws: ws.id, p_on: on }));
      return on ? "Two-step sign-in is required. Anyone without it is asked to set it up next time they open the business." : "Two-step sign-in is optional again.";
    },
    ["owner"],
  );
}

export async function setIdle(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const v = text(fd, "idle");
      must(await supabase.rpc("set_idle_minutes", { p_ws: ws.id, p_minutes: (v ? Number(v) : null) as number }));
      return v ? `Saved. Anyone idle for ${v} minutes is signed out.` : "Saved. Nobody is signed out for being idle.";
    },
    ["owner", "manager"],
  );
}
