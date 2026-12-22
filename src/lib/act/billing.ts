"use server";

import { done, maybe, maybeNumber, must, number, text } from "@/lib/actions";
import { money } from "@/lib/format";
import { MONEY, run } from "@/lib/act/run";

type Kind = "invoice" | "sale" | "estimate";
type LineKind = "service" | "item" | "labor" | "material" | "fee" | "membership";

export async function newInvoice(slug: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const kind = (["invoice", "estimate", "sale"].includes(text(fd, "kind")) ? text(fd, "kind") : "invoice") as Kind;
      const inv = must(
        await supabase
          .from("invoices")
          .insert({
            workspace_id: ws.id,
            kind,
            contact_id: maybe(fd, "contact_id"),
            job_id: maybe(fd, "job_id"),
            status: "open",
            tax_rate: ws.tax_rate,
            due_on: maybe(fd, "due_on"),
            notes: text(fd, "notes"),
          })
          .select("id")
          .single(),
      );
      return done(kind === "estimate" ? "Estimate started. Add the lines." : "Invoice started. Add the lines.", `${base}/billing/${inv.id}`);
    },
    MONEY,
  );
}

export async function addLine(slug: string, invoiceId: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const itemId = maybe(fd, "item_id");
      let description = text(fd, "description");
      let price = maybeNumber(fd, "unit_price");
      let kind = (text(fd, "kind") || "service") as LineKind;
      if (itemId) {
        const item = must(await supabase.from("items").select("name, price, cost").eq("id", itemId).single());
        description ||= item.name;
        price ??= Number(item.price ?? item.cost);
        if (kind === "service") kind = "item";
      }
      if (!description) throw new Error("Describe the line, or pick something from inventory.");
      const q = number(fd, "qty") || 1;
      must(
        await supabase.from("invoice_lines").insert({
          workspace_id: ws.id,
          invoice_id: invoiceId,
          kind,
          description,
          qty: q,
          unit_price: price ?? 0,
          taxable: fd.get("taxable") === "on",
          item_id: itemId,
        }),
      );
      return `Added ${description}.`;
    },
    MONEY,
  );
}

export async function removeLine(slug: string, lineId: string) {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.from("invoice_lines").delete().eq("id", lineId));
      return "Removed.";
    },
    MONEY,
  );
}

export async function recordPayment(slug: string, invoiceId: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const amount = number(fd, "amount");
      if (amount <= 0) throw new Error("Enter the amount paid.");
      const method = (text(fd, "method") || "card") as "card" | "cash" | "check" | "insurance" | "other";
      must(await supabase.from("payments").insert({ workspace_id: ws.id, invoice_id: invoiceId, amount, method }));
      return `Recorded ${money(amount)} by ${method}.`;
    },
    MONEY,
  );
}

export async function setInvoiceStatus(slug: string, id: string, status: "void" | "open" | "declined") {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.from("invoices").update({ status }).eq("id", id));
      return status === "void" ? "Voided." : status === "declined" ? "Marked as declined." : "Reopened.";
    },
    MONEY,
  );
}

export async function acceptEstimate(slug: string, id: string) {
  return run(
    slug,
    async ({ supabase, base }) => {
      const { count } = await supabase.from("payment_milestones").select("id", { count: "exact", head: true }).eq("estimate_id", id);
      const inv = must(await supabase.rpc("invoice_from_estimate", { p_estimate: id }));
      if (count) {
        // Paid in parts: what's due at signing is billed now, the rest from the job as the work gets there.
        if (inv) return done("Accepted. The part due at signing is billed: here's that invoice.", `${base}/billing/${inv}`);
        const { data: est } = await supabase.from("invoices").select("job_id").eq("id", id).single();
        return done("Accepted. Bill each part from the job as the work gets there.", est?.job_id ? `${base}/jobs/${est.job_id}#contract` : `${base}/billing/${id}`);
      }
      return done("Accepted. Here's the invoice.", `${base}/billing/${inv}`);
    },
    MONEY,
  );
}

/** The register: a few items off the shelf, paid on the spot. Stock comes off when it's paid. */
export async function quickSale(slug: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const picks = fd
        .getAll("item_id")
        .map((v, i) => ({ id: String(v), qty: Number(fd.getAll("qty")[i] ?? 0) }))
        .filter((p) => p.id && p.qty > 0);
      if (!picks.length) throw new Error("Add at least one item.");
      const items = must(await supabase.from("items").select("id, name, price").in("id", picks.map((p) => p.id)));
      const inv = must(
        await supabase
          .from("invoices")
          .insert({ workspace_id: ws.id, kind: "sale", contact_id: maybe(fd, "contact_id"), status: "open", tax_rate: ws.tax_rate, due_on: null })
          .select("id")
          .single(),
      );
      must(
        await supabase.from("invoice_lines").insert(
          picks.map((p) => {
            const it = items.find((i) => i.id === p.id)!;
            return { workspace_id: ws.id, invoice_id: inv.id, kind: "item" as const, description: it.name, qty: p.qty, unit_price: Number(it.price ?? 0), taxable: true, item_id: it.id };
          }),
        ),
      );
      const total = must(await supabase.from("invoices").select("total").eq("id", inv.id).single()).total;
      const method = (text(fd, "method") || "card") as "card" | "cash";
      must(await supabase.from("payments").insert({ workspace_id: ws.id, invoice_id: inv.id, amount: total, method }));
      return done(`Sold for ${money(total)}.`, `${base}/billing/${inv.id}`);
    },
    MONEY,
  );
}
