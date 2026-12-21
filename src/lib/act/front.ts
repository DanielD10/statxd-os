"use server";

import { text, type Result } from "@/lib/actions";
import type { Json } from "@/lib/database.types";
import { supabasePublic } from "@/lib/supabase/public";

export type OpenTime = { at: string; staff: { id: string; name: string }[] };
export type Booked = { starts_at: string; minutes: number; service: string; with: string; timezone: string; phone: string | null; address: string | null };
export type Placed = { number: number; total: number; subtotal: number; tax: number; pickup_at: string | null; ready_by: string; timezone: string; phone: string | null };

/** The database's own words are written for customers; anything else gets a safe line. */
function say(e: { code?: string; message?: string } | null): string {
  if (!e) return "That didn't go through. Please call us.";
  if (e.code === "23P01") return "That time was just taken. Pick another.";
  if (e.code === "P0001" && e.message) return e.message.endsWith(".") ? e.message : `${e.message}.`;
  return "That didn't go through. Please call us.";
}

export async function openTimes(slug: string, serviceId: string, day: string): Promise<OpenTime[]> {
  const { data } = await supabasePublic().rpc("open_times", { p_slug: slug, p_service: serviceId, p_day: day });
  return (data as unknown as OpenTime[] | null) ?? [];
}

export async function book(slug: string, data: Record<string, string>): Promise<{ ok?: Booked; error?: string }> {
  const { data: r, error } = await supabasePublic().rpc("book_online", { p_slug: slug, p_data: data as unknown as Json });
  return error ? { error: say(error) } : { ok: r as unknown as Booked };
}

export async function placeOrder(slug: string, data: { items: { id: string; qty: number }[]; [k: string]: unknown }): Promise<{ ok?: Placed; error?: string }> {
  const { data: r, error } = await supabasePublic().rpc("order_ahead", { p_slug: slug, p_data: data as unknown as Json });
  return error ? { error: say(error) } : { ok: r as unknown as Placed };
}

export async function askEstimate(slug: string, fd: FormData): Promise<Result> {
  const data: Record<string, string> = {};
  for (const k of ["first_name", "last_name", "phone", "email", "address", "kind", "details", "when", "website"]) data[k] = text(fd, k);
  const { error } = await supabasePublic().rpc("request_estimate", { p_slug: slug, p_data: data as unknown as Json });
  if (error) return { error: say(error), at: Date.now() };
  return { ok: `Thanks, ${data.first_name}. We'll call you within a business day to set a time to look at it.`, at: Date.now() };
}
