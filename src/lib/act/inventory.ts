"use server";

import { done, maybe, maybeNumber, must, number, text } from "@/lib/actions";
import { plural, qty } from "@/lib/format";
import { run } from "@/lib/act/run";
import type { Supabase } from "@/lib/supabase/server";

export async function addItem(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws, base }) => {
    const price = maybeNumber(fd, "price");
    const row = must(
      await supabase
        .from("items")
        .insert({
          workspace_id: ws.id,
          name: text(fd, "name"),
          sku: text(fd, "sku"),
          category: text(fd, "category"),
          unit: text(fd, "unit") || "each",
          cost: maybeNumber(fd, "cost") ?? 0,
          price,
          sellable: price != null,
          reorder_point: maybeNumber(fd, "reorder_point") ?? 0,
          reorder_qty: maybeNumber(fd, "reorder_qty") ?? 0,
          supplier_id: maybe(fd, "supplier_id"),
          track_lots: fd.get("track_lots") === "on",
        })
        .select("id")
        .single(),
    );
    return done("Added. Receive some stock to put it on the shelf.", `${base}/inventory/${row.id}`);
  });
}

export async function saveItem(slug: string, id: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    const price = maybeNumber(fd, "price");
    must(
      await supabase
        .from("items")
        .update({
          name: text(fd, "name"),
          category: text(fd, "category"),
          unit: text(fd, "unit") || "each",
          cost: maybeNumber(fd, "cost") ?? 0,
          price,
          sellable: price != null,
          reorder_point: maybeNumber(fd, "reorder_point") ?? 0,
          reorder_qty: maybeNumber(fd, "reorder_qty") ?? 0,
          supplier_id: maybe(fd, "supplier_id"),
          active: fd.get("active") === "on",
        })
        .eq("id", id),
    );
    return "Saved.";
  });
}

export async function receive(slug: string, itemId: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    const n = number(fd, "qty");
    must(await supabase.rpc("receive_stock", { p_item: itemId, p_qty: n, p_lot: text(fd, "lot"), p_expires: maybe(fd, "expires") ?? undefined, p_cost: maybeNumber(fd, "cost") ?? undefined }));
    return `Received ${qty(n)}.`;
  });
}

export async function changeStock(slug: string, itemId: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    const reason = text(fd, "reason") as "use" | "waste" | "count";
    const n = number(fd, "qty");
    must(await supabase.rpc("change_stock", { p_item: itemId, p_reason: reason, p_qty: n, p_note: text(fd, "note") }));
    return reason === "count" ? `Counted: ${qty(n)} on hand.` : reason === "waste" ? `Wrote off ${qty(n)}.` : `Took ${qty(n)} off the shelf.`;
  });
}

export async function draftReorders(slug: string) {
  return run(slug, async ({ supabase, ws, base }) => {
    const n = must(await supabase.rpc("draft_reorders", { p_ws: ws.id }));
    if (!n) return "Nothing new to order. Everything low is already on an order.";
    return done(`Drafted ${plural(n, "purchase order")}, one per supplier. Check them and send.`, `${base}/inventory/orders`);
  });
}

export async function addSupplier(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws }) => {
    must(
      await supabase.from("suppliers").insert({
        workspace_id: ws.id,
        name: text(fd, "name"),
        contact: text(fd, "contact"),
        phone: maybe(fd, "phone")?.replace(/\D/g, "") || null,
        email: maybe(fd, "email"),
        lead_days: maybeNumber(fd, "lead_days") ?? 2,
      }),
    );
    return "Supplier added.";
  });
}

export async function newOrder(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws, base }) => {
    const po = must(await supabase.from("purchase_orders").insert({ workspace_id: ws.id, supplier_id: maybe(fd, "supplier_id"), notes: text(fd, "notes") }).select("id").single());
    return done("Order started. Add what you need.", `${base}/inventory/orders/${po.id}`);
  });
}

export async function addOrderLine(slug: string, poId: string, fd: FormData) {
  return run(slug, async ({ supabase, ws }) => {
    const item = must(await supabase.from("items").select("id, name, cost").eq("id", text(fd, "item_id")).single());
    must(
      await supabase.from("purchase_order_lines").insert({
        workspace_id: ws.id,
        po_id: poId,
        item_id: item.id,
        qty: number(fd, "qty"),
        unit_cost: maybeNumber(fd, "unit_cost") ?? Number(item.cost),
      }),
    );
    await retotal(supabase, poId);
    return `Added ${item.name}.`;
  });
}

export async function removeOrderLine(slug: string, poId: string, lineId: string) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("purchase_order_lines").delete().eq("id", lineId));
    await retotal(supabase, poId);
    return "Removed.";
  });
}

async function retotal(supabase: Supabase, poId: string) {
  const lines = must(await supabase.from("purchase_order_lines").select("qty, unit_cost").eq("po_id", poId));
  const total = lines.reduce((s, l) => s + Number(l.qty) * Number(l.unit_cost), 0);
  must(await supabase.from("purchase_orders").update({ total: Math.round(total * 100) / 100 }).eq("id", poId));
}

export async function setOrderStatus(slug: string, poId: string, status: "sent" | "cancelled" | "draft") {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("purchase_orders").update({ status, ordered_at: status === "sent" ? new Date().toISOString() : undefined }).eq("id", poId));
    return status === "sent" ? "Marked as sent." : status === "cancelled" ? "Cancelled." : "Back to draft.";
  });
}

/** Everything on the order goes on the shelf; lot-tracked lines take a lot number and expiry. */
export async function receiveOrder(slug: string, poId: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    const lots: Record<string, { lot: string; expires: string }> = {};
    for (const [k, v] of fd.entries()) {
      const m = /^(lot|expires):(.+)$/.exec(k);
      if (!m) continue;
      lots[m[2]] ??= { lot: "", expires: "" };
      lots[m[2]][m[1] as "lot" | "expires"] = String(v).trim();
    }
    must(await supabase.rpc("receive_po", { p_po: poId, p_lots: lots }));
    return "Received. It's all on the shelf.";
  });
}
