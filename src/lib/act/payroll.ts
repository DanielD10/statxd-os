"use server";

import { done, maybe, must, text, type Result } from "@/lib/actions";
import type { Json } from "@/lib/database.types";
import { LEADS, run } from "@/lib/act/run";
import { canSeal, seal } from "@/lib/payroll/crypto";
import { routingOk } from "@/lib/payroll/nacha";

const money = (fd: FormData, k: string) => {
  const s = text(fd, k).replace(/[$,\s]/g, "");
  if (!s) return 0;
  const v = Number(s);
  if (!Number.isFinite(v) || v < 0) throw new Error(`Enter an amount for ${k.replace(/_/g, " ")}.`);
  return Math.round(v * 100) / 100;
};

const routing = (fd: FormData, k: string) => {
  const r = text(fd, k).replace(/\D/g, "");
  if (!r) return null;
  if (!routingOk(r)) throw new Error("That routing number doesn't check out. It's the 9 digits at the bottom left of a check.");
  return r;
};

/** A new account number, sealed; blank keeps what's on file. */
function account(fd: FormData, k: string): { enc: string; last4: string } | null {
  const a = text(fd, k).replace(/[\s-]/g, "");
  if (!a) return null;
  if (!/^\d{4,17}$/.test(a)) throw new Error("An account number is 4 to 17 digits.");
  return { enc: seal(a), last4: a.slice(-4) };
}

export async function startRun(slug: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const id = must(await supabase.rpc("pay_run_start", { p_ws: ws.id }));
      return done("Payroll figured from the time clock. Check it, then approve.", `${base}/payroll/${id}`);
    },
    LEADS,
  );
}

export async function startOffCycle(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const id = must(await supabase.rpc("pay_run_start", { p_ws: ws.id, p_kind: "off_cycle", p_pay_date: text(fd, "pay_date") || (null as unknown as string) }));
      return done("Off-cycle run started. Add the bonus or final pay to it.", `${base}/payroll/${id}`);
    },
    LEADS,
  );
}

const SAID: Record<string, string> = {
  add: "Added and figured again.",
  remove: "Taken off and figured again.",
  refresh: "Figured again from the time clock.",
  pay_date: "Pay date changed.",
  approve: "Approved. Stubs are ready, and the direct deposit file can be downloaded.",
  paid: "Marked paid.",
  void: "Voided.",
};

export async function runChange(slug: string, runId: string, kind: string, fd?: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      const data: Record<string, Json> = {};
      if (kind === "add" && fd) {
        const k = text(fd, "kind");
        data.staff_id = text(fd, "staff_id");
        data.kind = k;
        data.note = text(fd, "note");
        if (k === "hours") {
          const h = Number(text(fd, "amount"));
          if (!Number.isFinite(h) || h === 0) throw new Error("Enter the hours to add (or take off, with a minus).");
          data.hours = h;
        } else {
          data.amount = money(fd, "amount");
          if (!data.amount) throw new Error("Enter the amount.");
        }
        if (!data.staff_id) throw new Error("Pick who it's for.");
      }
      if (kind === "remove" && fd) data.item_id = text(fd, "item_id");
      if (kind === "pay_date" && fd) data.pay_date = text(fd, "pay_date");
      must(await supabase.rpc("pay_run_change", { p_run: runId, p_kind: kind, p_data: data }));
      return done(SAID[kind] ?? "Done.", kind === "void" ? `${base}/payroll` : undefined);
    },
    LEADS,
  );
}

export async function saveSettings(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const ein = text(fd, "ein").replace(/[^\d]/g, "");
      if (ein && ein.length !== 9) throw new Error("An EIN is 9 digits, like 74-1234567.");
      const rate = Number(text(fd, "suta_rate") || "2.7");
      if (!Number.isFinite(rate) || rate < 0 || rate > 10) throw new Error("Enter the TWC rate as a percent, like 2.7.");
      const bank = account(fd, "bank_account");
      const row = {
        workspace_id: ws.id,
        legal_name: text(fd, "legal_name"),
        ein: ein ? `${ein.slice(0, 2)}-${ein.slice(2)}` : null,
        address: text(fd, "address"),
        city: text(fd, "city"),
        state: (text(fd, "state") || "TX").toUpperCase().slice(0, 2),
        zip: text(fd, "zip"),
        twc_account: text(fd, "twc_account"),
        suta_rate: Math.round(rate * 100) / 10000,
        deposit_schedule: text(fd, "deposit_schedule") === "semiweekly" ? "semiweekly" : "monthly",
        frequency: (["weekly", "biweekly", "semimonthly", "monthly"].includes(text(fd, "frequency")) ? text(fd, "frequency") : "biweekly") as string,
        period_anchor: maybe(fd, "period_anchor"),
        pay_delay: Math.max(0, Math.min(14, Number(text(fd, "pay_delay") || "4"))),
        bank_name: text(fd, "bank_name"),
        bank_routing: routing(fd, "bank_routing"),
        bank_type: text(fd, "bank_type") === "savings" ? "savings" : "checking",
        ach_company_id: text(fd, "ach_company_id"),
        ach_balanced: fd.get("ach_balanced") === "on",
        ...(bank ? { bank_account_enc: bank.enc, bank_account_last4: bank.last4 } : {}),
      };
      must(await supabase.from("payroll_settings").upsert(row));
      return "Saved.";
    },
    LEADS,
  );
}

