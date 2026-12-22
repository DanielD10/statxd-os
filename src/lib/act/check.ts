"use server";

import { must, type Result } from "@/lib/actions";
import { address, check, checkReady, checkTotals, toCheckItem, type CheckPayroll } from "@/lib/check";
import { money } from "@/lib/format";
import type { Earning } from "@/lib/payroll/types";
import type { Ctx } from "@/lib/workspace";
import { run } from "./run";

const LEADS = ["owner", "manager"] as const;

function ready(ctx: Ctx) {
  if (ctx.ws.is_demo) throw new Error("The demo doesn't file taxes. A real business sets this up once and Check takes it from there.");
  if (!checkReady()) throw new Error("Tax filing switches on once StatXD connects its payroll partner, Check.");
}

async function settings(ctx: Ctx) {
  const { data: s } = await ctx.supabase.from("payroll_settings").select("*").eq("workspace_id", ctx.ws.id).maybeSingle();
  return s;
}

const link = (label: string, url: string): Result => ({ ok: "Open the link to finish with Check. It asks for the bank, the tax IDs and the signature to file.", links: [{ label, url }], at: Date.now() });

/** The owner signs the business up: a company and workplace in Check, then Check's own setup page. */
export async function connectCheck(slug: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      ready(ctx);
      const s = await settings(ctx);
      if (!s?.legal_name || !s.address || !s.city || !s.zip) throw new Error("Fill in the business's legal name and address above, and save, first.");
      let company = s.check_company;
      let workplace = s.check_workplace;
      if (!company) {
        const c = await check<{ id: string }>("companies", { legal_name: s.legal_name, trade_name: ctx.ws.name, address: address(s), metadata: { statxd_workspace: ctx.ws.id } });
        company = c.id;
      }
      if (!workplace) {
        const w = await check<{ id: string }>("workplaces", { company, name: ctx.ws.name.slice(0, 80), address: address(s) });
        workplace = w.id;
      }
      must(await ctx.supabase.rpc("check_connect", { p_ws: ctx.ws.id, p_company: company, p_workplace: workplace }));
      const o = await check<{ url: string }>(`companies/${company}/onboard`, { signer_name: ctx.myName || "Owner", signer_title: "Owner", email: ctx.user.email });
      return link("Set up tax filing with Check", o.url);
    },
    ["owner"],
  );
}

export async function checkSetupLink(slug: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      ready(ctx);
      const s = await settings(ctx);
      if (!s?.check_company) throw new Error("Start the setup first.");
      const o = await check<{ url: string }>(`companies/${s.check_company}/onboard`, { signer_name: ctx.myName || "Owner", signer_title: "Owner", email: ctx.user.email });
      return link("Continue with Check", o.url);
    },
    ["owner"],
  );
}

type Onboard = { onboard?: { status?: string; remaining_steps?: string[] } };

/** Asks Check where the business and each person stand. */
export async function refreshCheck(slug: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      ready(ctx);
      const s = await settings(ctx);
      if (!s?.check_company) throw new Error("Start the setup first.");
      const c = await check<Onboard>(`companies/${s.check_company}`);
      must(await ctx.supabase.rpc("check_company_status", { p_ws: ctx.ws.id, p_onboard: c.onboard?.status ?? "blocking", p_steps: c.onboard?.remaining_steps ?? [] }));
      const { data: people } = await ctx.supabase.from("employees").select("staff_id, check_employee").eq("workspace_id", ctx.ws.id).not("check_employee", "is", null);
      for (const p of people ?? []) {
        const path = p.check_employee!.startsWith("ctr_") ? "contractors" : "employees";
        const e = await check<Onboard>(`${path}/${p.check_employee}`).catch(() => null);
        if (e?.onboard?.status) await ctx.supabase.rpc("check_employee_set", { p_ws: ctx.ws.id, p_staff: p.staff_id, p_check: p.check_employee!, p_onboard: e.onboard.status });
      }
      const ok = c.onboard?.status === "completed" || c.onboard?.status === "needs_attention";
      return ok ? "Check is ready: approved runs can go to it." : `Check still needs: ${(c.onboard?.remaining_steps ?? []).map((x) => x.replace(/_/g, " ")).join(", ") || "the setup finished"}.`;
    },
    [...LEADS],
  );
}

/** Puts someone on the business's payroll in Check, and makes the link where they enter their SSN, W-4 and bank. */
export async function addToCheck(slug: string, staffId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      ready(ctx);
      const s = await settings(ctx);
      if (!s?.check_company || !s.check_workplace) throw new Error("Set up tax filing first.");
      const { data: e } = await ctx.supabase.from("employees").select("*, staff(name)").eq("workspace_id", ctx.ws.id).eq("staff_id", staffId).single();
      if (!e) throw new Error("Add them to payroll first.");
      const name = (e.legal_name || e.staff?.name || "").trim();
      const [first, ...rest] = name.split(/\s+/);
      if (!first || !rest.length) throw new Error("Put their full legal name on their payroll record first.");
      let id = e.check_employee;
      const contractor = e.kind === "1099";
      if (!id) {
        const residence = e.address && e.city && e.zip ? { residence: address(e) } : {};
        const made = contractor
          ? await check<{ id: string }>("contractors", { company: s.check_company, first_name: first, last_name: rest.join(" "), type: "individual", ...(e.address ? { address: address(e) } : {}) })
          : await check<{ id: string }>("employees", {
              company: s.check_company,
              first_name: first,
              last_name: rest.join(" "),
              workplaces: [s.check_workplace],
              primary_workplace: s.check_workplace,
              ...(e.hire_date ? { start_date: e.hire_date } : {}),
              ...residence,
            });
        id = made.id;
        must(await ctx.supabase.rpc("check_employee_set", { p_ws: ctx.ws.id, p_staff: staffId, p_check: id, p_onboard: "blocking" }));
      }
      const o = await check<{ url: string }>(`${contractor ? "contractors" : "employees"}/${id}/onboard`, {});
      return {
        ok: `${first} is on the payroll in Check. Send them this link: they enter their SSN, ${contractor ? "W-9" : "W-4"} and bank there, never in StatXD.`,
        links: [{ label: `${first}'s setup link`, url: o.url }],
        at: Date.now(),
      };
    },
    [...LEADS],
  );
}

