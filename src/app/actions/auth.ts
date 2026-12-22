"use server";

import { headers } from "next/headers";
import { done, fail, shareable, text, type Result } from "@/lib/actions";
import type { Enum } from "@/lib/database.types";
import { supabaseServer } from "@/lib/supabase/server";

/** Where to go after signing in: only paths on this site. */
function safeNext(next: string) {
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export async function signIn(fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const { error } = await supabase.auth.signInWithPassword({ email: text(fd, "email").toLowerCase(), password: String(fd.get("password") ?? "") });
    if (error) throw error;
    // Anyone who set up two-step sign-in finishes it now, wherever they're going.
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") return done("Now your code.", `/verify?next=${encodeURIComponent(safeNext(text(fd, "next")))}`);
    return done("Signed in.", safeNext(text(fd, "next")));
  } catch (e) {
    return fail(e);
  }
}

export async function acceptInvite(token: string, fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const password = String(fd.get("password") ?? "");
    const { data: claims } = await supabase.auth.getClaims();
    const signedIn = Boolean(claims?.claims?.sub);
    if (!signedIn) {
      if (password.length < 10) throw new Error("Use at least 10 characters for the password.");
      if (password !== String(fd.get("confirm") ?? "")) throw new Error("The two passwords don't match.");
    }
    const { data, error } = await supabase.rpc("accept_invite", { p_token: token, p_password: signedIn ? undefined : password, p_name: text(fd, "name") });
    if (error) throw error;
    const r = data as { email: string; slug: string };
    if (!signedIn) {
      const { error: e2 } = await supabase.auth.signInWithPassword({ email: r.email, password });
      if (e2) throw e2;
    }
    return done("You're in.", `/w/${r.slug}`);
  } catch (e) {
    return fail(e);
  }
}

export async function bootstrap(fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const email = text(fd, "email").toLowerCase();
    const password = String(fd.get("password") ?? "");
    if (password.length < 10) throw new Error("Use at least 10 characters for the password.");
    const { error } = await supabase.rpc("bootstrap_admin", { p_code: text(fd, "code"), p_email: email, p_password: password, p_name: text(fd, "name") });
    if (error) throw error;
    const { error: e2 } = await supabase.auth.signInWithPassword({ email, password });
    if (e2) throw e2;
    return done("Done. You're the admin.", "/admin");
  } catch (e) {
    return fail(e);
  }
}

export async function newWorkspace(fd: FormData): Promise<Result> {
  try {
    const supabase = await supabaseServer();
    const slug = text(fd, "slug").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
    const { data, error } = await supabase.rpc("create_workspace", {
      p_name: text(fd, "name"),
      p_industry: text(fd, "industry") as Enum<"industry">,
      p_slug: slug,
      p_owner_email: text(fd, "email"),
    });
    if (error) throw error;
    const token = (data as { token: string }).token;
    return shareable(`Made ${text(fd, "name")}. Send the owner this link to set their password. It works once, for 7 days.`, `${await origin()}/invite/${token}`);
  } catch (e) {
    return fail(e);
  }
}

export async function origin() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
