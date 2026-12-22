import "server-only";
import { addDays, dayBounds, weekday } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";

/** Everything at or under its reorder point. Small businesses carry hundreds of items, not millions: filtered here. */
export async function lowStock({ supabase, ws }: Ctx) {
  const { data } = await supabase
    .from("items")
    .select("id, name, unit, on_hand, reorder_point, reorder_qty, supplier_id, track_lots")
    .eq("workspace_id", ws.id)
    .eq("active", true)
    .order("name");
  return (data ?? []).filter((i) => Number(i.on_hand) <= Number(i.reorder_point));
}

/** Lots with stock left that expire within `days` (or already have). */
export async function expiringLots({ supabase, ws, today }: Ctx, days = 60) {
  const { data } = await supabase
    .from("stock_lots")
    .select("id, lot, qty, expires_on, item:items(id, name, unit)")
    .eq("workspace_id", ws.id)
    .gt("qty", 0)
    .not("expires_on", "is", null)
    .lte("expires_on", addDays(today, days))
    .order("expires_on");
  return data ?? [];
}

export async function moneyToday({ supabase, ws, today }: Ctx) {
  const { start, end } = dayBounds(today, ws.timezone);
  const [{ data: paid }, { data: issued }] = await Promise.all([
    supabase.from("payments").select("amount").eq("workspace_id", ws.id).not("method", "in", "(write_off,gift_card)").gte("received_at", start.toISOString()).lt("received_at", end.toISOString()),
    supabase.from("invoices").select("total").eq("workspace_id", ws.id).neq("kind", "estimate").neq("status", "void").eq("issued_on", today),
  ]);
  return {
    collected: (paid ?? []).reduce((s, p) => s + Number(p.amount), 0),
    billed: (issued ?? []).reduce((s, i) => s + Number(i.total), 0),
  };
}

export async function openInvoices({ supabase, ws }: Ctx) {
  const { data } = await supabase
    .from("invoices")
    .select("id, number, total, paid, due_on, issued_on, contact:contacts(id, first_name, last_name)")
    .eq("workspace_id", ws.id)
    .neq("kind", "estimate")
    .eq("status", "open")
    .order("due_on", { ascending: true, nullsFirst: false });
  return data ?? [];
}

export async function recentMessages({ supabase, ws }: Ctx, limit = 6) {
  const { data } = await supabase
    .from("messages")
    .select("id, direction, body, by_aide, created_at, contact:contacts(id, first_name, last_name)")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []).reverse();
}

/** The next day the business opens, looking up to a week ahead. */
export function nextOpenDay(hours: unknown, from: string) {
  const list = Array.isArray(hours) ? hours : [];
  for (let n = 1; n <= 7; n++) {
    const d = addDays(from, n);
    if (list[weekday(d)]) return d;
  }
  return addDays(from, 1);
}

export const isOpen = (hours: unknown, ymd: string) => Boolean(Array.isArray(hours) && hours[weekday(ymd)]);

export async function todaysAppointments({ supabase, ws, today }: Ctx, day = today) {
  const { start, end } = dayBounds(day, ws.timezone);
  const [{ data: staff }, { data: appts }] = await Promise.all([
    supabase.from("staff").select("id, name, title, color").eq("workspace_id", ws.id).eq("bookable", true).eq("active", true).order("created_at"),
    supabase
      .from("appointments")
      .select("id, staff_id, starts_at, ends_at, status, title, price, source, contact:contacts(id, first_name, last_name), service:services(name)")
      .eq("workspace_id", ws.id)
      .gte("starts_at", start.toISOString())
      .lt("starts_at", end.toISOString())
      .order("starts_at"),
  ]);
  return { staff: staff ?? [], appts: appts ?? [] };
}
