import { createHash } from "node:crypto";
import { sealWith, unsealWith } from "@/lib/payroll/crypto";
import type { Detail } from "@/lib/books";

/**
 * QuickBooks Online, spoken directly: OAuth 2.0 for the connection, the
 * accounting API for accounts and journal entries. Each day of the books goes
 * over as one journal entry of totals by account, so QuickBooks matches StatXD
 * to the cent without a single customer's or patient's name leaving.
 */

export const QBO_SCOPE = "com.intuit.quickbooks.accounting";
const AUTH_URL = "https://appcenter.intuit.com/connect/oauth2";
const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const MINOR = "75";

export type QboEnv = { clientId: string; clientSecret: string; sandbox: boolean; key: string };

export function qboEnv(): QboEnv | null {
  const clientId = process.env.QBO_CLIENT_ID ?? "";
  const clientSecret = process.env.QBO_CLIENT_SECRET ?? "";
  const key = process.env.QBO_TOKEN_KEY ?? "";
  if (!clientId || !clientSecret || key.length < 32) return null;
  return { clientId, clientSecret, sandbox: (process.env.QBO_ENV ?? "production") === "sandbox", key };
}

export const apiBase = (sandbox: boolean) => (sandbox ? "https://sandbox-quickbooks.api.intuit.com" : "https://quickbooks.api.intuit.com");

export function authorizeUrl(env: QboEnv, redirectUri: string, state: string): string {
  const u = new URL(AUTH_URL);
  u.searchParams.set("client_id", env.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", QBO_SCOPE);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  return u.toString();
}

export type Tokens = { access: string; refresh: string; expires_at: number; refresh_expires_at: number };

type Fetcher = typeof fetch;

async function tokenCall(env: QboEnv, body: Record<string, string>, fetcher: Fetcher): Promise<Tokens> {
  const res = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${env.clientId}:${env.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(body).toString(),
  });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; x_refresh_token_expires_in?: number; error?: string };
  if (!res.ok || !j.access_token || !j.refresh_token) {
    throw new Error(j.error === "invalid_grant" ? "QuickBooks needs to be connected again." : `QuickBooks didn't take the sign-in (${res.status}).`);
  }
  const now = Date.now();
  return { access: j.access_token, refresh: j.refresh_token, expires_at: now + (j.expires_in ?? 3600) * 1000, refresh_expires_at: now + (j.x_refresh_token_expires_in ?? 8640000) * 1000 };
}

export const exchangeCode = (env: QboEnv, code: string, redirectUri: string, fetcher: Fetcher = fetch) =>
  tokenCall(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri }, fetcher);

export const refreshTokens = (env: QboEnv, refresh: string, fetcher: Fetcher = fetch) => tokenCall(env, { grant_type: "refresh_token", refresh_token: refresh }, fetcher);

export async function revoke(env: QboEnv, token: string, fetcher: Fetcher = fetch): Promise<void> {
  await fetcher(REVOKE_URL, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${env.clientId}:${env.clientSecret}`).toString("base64")}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ token }),
  }).catch(() => undefined);
}

export const sealTokens = (env: QboEnv, t: Tokens) => sealWith(env.key, JSON.stringify(t));
export const unsealTokens = (env: QboEnv, sealed: string) => JSON.parse(unsealWith(env.key, sealed)) as Tokens;

/** The accounting API for one company. */
export function qboClient(realm: string, access: string, sandbox: boolean, fetcher: Fetcher = fetch) {
  const base = `${apiBase(sandbox)}/v3/company/${realm}`;
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const sep = path.includes("?") ? "&" : "?";
    const res = await fetcher(`${base}${path}${sep}minorversion=${MINOR}`, {
      method,
      headers: { authorization: `Bearer ${access}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = (await res.json().catch(() => ({}))) as T & { Fault?: { Error?: { Message?: string; Detail?: string }[] } };
    if (!res.ok || j.Fault) {
      const e = j.Fault?.Error?.[0];
      throw new Error(`QuickBooks said: ${e?.Detail || e?.Message || res.status}`);
    }
    return j;
  }
  return {
    company: () => call<{ CompanyInfo: { CompanyName: string } }>("GET", `/companyinfo/${realm}`),
    accounts: () => call<{ QueryResponse: { Account?: QboAccount[] } }>("GET", `/query?query=${encodeURIComponent("select * from Account maxresults 1000")}`),
    createAccount: (a: { Name: string; AccountType: string; AcctNum?: string; AccountSubType?: string }) => call<{ Account: QboAccount }>("POST", "/account", a),
    createEntry: (je: JournalEntry) => call<{ JournalEntry: { Id: string; SyncToken: string } }>("POST", "/journalentry", je),
    updateEntry: (je: JournalEntry & { Id: string; SyncToken: string }) => call<{ JournalEntry: { Id: string; SyncToken: string } }>("POST", "/journalentry", je),
    deleteEntry: (id: string, syncToken: string) => call<unknown>("POST", "/journalentry?operation=delete", { Id: id, SyncToken: syncToken }),
  };
}

