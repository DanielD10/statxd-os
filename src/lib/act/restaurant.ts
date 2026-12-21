"use server";

import { done, maybe, maybeNumber, must, number, text } from "@/lib/actions";
import { money } from "@/lib/format";
import { run } from "@/lib/act/run";

/** The register: menu quantities in, a ticket on the rail out. */
export async function ringUp(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws, base }) => {
    const picks: { id: string; qty: number }[] = [];
    for (const [k, v] of fd.entries()) {
      const m = /^qty:(.+)$/.exec(k);
      const n = Number(v);
      if (m && n > 0) picks.push({ id: m[1], qty: Math.min(n, 99) });
    }
    if (!picks.length) throw new Error("Tap at least one item.");
    const menu = must(await supabase.from("menu_items").select("id, name, price").in("id", picks.map((p) => p.id)));
    const order = must(
      await supabase
        .from("orders")
        .insert({
          workspace_id: ws.id,
          customer_name: text(fd, "customer_name") || "Walk-up",
          contact_id: maybe(fd, "contact_id"),
          channel: (text(fd, "channel") || "counter") as "counter",
          paid: fd.get("paid") === "on",
          notes: text(fd, "notes"),
        })
        .select("id, number")
        .single(),
    );
    must(
      await supabase.from("order_lines").insert(
        picks.map((p) => {
          const m = menu.find((x) => x.id === p.id)!;
          return { workspace_id: ws.id, order_id: order.id, menu_item_id: m.id, name: m.name, qty: p.qty, unit_price: m.price };
        }),
      ),
    );
    const total = must(await supabase.from("orders").select("total").eq("id", order.id).single()).total;
    return done(`Order #${order.number} is on the rail, ${money(total)}.`, `${base}/orders`);
  });
}

const SAID: Record<string, string> = { preparing: "Started.", ready: "Ready for pickup.", completed: "Picked up.", cancelled: "Cancelled." };

export async function moveOrder(slug: string, id: string, status: "preparing" | "ready" | "completed" | "cancelled") {
  return run(slug, async ({ supabase }) => {
    const patch: { status: typeof status; paid?: boolean } = { status };
    if (status === "completed") patch.paid = true;
    must(await supabase.from("orders").update(patch).eq("id", id));
    return SAID[status];
  });
}

export async function addMenuItem(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws }) => {
    must(
      await supabase.from("menu_items").insert({
        workspace_id: ws.id,
        name: text(fd, "name"),
        category: text(fd, "category"),
        price: number(fd, "price"),
        station: (text(fd, "station") || "kitchen") as "kitchen",
      }),
    );
    return `Added ${text(fd, "name")} to the menu.`;
  });
}

export async function saveMenuItem(slug: string, id: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("menu_items").update({ price: number(fd, "price"), active: fd.get("active") === "on" }).eq("id", id));
    return "Saved.";
  });
}

export async function addRecipeLine(slug: string, menuItemId: string, fd: FormData) {
  return run(slug, async ({ supabase, ws }) => {
    const q = maybeNumber(fd, "qty");
    if (!q || q <= 0) throw new Error("How much of it goes in one?");
    must(await supabase.from("recipe_lines").insert({ workspace_id: ws.id, menu_item_id: menuItemId, item_id: text(fd, "item_id"), qty: q }));
    return "Added to the recipe.";
  });
}

export async function removeRecipeLine(slug: string, id: string) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("recipe_lines").delete().eq("id", id));
    return "Removed from the recipe.";
  });
}