/** Put someone on payroll, with what's on file for them so far. */
export async function enroll(slug: string, staffId: string, kind: "w2" | "1099"): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const { data: s } = await supabase.from("staff").select("name").eq("id", staffId).single();
      must(await supabase.from("employees").insert({ staff_id: staffId, workspace_id: ws.id, kind, legal_name: s?.name ?? "", hire_date: null }));
      return kind === "w2" ? `${s?.name} is on payroll. Add their W-4 next.` : `${s?.name} is on payroll as a contractor.`;
    },
    LEADS,
  );
}

export async function saveEmployee(slug: string, staffId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const ssn = text(fd, "ssn").replace(/\D/g, "");
      if (ssn && ssn.length !== 9) throw new Error("A Social Security number (or a contractor's tax ID) is 9 digits.");
      if ((ssn || text(fd, "bank_account")) && !canSeal()) throw new Error("SSNs and bank accounts can't be saved until PAYROLL_ENCRYPTION_KEY is set on the server.");
      const bank = account(fd, "bank_account");
      const method = text(fd, "pay_method") === "direct_deposit" ? "direct_deposit" : "check";
      const r = routing(fd, "bank_routing");
      if (method === "direct_deposit") {
        const { data: now } = await supabase.from("employees").select("bank_account_last4, bank_routing").eq("staff_id", staffId).single();
        if (!(r ?? now?.bank_routing) || !(bank ?? now?.bank_account_last4)) throw new Error("Direct deposit needs their routing and account numbers.");
      }
      const status = text(fd, "filing_status");
      must(
        await supabase
          .from("employees")
          .update({
            kind: text(fd, "kind") === "1099" ? "1099" : "w2",
            legal_name: text(fd, "legal_name"),
            hire_date: maybe(fd, "hire_date"),
            end_date: maybe(fd, "end_date"),
            exempt: fd.get("exempt") === "on",
            w4_on_file: fd.get("w4_on_file") === "on",
            filing_status: (["single", "married", "head"].includes(status) ? status : "single") as string,
            step2: fd.get("step2") === "on",
            credits: money(fd, "credits"),
            other_income: money(fd, "other_income"),
            deductions: money(fd, "deductions"),
            extra_withholding: money(fd, "extra_withholding"),
            no_fit: fd.get("no_fit") === "on",
            address: text(fd, "address"),
            city: text(fd, "city"),
            state: (text(fd, "state") || "TX").toUpperCase().slice(0, 2),
            zip: text(fd, "zip"),
            pay_method: method,
            bank_type: text(fd, "bank_type") === "savings" ? "savings" : "checking",
            tip_code: text(fd, "tip_code"),
            ...(r ? { bank_routing: r } : {}),
            ...(ssn ? { ssn_enc: seal(ssn), ssn_last4: ssn.slice(-4) } : {}),
            ...(bank ? { bank_account_enc: bank.enc, bank_account_last4: bank.last4 } : {}),
          })
          .eq("staff_id", staffId),
      );
      return "Saved.";
    },
    LEADS,
  );
}

const DEDUCTION = ["401k", "roth_401k", "section125", "hsa", "garnishment", "loan", "other"] as const;

export async function addDeduction(slug: string, staffId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const kind = text(fd, "kind") as (typeof DEDUCTION)[number];
      if (!DEDUCTION.includes(kind)) throw new Error("Pick what kind of deduction it is.");
      const amount = money(fd, "amount");
      const percent = Number(text(fd, "percent") || "0");
      if (!amount && !(percent > 0)) throw new Error("Enter an amount per check, or a percent of pay.");
      must(await supabase.from("payroll_deductions").insert({ workspace_id: ws.id, staff_id: staffId, kind, label: text(fd, "label"), amount, percent }));
      return "Added. It comes out of the next run.";
    },
    LEADS,
  );
}

export async function removeDeduction(slug: string, id: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.from("payroll_deductions").update({ active: false }).eq("id", id));
      return "Stopped. It won't come out of future runs.";
    },
    LEADS,
  );
}
