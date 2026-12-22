import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import type { Snapshot } from "@/lib/forms";
import { supabasePublic } from "@/lib/supabase/public";

export type SignView = {
  title: string;
  kind: "form" | "estimate";
  status: "sent" | "viewed" | "completed" | "declined" | "void" | "expired";
  snapshot: Snapshot;
  first_name: string;
  full_name: string;
  lang: string;
  business: { name: string; phone: string | null; address: string | null; industry: string; timezone: string; demo: boolean };
  signed: { name: string; method: "drawn" | "typed" | null; path: string | null; at: string; hash: string } | null;
  portal: string | null;
};

export const loadSign = cache(async (token: string) => {
  const { data } = await supabasePublic().rpc("sign_view", { p_token: token });
  return data as unknown as SignView | null;
});

export type PortalGate = { need_dob?: boolean; no_dob?: boolean; locked?: boolean; business: string; phone: string | null; first_name?: string };

export type PortalView = {
  first_name: string;
  lang: string;
  pay: string | null;
  autopay: { offered: boolean; card: { brand: string | null; last4: string | null; autopay: boolean; failing: boolean } | null } | null;
  business: { name: string; phone: string | null; address: string | null; industry: string; timezone: string; slug: string; demo: boolean; books_online: boolean };
  upcoming: { id: string; starts_at: string; minutes: number; what: string; with: string | null; can_cancel: boolean }[];
  past: { starts_at: string; what: string }[];
  bills: { number: number | null; issued_on: string; due_on: string | null; total: number; owed: number; status: string }[];
  forms: { token: string; title: string; kind: string; status: string; at: string }[];
};

export const portalCookie = (token: string) => `sxd_me_${token.slice(0, 8)}`;

/** The short session a clinic patient's birth date opens, kept only for this page. */
export async function portalSession(token: string): Promise<string | null> {
  return (await cookies()).get(portalCookie(token))?.value ?? null;
}

export const loadPortal = cache(async (token: string) => {
  const { data } = await supabasePublic().rpc("portal_view", { p_token: token, p_session: (await portalSession(token)) as string });
  return data as unknown as PortalView | PortalGate | null;
});

/** Each upcoming video visit's link, by appointment, once the page is open. */
export async function portalVideos(token: string) {
  const { data } = await supabasePublic().rpc("portal_videos", { p_token: token, p_session: (await portalSession(token)) as string });
  return (data ?? {}) as Record<string, string>;
}

export type PortalPhoto = { id: string; job: string; stage: string; caption: string; width: number; height: number; taken_at: string };

/** The photos a business shared from this customer's jobs. */
export async function portalPhotos(token: string) {
  const { data } = await supabasePublic().rpc("portal_photos", { p_token: token, p_session: (await portalSession(token)) as string });
  return (data ?? []) as unknown as PortalPhoto[];
}

/** A member's own code for the check-in tablet's camera, as a QR code to hold up. */
export async function portalCheckin(token: string) {
  const { data } = await supabasePublic().rpc("portal_checkin_code", { p_token: token, p_session: (await portalSession(token)) as string });
  if (!data) return null;
  const QR = await import("qrcode");
  const svg = await QR.toString(`SXDCI:${data}`, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#1c2633", light: "#ffffff" } });
  return { code: data as string, svg };
}