export type QboAccount = { Id: string; Name: string; AccountType: string; Active: boolean; AcctNum?: string; Classification?: string };

/**
 * Where each kind of StatXD account goes in QuickBooks. Receivables and
 * payables go to ordinary current accounts: a QuickBooks journal entry can't
 * touch its own receivables account without naming a customer.
 */
export const QBO_TYPE: Record<Detail, string> = {
  bank: "Bank",
  cash: "Bank",
  clearing: "Other Current Asset",
  receivable: "Other Current Asset",
  inventory: "Other Current Asset",
  fixed_asset: "Fixed Asset",
  other_asset: "Other Asset",
  credit_card: "Credit Card",
  payable: "Other Current Liability",
  sales_tax: "Other Current Liability",
  payroll: "Other Current Liability",
  loan: "Long Term Liability",
  other_liability: "Other Current Liability",
  equity: "Equity",
  draws: "Equity",
  income: "Income",
  other_income: "Other Income",
  cogs: "Cost of Goods Sold",
  expense: "Expense",
  other_expense: "Other Expense",
};

/** QuickBooks' own name for an account StatXD is about to create there. */
export const qboName = (a: { name: string; detail: Detail }) => (a.detail === "receivable" ? "StatXD receivables" : a.detail === "payable" ? "StatXD payables" : a.name).slice(0, 100);

/** An existing QuickBooks account this one can post to: same name and the same kind. */
export function findMatch(a: { name: string; code: string; detail: Detail }, theirs: QboAccount[]): QboAccount | null {
  const name = qboName(a).toLowerCase();
  const type = QBO_TYPE[a.detail];
  return theirs.find((t) => t.Active && t.AccountType === type && (t.Name.toLowerCase() === name || (!!t.AcctNum && t.AcctNum === a.code))) ?? null;
}

export type JournalEntry = {
  TxnDate: string;
  DocNumber: string;
  PrivateNote: string;
  Line: { DetailType: "JournalEntryLineDetail"; Amount: number; Description: string; JournalEntryLineDetail: { PostingType: "Debit" | "Credit"; AccountRef: { value: string } } }[];
};

export type DayTotals = { day: string; lines: { account: string; net: number }[] };

/** One day of the books as a QuickBooks journal entry; null when the day nets to nothing. */
export function dayEntry(d: DayTotals, map: Map<string, { qbo_id: string; name: string }>): JournalEntry | null {
  const lines = d.lines
    .filter((l) => Math.round(Number(l.net) * 100) !== 0)
    .map((l) => {
      const m = map.get(l.account);
      if (!m) throw new Error("An account isn't matched to QuickBooks yet.");
      const amt = Math.round(Math.abs(Number(l.net)) * 100) / 100;
      return {
        DetailType: "JournalEntryLineDetail" as const,
        Amount: amt,
        Description: m.name.slice(0, 4000),
        JournalEntryLineDetail: { PostingType: (Number(l.net) > 0 ? "Debit" : "Credit") as "Debit" | "Credit", AccountRef: { value: m.qbo_id } },
      };
    });
  if (!lines.length) return null;
  const dr = lines.filter((l) => l.JournalEntryLineDetail.PostingType === "Debit").reduce((s, l) => s + l.Amount, 0);
  const cr = lines.filter((l) => l.JournalEntryLineDetail.PostingType === "Credit").reduce((s, l) => s + l.Amount, 0);
  if (Math.round((dr - cr) * 100) !== 0) throw new Error(`The books for ${d.day} don't balance.`);
  return { TxnDate: d.day, DocNumber: `SXD-${d.day.replace(/-/g, "")}`, PrivateNote: "Daily totals from StatXD. Change them in StatXD; the next send updates this entry.", Line: lines };
}

export const entryHash = (je: JournalEntry | null) => (je ? createHash("sha256").update(JSON.stringify(je.Line)).digest("hex").slice(0, 32) : "empty");

/** What has to happen in QuickBooks for each day: send it, change it, take it out, or nothing. */
export function plan(days: { day: string; hash: string }[], sent: { day: string; hash: string; qbo_id: string | null }[]) {
  const had = new Map(sent.map((s) => [s.day, s]));
  const out: { day: string; op: "create" | "update" | "delete" | "skip" }[] = [];
  const seen = new Set<string>();
  for (const d of days) {
    seen.add(d.day);
    const s = had.get(d.day);
    if (!s || !s.qbo_id) out.push({ day: d.day, op: d.hash === "empty" ? "skip" : "create" });
    else if (s.hash === d.hash) out.push({ day: d.day, op: "skip" });
    else out.push({ day: d.day, op: d.hash === "empty" ? "delete" : "update" });
  }
  for (const s of sent) if (!seen.has(s.day) && s.qbo_id) out.push({ day: s.day, op: "delete" });
  return out.sort((a, b) => a.day.localeCompare(b.day));
}
