import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { authorizeUrl, dayEntry, entryHash, exchangeCode, findMatch, plan, qboClient, sealTokens, unsealTokens, type QboEnv } from "@/lib/qbo";

const env: QboEnv = { clientId: "client-1", clientSecret: "secret-1", sandbox: true, key: "a-test-key-that-is-at-least-32-chars-long" };

describe("QuickBooks", () => {
  it("asks Intuit for accounting access and nothing else", () => {
    const u = new URL(authorizeUrl(env, "https://app.example.com/api/qbo/callback", "st4te"));
    expect(u.origin + u.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: "client-1",
      response_type: "code",
      scope: "com.intuit.quickbooks.accounting",
      redirect_uri: "https://app.example.com/api/qbo/callback",
      state: "st4te",
    });
  });

  it("trades the code for tokens with the app's own credentials, and seals them", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(String(_url)).toBe("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer");
      expect((init?.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("client-1:secret-1").toString("base64")}`);
      expect(String(init?.body)).toBe("grant_type=authorization_code&code=abc&redirect_uri=https%3A%2F%2Fx.example%2Fcb");
      return new Response(JSON.stringify({ access_token: "acc", refresh_token: "ref", expires_in: 3600, x_refresh_token_expires_in: 8726400 }), { status: 200 });
    });
    const t = await exchangeCode(env, "abc", "https://x.example/cb", fetcher as unknown as typeof fetch);
    expect(t).toMatchObject({ access: "acc", refresh: "ref" });
    const sealed = sealTokens(env, t);
    expect(sealed).not.toContain("ref");
    expect(unsealTokens(env, sealed)).toEqual(t);
    await expect(exchangeCode(env, "abc", "x", (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as unknown as typeof fetch)).rejects.toThrow(/connected again/);
  });

  it("turns a day of the books into one balanced journal entry of account totals", () => {
    const map = new Map([
      ["a1", { qbo_id: "35", name: "Checking" }],
      ["a2", { qbo_id: "79", name: "Service income" }],
      ["a3", { qbo_id: "80", name: "Sales tax payable" }],
    ]);
    const je = dayEntry({ day: "2026-12-03", lines: [{ account: "a1", net: 108.25 }, { account: "a2", net: -100 }, { account: "a3", net: -8.25 }] }, map)!;
    expect(je.DocNumber).toBe("SXD-20261203");
    expect(je.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount])).toEqual([
      ["Debit", "35", 108.25],
      ["Credit", "79", 100],
      ["Credit", "80", 8.25],
    ]);
    expect(dayEntry({ day: "2026-12-04", lines: [{ account: "a1", net: 0 }] }, map)).toBeNull();
    expect(() => dayEntry({ day: "2026-12-05", lines: [{ account: "a1", net: 5 }, { account: "a2", net: -4 }] }, map)).toThrow(/balance/);
    expect(() => dayEntry({ day: "2026-12-05", lines: [{ account: "zz", net: 5 }] }, map)).toThrow(/matched/);
    expect(entryHash(je)).toBe(entryHash(dayEntry({ day: "2026-12-03", lines: [{ account: "a1", net: 108.25 }, { account: "a2", net: -100 }, { account: "a3", net: -8.25 }] }, map)));
  });

  it("sends new days, updates changed ones, removes emptied ones and leaves the rest", () => {
    const ops = plan(
      [
        { day: "2026-12-01", hash: "h1" },
        { day: "2026-12-02", hash: "h2-new" },
        { day: "2026-12-03", hash: "h3" },
      ],
      [
        { day: "2026-12-01", hash: "h1", qbo_id: "10" },
        { day: "2026-12-02", hash: "h2", qbo_id: "11" },
        { day: "2026-11-30", hash: "h0", qbo_id: "9" },
      ],
    );
    expect(ops).toEqual([
      { day: "2026-11-30", op: "delete" },
      { day: "2026-12-01", op: "skip" },
      { day: "2026-12-02", op: "update" },
      { day: "2026-12-03", op: "create" },
    ]);
  });

  it("matches accounts by name and kind, and keeps receivables off QuickBooks' own", () => {
    const theirs = [
      { Id: "1", Name: "Checking", AccountType: "Bank", Active: true },
      { Id: "2", Name: "Rent", AccountType: "Expense", Active: true },
      { Id: "3", Name: "Accounts Receivable (A/R)", AccountType: "Accounts Receivable", Active: true },
      { Id: "4", Name: "Supplies", AccountType: "Other Current Asset", Active: true },
    ];
    expect(findMatch({ name: "checking", code: "1000", detail: "bank" }, theirs)?.Id).toBe("1");
    expect(findMatch({ name: "Rent", code: "6100", detail: "expense" }, theirs)?.Id).toBe("2");
    expect(findMatch({ name: "Accounts receivable", code: "1200", detail: "receivable" }, theirs)).toBeNull();
    expect(findMatch({ name: "Supplies", code: "6200", detail: "expense" }, theirs)).toBeNull();
  });

  it("calls the company's API with the latest minor version and reads QuickBooks' errors", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ Fault: { Error: [{ Message: "Stale object", Detail: "Stale Object Error: You and Dee were working on this at the same time." }] } }), { status: 400 });
    }) as unknown as typeof fetch;
    await expect(qboClient("123", "tok", true, fetcher).deleteEntry("9", "0")).rejects.toThrow(/Stale Object Error/);
    expect(calls[0]).toBe("https://sandbox-quickbooks.api.intuit.com/v3/company/123/journalentry?operation=delete&minorversion=75");
  });
});