type Stub = { staff_id: string; kind: string; earnings: Earning[]; gross: number; net: number };

/** An approved run goes to Check: Check figures the taxes, takes the money and pays everyone on payday. */
export async function sendRunToCheck(slug: string, runId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      ready(ctx);
      const s = await settings(ctx);
      if (!s?.check_company || !s.check_workplace) throw new Error("Set up tax filing first.");
      if (s.check_status !== "ready") throw new Error("Check isn't ready yet. Finish its setup, then check again.");
      const { data: r } = await ctx.supabase.from("pay_runs").select("*").eq("id", runId).eq("workspace_id", ctx.ws.id).single();
      if (!r) throw new Error("That run wasn't found.");
      if (r.status !== "approved") throw new Error("Approve the run first.");
      if (r.check_status && r.check_status !== "draft" && r.check_status !== "failed") throw new Error("This run is already with Check.");
      const [{ data: stubs }, { data: people }] = await Promise.all([
        ctx.supabase.from("pay_stubs").select("staff_id, kind, earnings, gross, net").eq("run_id", runId),
        ctx.supabase.from("employees").select("staff_id, check_employee, check_onboard, staff(name)").eq("workspace_id", ctx.ws.id),
      ]);
      const who = new Map((people ?? []).map((p) => [p.staff_id, p]));
      const paid = ((stubs ?? []) as unknown as Stub[]).filter((x) => Number(x.gross) > 0);
      const missing = paid.filter((x) => !who.get(x.staff_id)?.check_employee).map((x) => who.get(x.staff_id)?.staff?.name ?? "Someone");
      if (missing.length) throw new Error(`Add ${missing.join(", ")} to Check first, on payroll setup.`);
      const blocked = paid.filter((x) => who.get(x.staff_id)?.check_onboard === "blocking").map((x) => who.get(x.staff_id)?.staff?.name ?? "Someone");
      if (blocked.length) throw new Error(`${blocked.join(", ")} still ${blocked.length === 1 ? "has" : "have"} to finish their setup link in Check.`);

      let payroll = r.check_payroll;
      if (!payroll) {
        const p = await check<CheckPayroll>("payrolls?include_items=true&include_contractor_payments=true", {
          company: s.check_company,
          period_start: r.period_start,
          period_end: r.period_end,
          payday: r.pay_date,
          type: r.kind === "off_cycle" ? "off_cycle" : "regular",
          metadata: { statxd_run: r.id },
          items: paid.filter((x) => x.kind !== "1099").map((x) => toCheckItem(who.get(x.staff_id)!.check_employee!, s.check_workplace!, x.earnings)),
          contractor_payments: paid
            .filter((x) => x.kind === "1099")
            .map((x) => ({ contractor: who.get(x.staff_id)!.check_employee!, amount: Number(x.gross).toFixed(2), payment_method: "direct_deposit" })),
        });
        payroll = p.id;
        must(await ctx.supabase.rpc("check_run_set", { p_run: r.id, p_payroll: payroll, p_status: "draft", p_totals: null as never, p_error: "" }));
      }
      try {
        const preview = await check<CheckPayroll>(`payrolls/${payroll}/preview`);
        const totals = checkTotals(preview);
        await check(`payrolls/${payroll}/approve`, {});
        must(await ctx.supabase.rpc("check_run_set", { p_run: r.id, p_payroll: payroll, p_status: "pending", p_totals: totals as never, p_error: "" }));
        const ours = Number(r.net);
        const diff = totals.net != null ? Math.abs(totals.net - ours) : 0;
        return `Sent to Check. It takes ${money(totals.cash ?? 0)} from the bank and pays ${money(totals.net ?? ours)} in net pay on payday${diff >= 0.01 ? ` (StatXD figured ${money(ours)}; Check's taxes are the ones paid)` : ""}.`;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Check said no.";
        await ctx.supabase.rpc("check_run_set", { p_run: r.id, p_payroll: payroll, p_status: "draft", p_totals: null as never, p_error: msg });
        throw new Error(`Check didn't take it: ${msg}`);
      }
    },
    [...LEADS],
  );
}

export async function refreshRunFromCheck(slug: string, runId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      ready(ctx);
      const { data: r } = await ctx.supabase.from("pay_runs").select("id, check_payroll").eq("id", runId).eq("workspace_id", ctx.ws.id).single();
      if (!r?.check_payroll) throw new Error("This run hasn't gone to Check.");
      const p = await check<CheckPayroll>(`payrolls/${r.check_payroll}`);
      must(await ctx.supabase.rpc("check_run_set", { p_run: r.id, p_payroll: r.check_payroll, p_status: p.status, p_totals: null as never, p_error: "" }));
      return `Check says: ${p.status.replace(/_/g, " ")}.`;
    },
    [...LEADS],
  );
}
