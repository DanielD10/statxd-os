"use server";

import { done, maybe, must, number, text, type Result } from "@/lib/actions";
import { run } from "@/lib/act/run";
import type { Role } from "@/lib/industry";

const BOOKS: Role[] = ["owner", "manager", "billing"];
const LEADS: Role[] = ["owner", "manager"];

const money2 = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (fd: FormData, k: string) => {
  const v = text(fd, k);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("Pick a date.");
  return v;
};
const amount = (fd: FormData, k: string) => {
  const v = number(fd, k);
  if (!(v > 0)) throw new Error("Enter an amount more than zero.");
  return money2(v);
};

/** Set the books up: the day they start and what the business had that day. */
export async function setupBooks(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const opening: Record<string, number> = {};
      for (const k of ["checking", "cash", "credit_card", "loans", "sales_tax"]) {
        const v = text(fd, k).replace(/[$,\s]/g, "");
        if (!v) continue;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new Error("Opening balances are amounts of zero or more.");
        if (n > 0) opening[k] = money2(n);
      }
      must(await supabase.rpc("books_setup", { p_ws: ws.id, p_start: day(fd, "start"), p_opening: opening }));
      return done("The books are set up. Everything since the start date has been posted.", `${base}/books`);
    },
    LEADS,
  );
}

export async function closeBooks(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const through = text(fd, "through") || null;
      must(await supabase.rpc("books_close", { p_ws: ws.id, p_through: through as string }));
      return through
        ? `Closed through ${new Date(`${through}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" })}. Changes to anything on or before then post on the first open day.`
        : "The books are open again.";
    },
    LEADS,
  );
}

export async function saveAccount(slug: string, id: string | null, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const code = text(fd, "code");
      if (code && !/^\d{3,6}$/.test(code)) throw new Error("An account number is 3 to 6 digits.");
      const name = text(fd, "name");
      if (!id && !name) throw new Error("Name the account.");
      const last4 = text(fd, "last4");
      if (last4 && !/^\d{4}$/.test(last4)) throw new Error("The last four digits are four numbers.");
      const data: Record<string, string | boolean> = { code, name, description: text(fd, "description").slice(0, 200), last4 };
      if (!id) data.detail = text(fd, "detail");
      if (fd.has("active")) data.active = fd.get("active") === "on";
      else if (id && fd.has("was_active")) data.active = false;
      const { data: saved, error } = await supabase.rpc("account_save", { p_ws: ws.id, p_data: data, p_id: id ?? undefined });
      if (error) throw error;
      return id ? done("Saved.") : done(`${name} added.`, `${base}/books/accounts/${saved}`);
    },
    BOOKS,
  );
}

export async function addExpense(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const amt = amount(fd, "amount");
      const supplier = maybe(fd, "supplier_id");
      must(
        await supabase.from("expenses").insert({
          workspace_id: ws.id,
          spent_on: day(fd, "spent_on"),
          payee: text(fd, "payee").slice(0, 120),
          supplier_id: supplier,
          account_id: text(fd, "account_id"),
          paid_from: text(fd, "paid_from"),
          amount: amt,
          memo: text(fd, "memo").slice(0, 300),
          job_id: maybe(fd, "job_id"),
        }),
      );
      return `${usd(amt)} recorded.`;
    },
    BOOKS,
  );
}

export async function deleteExpense(slug: string, id: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const gone = must(await supabase.from("expenses").delete().eq("id", id).eq("workspace_id", ws.id).select("id"));
      if (!gone.length) throw new Error("That expense wasn't found.");
      return "Deleted. The books took it back out.";
    },
    BOOKS,
  );
}

export type BillInput = { supplier_id: string | null; vendor: string; bill_date: string; due_on: string | null; ref: string; memo: string; lines: { account_id: string; description: string; amount: number }[] };

export async function addBill(slug: string, input: BillInput): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const lines = input.lines.filter((l) => l.account_id && Number(l.amount));
      if (!lines.length) throw new Error("Add at least one line with an account and an amount.");
      if (!input.vendor.trim() && !input.supplier_id) throw new Error("Who is the bill from?");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.bill_date)) throw new Error("Pick the bill's date.");
      let vendor = input.vendor.trim();
      if (input.supplier_id && !vendor) {
        const { data: s } = await supabase.from("suppliers").select("name").eq("id", input.supplier_id).maybeSingle();
        vendor = s?.name ?? "";
      }
      const bill = must(
        await supabase
          .from("bills")
          .insert({
            workspace_id: ws.id,
            supplier_id: input.supplier_id,
            vendor: vendor.slice(0, 120),
            bill_date: input.bill_date,
            due_on: input.due_on || null,
            ref: input.ref.slice(0, 60),
            memo: input.memo.slice(0, 300),
          })
          .select("id, number")
          .single(),
      );
      const { error } = await supabase
        .from("bill_lines")
        .insert(lines.map((l) => ({ workspace_id: ws.id, bill_id: bill.id, account_id: l.account_id, description: l.description.slice(0, 200), amount: money2(Number(l.amount)) })));
      if (error) {
        await supabase.from("bills").delete().eq("id", bill.id);
        throw error;
      }
      return `Bill ${bill.number} entered.`;
    },
    BOOKS,
  );
}

