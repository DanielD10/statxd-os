"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { text, type Result } from "@/lib/actions";
import type { Json } from "@/lib/database.types";
import { portalCookie, portalSession } from "@/lib/portal";
import { supabasePublic } from "@/lib/supabase/public";

/**
 * What the public does without signing in: sign a form or estimate, and use
 * their own page. The database checks everything again; these only gather
 * what was typed, and where it came from.
 */

const TOKEN = /^[A-Za-z0-9_-]{24}$/;

/** The database's own words are written for customers; anything else gets a safe line. */
function say(e: { code?: string; message?: string } | null): string {
  if (e?.code === "P0001" && e.message) return e.message.endsWith(".") ? e.message : `${e.message}.`;
  return "That didn't go through. Try again in a minute.";
}

const fail = (e: { code?: string; message?: string } | null): Result => ({ error: say(e), at: Date.now() });

async function from() {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "";
  return { ip: ip.slice(0, 80), agent: (h.get("user-agent") ?? "").slice(0, 400) };
}

export async function signForm(token: string, fd: FormData): Promise<Result> {
  if (!TOKEN.test(token)) return fail(null);
  const answers: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (k.startsWith("a:") && typeof v === "string") answers[k.slice(2)] = v.slice(0, 4000);
  const { ip, agent } = await from();
  const method = text(fd, "method");
  const { error } = await supabasePublic().rpc("sign_submit", {
    p_token: token,
    p_answers: answers as unknown as Json,
    p_method: method,
    p_path: method === "drawn" ? text(fd, "path") : (null as unknown as string),
    p_name: text(fd, "name"),
    p_agree: fd.get("agree") === "yes",
    p_ip: ip,
    p_agent: agent,
  });
  if (error) return fail(error);
  revalidatePath(`/sign/${token}`);
  return { ok: "Signed. Thank you.", go: `/sign/${token}?signed=1`, at: Date.now() };
}

export async function declineForm(token: string, fd: FormData): Promise<Result> {
  if (!TOKEN.test(token)) return fail(null);
  const { error } = await supabasePublic().rpc("sign_decline", { p_token: token, p_reason: text(fd, "reason").slice(0, 500) });
  if (error) return fail(error);
  revalidatePath(`/sign/${token}`);
  return { ok: "Declined.", go: `/sign/${token}`, at: Date.now() };
}

/* ─────────────── the customer's own page ─────────────── */

export async function unlockPortal(token: string, fd: FormData): Promise<Result> {
  if (!TOKEN.test(token)) return fail(null);
  const [y, m, d] = [text(fd, "year"), text(fd, "month"), text(fd, "day")];
  if (!/^\d{4}$/.test(y) || !/^\d{1,2}$/.test(m) || !/^\d{1,2}$/.test(d)) return { error: "Enter your birth date: month, day and year.", at: Date.now() };
  const dob = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const { data, error } = await supabasePublic().rpc("portal_unlock", { p_token: token, p_dob: dob });
  if (error) return { error: "That isn't a date. Check the month, day and year.", at: Date.now() };
  const r = (data ?? {}) as { session?: string; wrong?: boolean; locked?: boolean };
  if (r.locked) return { error: "Too many tries. This page is locked for an hour. Call the office if you need something sooner.", at: Date.now() };
  if (r.wrong) return { error: "That birth date doesn't match what the office has. Try again.", at: Date.now() };
  if (!r.session) return fail(null);
  (await cookies()).set(portalCookie(token), r.session, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: `/me/${token}`, maxAge: 30 * 60 });
  revalidatePath(`/me/${token}`);
  return { ok: "Opened.", go: `/me/${token}`, at: Date.now() };
}

export async function cancelFromPortal(token: string, appointmentId: string): Promise<Result> {
  if (!TOKEN.test(token)) return fail(null);
  const { error } = await supabasePublic().rpc("portal_cancel", { p_token: token, p_session: (await portalSession(token)) as string, p_appointment: appointmentId });
  if (error) return fail(error);
  revalidatePath(`/me/${token}`);
  return { ok: "Cancelled.", go: `/me/${token}?cancelled=1`, at: Date.now() };
}

export async function messageFromPortal(token: string, fd: FormData): Promise<Result> {
  if (!TOKEN.test(token)) return fail(null);
  const { error } = await supabasePublic().rpc("portal_message", { p_token: token, p_session: (await portalSession(token)) as string, p_body: text(fd, "body").slice(0, 1600) });
  if (error) return fail(error);
  return { ok: "Sent. They'll get back to you by text or a call.", at: Date.now() };
}

export async function leavePortal(token: string): Promise<Result> {
  if (TOKEN.test(token)) (await cookies()).delete({ name: portalCookie(token), path: `/me/${token}` });
  return { ok: "Closed.", go: `/me/${token}`, at: Date.now() };
}
