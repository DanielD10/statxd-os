"use server";

import { must, number, text, type Result } from "@/lib/actions";
import { money } from "@/lib/format";
import { run } from "@/lib/act/run";
import type { Supabase } from "@/lib/supabase/server";

const nextRenewal = (from: string, period: string) => {
  if (period === "pack") return null;
  const [y, m, d] = from.split("-").map(Number);
  const t = period === "year" ? new Date(Date.UTC(y + 1, m - 1, d)) : new Date(Date.UTC(y, m, d));
  return t.toISOString().slice(0, 10);
};

/** A plan sold is an invoice too; paid now, it's marked paid. */
async function bill(supabase: Supabase, wsId: string, contactId: string, plan: { name: string; price: number }, paid: boolean) {
  const inv = must(await supabase.from("invoices").insert({ workspace_id: wsId, kind: "invoice", contact_id: contactId, status: "open", tax_rate: 0 }).select("id").single());
  must(await supabase.from("invoice_lines").insert({ workspace_id: wsId, invoice_id: inv.id, kind: "membership", description: plan.name, qty: 1, unit_price: plan.price }));
  if (paid && plan.price > 0) must(await supabase.from("payments").insert({ workspace_id: wsId, invoice_id: inv.id, amount: plan.price, method: "card" }));
}

export async function enroll(slug: string, contactId: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase, ws, today }) => {
    const plan = must(await supabase.from("membership_plans").select("*").eq("id", text(fd, "plan_id")).single());
    must(
      await supabase.from("memberships").insert({
        workspace_id: ws.id,
        contact_id: contactId,
        plan_id: plan.id,
        status: "active",
        started_on: today,
        renews_on: nextRenewal(today, plan.period),
        visits_left: plan.period === "pack" ? plan.visits : null,
      }),
    );
    await bill(supabase, ws.id, contactId, { name: plan.name, price: Number(plan.price) }, fd.get("paid") === "on");
    return `Started ${plan.name}, ${money(plan.price)}.`;
  });
}

export async function renew(slug: string, membershipId: string): Promise<Result> {
  return run(slug, async ({ supabase, ws, today }) => {
    const m = must(await supabase.from("memberships").select("*, plan:membership_plans(*)").eq("id", membershipId).single());
    if (!m.plan) throw new Error("That plan no longer exists.");
    const from = m.renews_on && m.renews_on > today ? m.renews_on : today;
    must(
      await supabase
        .from("memberships")
        .update(m.plan.period === "pack" ? { visits_left: (m.visits_left ?? 0) + (m.plan.visits ?? 0), status: "active" } : { renews_on: nextRenewal(from, m.plan.period), status: "active" })
        .eq("id", membershipId),
    );
    await bill(supabase, ws.id, m.contact_id, { name: `${m.plan.name} renewal`, price: Number(m.plan.price) }, true);
    return `Renewed and charged ${money(m.plan.price)}.`;
  });
}

export async function setMembership(slug: string, membershipId: string, status: "paused" | "cancelled" | "active"): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("memberships").update({ status }).eq("id", membershipId));
    return status === "active" ? "Back on." : status === "paused" ? "Paused." : "Cancelled.";
  });
}

export async function checkIn(slug: string, contactId: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    const r = must(await supabase.rpc("check_in", { p_contact: contactId })) as { ok: boolean; reason?: string; plan?: string; visits_left?: number | null };
    if (!r.ok) throw new Error(r.reason ?? "Can't check in.");
    return `Checked in on the ${r.plan}${r.visits_left != null ? `, ${r.visits_left} visits left` : ""}.`;
  });
}

export async function addPlan(slug: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    const period = (text(fd, "period") || "month") as "month" | "year" | "pack";
    must(
      await supabase.from("membership_plans").insert({
        workspace_id: ws.id,
        name: text(fd, "name"),
        price: number(fd, "price"),
        period,
        visits: period === "pack" ? number(fd, "visits") : null,
        service_ids: fd.getAll("service").map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)),
      }),
    );
    return "Plan added.";
  });
}

export async function dropIn(slug: string, contactId: string): Promise<Result> {
  return run(slug, async ({ supabase, ws, today }) => {
    let plan = (await supabase.from("membership_plans").select("*").eq("workspace_id", ws.id).eq("name", "Drop-in").maybeSingle()).data;
    if (!plan) plan = must(await supabase.from("membership_plans").insert({ workspace_id: ws.id, name: "Drop-in", price: 15, period: "pack", visits: 1, active: false }).select("*").single());
    const pass = must(
      await supabase.from("memberships").insert({ workspace_id: ws.id, contact_id: contactId, plan_id: plan.id, status: "active", started_on: today, renews_on: null, visits_left: 1 }).select("id").single(),
    );
    await bill(supabase, ws.id, contactId, { name: "Drop-in visit", price: Number(plan.price) }, true);
    const r = must(await supabase.rpc("check_in", { p_contact: contactId })) as { ok: boolean; reason?: string };
    if (!r.ok) throw new Error(r.reason ?? "Can't check in.");
    // A drop-in is used up the moment it's used.
    must(await supabase.from("memberships").update({ status: "cancelled" }).eq("id", pass.id));
    return `Sold a drop-in for ${money(plan.price)} and checked them in.`;
  });
}
