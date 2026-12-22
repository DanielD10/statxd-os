import "server-only";
import type { Earning } from "@/lib/payroll/types";

/**
 * Check (checkhq.com): payroll taxes deposited and filed, and people paid by
 * direct deposit, for each business that finishes Check's setup. StatXD
 * keeps one platform key; each business is a company under it.
 */
export const checkReady = () => Boolean(process.env.CHECK_API_KEY);
const base = () => (process.env.CHECK_ENV === "production" ? "https://api.checkhq.com" : "https://sandbox.checkhq.com");

export class CheckError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function check<T = Record<string, unknown>>(path: string, body?: unknown, opts: { method?: "GET" | "POST" | "PATCH"; fetcher?: typeof fetch } = {}): Promise<T> {
  const key = process.env.CHECK_API_KEY;
  if (!key) throw new Error("Tax filing isn't switched on: CHECK_API_KEY isn't set on the server.");
  const r = await (opts.fetcher ?? fetch)(`${base()}/${path}`, {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!r.ok) {
    const e = (data ?? {}) as { error?: { message?: string; input_errors?: { message?: string; field_path?: string[] }[] } };
    const detail = e.error?.input_errors?.map((x) => x.message).filter(Boolean).join(" ");
    throw new CheckError([e.error?.message, detail].filter(Boolean).join(" ") || `Check said no (${r.status}).`, r.status);
  }
  return data as T;
}

/** "4800 Fredericksburg Rd, Suite 210" plus city, state and ZIP, as Check wants an address. */
export const address = (a: { address: string; city: string; state: string; zip: string }) => ({
  line1: a.address.trim(),
  city: a.city.trim(),
  state: a.state.trim().toUpperCase(),
  postal_code: a.zip.trim(),
  country: "US",
});

type CheckEarning = { type: string; amount: string; hours?: number; workplace: string; description?: string };
export type CheckItem = { employee: string; earnings: CheckEarning[]; reimbursements: { amount: string; description: string }[] };

const amt = (n: number) => (Math.round(Number(n) * 100) / 100).toFixed(2);

/**
 * A StatXD stub's earnings in Check's terms. Check figures the taxes itself
 * from these, so each kind of pay goes as the kind Check taxes it as.
 */
export function toCheckItem(employee: string, workplace: string, earnings: Earning[]): CheckItem {
  const out: CheckEarning[] = [];
  const reimbursements: CheckItem["reimbursements"] = [];
  for (const e of earnings) {
    const amount = Number(e.amount);
    if (!(amount > 0)) continue;
    switch (e.kind) {
      case "regular":
        out.push({ type: "hourly", amount: amt(amount), hours: Number(e.hours ?? 0), workplace });
        break;
      case "overtime":
        out.push({ type: "overtime", amount: amt(amount), hours: Number(e.hours ?? 0), workplace });
        break;
      case "salary":
        out.push({ type: "salaried", amount: amt(amount), workplace });
        break;
      case "commission":
        out.push({ type: "commission", amount: amt(amount), workplace });
        break;
      case "tips":
        // Cash the employee already has: taxed, not paid again.
        out.push({ type: "cash_tips", amount: amt(amount), workplace });
        break;
      case "reimbursement":
        reimbursements.push({ amount: amt(amount), description: e.label.slice(0, 100) });
        break;
      default:
        // A bonus, or other one-off pay: supplemental wages.
        out.push({ type: "bonus", amount: amt(amount), workplace, description: e.label.slice(0, 100) });
    }
  }
  return { employee, earnings: out, reimbursements };
}

export type CheckPayroll = {
  id: string;
  status: string;
  payday: string;
  totals?: {
    employee_gross?: string;
    employee_taxes?: string;
    employee_net?: string;
    contractor_gross?: string;
    contractor_net?: string;
    company_taxes?: string;
    liability?: string;
    cash_requirement?: string;
  } | null;
};

/** What Check figured, for the run page: its taxes and net pay are the ones paid. */
export function checkTotals(p: CheckPayroll) {
  const t = p.totals ?? {};
  const n = (v?: string) => (v == null ? null : Number(v));
  const sum = (a: number | null, b: number | null) => (a == null && b == null ? null : Math.round(((a ?? 0) + (b ?? 0)) * 100) / 100);
  return {
    gross: sum(n(t.employee_gross), n(t.contractor_gross)),
    employee_taxes: n(t.employee_taxes),
    employer_taxes: n(t.company_taxes),
    net: sum(n(t.employee_net), n(t.contractor_net)),
    cash: n(t.cash_requirement ?? t.liability),
  };
}