export async function payBill(slug: string, billId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const amt = amount(fd, "amount");
      const bill = must(await supabase.from("bills").select("total, paid, status, number").eq("id", billId).eq("workspace_id", ws.id).single());
      if (bill.status === "void") throw new Error("That bill was voided.");
      if (amt > Number(bill.total) - Number(bill.paid) + 0.001) throw new Error(`That's more than the ${usd(Number(bill.total) - Number(bill.paid))} left on the bill.`);
      must(
        await supabase.from("bill_payments").insert({
          workspace_id: ws.id,
          bill_id: billId,
          paid_on: day(fd, "paid_on"),
          amount: amt,
          paid_from: text(fd, "paid_from"),
          method: text(fd, "method") || "ach",
          ref: text(fd, "ref").slice(0, 60),
        }),
      );
      return `${usd(amt)} paid on bill ${bill.number}.`;
    },
    BOOKS,
  );
}

export async function voidBill(slug: string, billId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const b = must(await supabase.from("bills").select("paid").eq("id", billId).eq("workspace_id", ws.id).single());
      if (Number(b.paid) > 0) throw new Error("Remove its payments before voiding it.");
      must(await supabase.from("bills").update({ status: "void" }).eq("id", billId).eq("workspace_id", ws.id));
      return "Voided.";
    },
    BOOKS,
  );
}

export type JournalInput = { date: string; memo: string; lines: { account: string; debit: number; credit: number; memo: string }[] };

export async function saveJournal(slug: string, input: JournalInput, id?: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const lines = input.lines
        .map((l) => ({ account: l.account, debit: money2(Number(l.debit) || 0), credit: money2(Number(l.credit) || 0), memo: (l.memo ?? "").slice(0, 300) }))
        .filter((l) => l.account && (l.debit || l.credit));
      if (lines.some((l) => l.debit && l.credit)) throw new Error("Each line is a debit or a credit, not both.");
      const { data, error } = await supabase.rpc("journal_save", { p_ws: ws.id, p_date: input.date, p_memo: input.memo, p_lines: lines, p_id: id });
      if (error) throw error;
      return done(id ? "Entry saved." : "Entry posted.", `${base}/books/entries/${data}`);
    },
    BOOKS,
  );
}

export async function deleteJournal(slug: string, id: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      must(await supabase.rpc("journal_delete", { p_entry: id }));
      return done("Entry deleted.", `${base}/books`);
    },
    BOOKS,
  );
}

/** Lines from a bank download the browser already read. */
export async function bankImport(slug: string, accountId: string, lines: { date: string; description: string; amount: number; ref: string }[]): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      if (!Array.isArray(lines) || !lines.length) throw new Error("No lines to bring in.");
      if (lines.length > 5000) throw new Error("Bring in up to 5,000 lines at a time.");
      const clean = lines
        .filter((l) => /^\d{4}-\d{2}-\d{2}$/.test(l.date) && Number.isFinite(Number(l.amount)) && Number(l.amount) !== 0 && String(l.description ?? "").trim())
        .map((l) => ({ date: l.date, description: String(l.description).slice(0, 300), amount: money2(Number(l.amount)), ref: String(l.ref ?? "").slice(0, 120) }));
      const { data, error } = await supabase.rpc("bank_import", { p_ws: ws.id, p_account: accountId, p_lines: clean });
      if (error) throw error;
      const r = data as { added: number; duplicates: number; before_start: number };
      const bits = [`${r.added.toLocaleString()} new line${r.added === 1 ? "" : "s"} to look at`];
      if (r.duplicates) bits.push(`${r.duplicates.toLocaleString()} already here`);
      if (r.before_start) bits.push(`${r.before_start.toLocaleString()} from before the books started, left out`);
      return `${bits.join(", ")}.`;
    },
    BOOKS,
  );
}

export async function bankAction(slug: string, lineId: string, kind: "match" | "add" | "exclude" | "undo", data: Record<string, unknown> = {}): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("bank_action", { p_line: lineId, p_kind: kind, p_data: data as never }));
      return { match: "Matched.", add: "Added to the books.", exclude: "Excluded.", undo: "Undone; it's back to look at." }[kind];
    },
    BOOKS,
  );
}

export async function bankAccept(slug: string, accountId: string, rules: boolean): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const { data, error } = await supabase.rpc("bank_accept", { p_ws: ws.id, p_account: accountId, p_rules: rules });
      if (error) throw error;
      return data ? `${data} line${data === 1 ? "" : "s"} taken care of.` : "Nothing matched exactly.";
    },
    BOOKS,
  );
}

export async function reconcileFinish(slug: string, accountId: string, date: string, balance: number, cleared: string[]): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      must(await supabase.rpc("reconcile_finish", { p_ws: ws.id, p_account: accountId, p_date: date, p_balance: money2(balance), p_cleared: cleared }));
      return done("Reconciled. Those lines are locked to this statement now.", `${base}/books`);
    },
    BOOKS,
  );
}

export async function reconcileUndo(slug: string, recId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("reconcile_undo", { p_rec: recId }));
      return "That reconciliation is undone.";
    },
    LEADS,
  );
}
