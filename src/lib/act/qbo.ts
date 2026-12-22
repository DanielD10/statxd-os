"use server";

import { revalidatePath } from "next/cache";
import { explain, must, text, type Result } from "@/lib/actions";
import { run } from "@/lib/act/run";
import type { Detail } from "@/lib/books";
import { dayEntry, entryHash, findMatch, plan, qboClient, qboEnv, qboName, QBO_TYPE, refreshTokens, revoke, sealTokens, unsealTokens, type DayTotals, type QboAccount } from "@/lib/qbo";
import { loadWorkspace } from "@/lib/workspace";

export type SyncResult = { ok: boolean; error?: string; sent: number; left: number; message: string };

const PER_CALL = 40;

/**
 * Send the books to QuickBooks, a chunk at a time: accounts matched (or
 * made) first, then each changed day as one journal entry. The page calls
 * this again until nothing is left.
 */
export async function syncQbo(slug: string): Promise<SyncResult> {
  try {
    const { supabase, ws, role, today } = await loadWorkspace(slug);
    if (role !== "owner" && role !== "manager") return { ok: false, error: "Only an owner or manager can send the books.", sent: 0, left: 0, message: "" };
    const env = qboEnv();
    if (!env) return { ok: false, error: "QuickBooks isn't switched on for StatXD yet.", sent: 0, left: 0, message: "" };
    const conn = must(await supabase.from("qbo_connections").select("*").eq("workspace_id", ws.id).single());
    const settings = must(await supabase.from("books_settings").select("start_date").eq("workspace_id", ws.id).single());

    // A fresh access token when the old one is about to run out.
    let tokens = unsealTokens(env, conn.tokens);
    if (tokens.expires_at < Date.now() + 120_000) {
      tokens = await refreshTokens(env, tokens.refresh);
      must(await supabase.from("qbo_connections").update({ tokens: sealTokens(env, tokens) }).eq("workspace_id", ws.id));
    }
    const qbo = qboClient(conn.realm_id, tokens.access, conn.sandbox);
    const from = conn.sync_from && conn.sync_from > settings.start_date ? conn.sync_from : settings.start_date;

    const { data: totalsRaw, error: te } = await supabase.rpc("qbo_day_totals", { p_ws: ws.id, p_from: from, p_to: today });
    if (te) throw te;
    const totals = (totalsRaw ?? []) as unknown as DayTotals[];

    // Every account those days touch, matched to one in QuickBooks or made there.
    const [{ data: ours }, { data: mapped }] = await Promise.all([
      supabase.from("ledger_accounts").select("id, code, name, detail").eq("workspace_id", ws.id),
      supabase.from("qbo_accounts").select("account_id, qbo_id, qbo_name").eq("workspace_id", ws.id),
    ]);
    const map = new Map((mapped ?? []).map((m) => [m.account_id, { qbo_id: m.qbo_id, name: m.qbo_name }]));
    const used = new Set(totals.flatMap((d) => d.lines.map((l) => l.account)));
    const missing = (ours ?? []).filter((a) => used.has(a.id) && !map.has(a.id));
    if (missing.length) {
      const theirs: QboAccount[] = (await qbo.accounts()).QueryResponse.Account ?? [];
      for (const a of missing) {
        const acct = { name: a.name, code: a.code, detail: a.detail as Detail };
        let match = findMatch(acct, theirs);
        if (!match) {
          const name = qboName(acct);
          const taken = theirs.some((t) => t.Name.toLowerCase() === name.toLowerCase());
          match = (await qbo.createAccount({ Name: taken ? `${name} (StatXD)`.slice(0, 100) : name, AccountType: QBO_TYPE[acct.detail] })).Account;
          theirs.push(match);
        }
        must(await supabase.from("qbo_accounts").upsert({ workspace_id: ws.id, account_id: a.id, qbo_id: match.Id, qbo_name: match.Name }));
        map.set(a.id, { qbo_id: match.Id, name: match.Name });
      }
    }

    // Which days changed since they were last sent.
    const entries = new Map(totals.map((d) => [d.day, dayEntry(d, map)]));
    const { data: sentRows } = await supabase.from("qbo_days").select("day, hash, qbo_id, sync_token").eq("workspace_id", ws.id).gte("day", from).lte("day", today);
    const sent = new Map((sentRows ?? []).map((s) => [s.day, s]));
    const ops = plan(
      totals.map((d) => ({ day: d.day, hash: entryHash(entries.get(d.day) ?? null) })),
      (sentRows ?? []).map((s) => ({ day: s.day, hash: s.hash, qbo_id: s.qbo_id })),
    ).filter((o) => o.op !== "skip");

    let done = 0;
    let firstError = "";
    for (const o of ops.slice(0, PER_CALL)) {
      const je = entries.get(o.day) ?? null;
      const s = sent.get(o.day);
      try {
        if (o.op === "create" && je) {
          const r = await qbo.createEntry(je);
          must(await supabase.from("qbo_days").upsert({ workspace_id: ws.id, day: o.day, qbo_id: r.JournalEntry.Id, sync_token: r.JournalEntry.SyncToken, hash: entryHash(je), synced_at: new Date().toISOString() }));
        } else if (o.op === "update" && je && s?.qbo_id) {
          const r = await qbo.updateEntry({ ...je, Id: s.qbo_id, SyncToken: s.sync_token ?? "0" });
          must(await supabase.from("qbo_days").update({ sync_token: r.JournalEntry.SyncToken, hash: entryHash(je), synced_at: new Date().toISOString() }).eq("workspace_id", ws.id).eq("day", o.day));
        } else if (o.op === "delete" && s?.qbo_id) {
          await qbo.deleteEntry(s.qbo_id, s.sync_token ?? "0");
          must(await supabase.from("qbo_days").delete().eq("workspace_id", ws.id).eq("day", o.day));
        }
        done++;
      } catch (e) {
        firstError ||= `${o.day}: ${explain(e)}`;
      }
    }
    const left = Math.max(ops.length - PER_CALL, 0);
    await supabase.from("qbo_connections").update({ last_sync_at: new Date().toISOString(), last_error: firstError.slice(0, 500) }).eq("workspace_id", ws.id);
    revalidatePath(`/w/${slug}/books/quickbooks`);
    if (firstError) return { ok: false, error: firstError, sent: done, left, message: "" };
    return { ok: true, sent: done, left, message: ops.length ? `${done} day${done === 1 ? "" : "s"} sent${left ? `, ${left} to go` : ". QuickBooks is up to date"}.` : "QuickBooks was already up to date." };
  } catch (e) {
    return { ok: false, error: explain(e), sent: 0, left: 0, message: "" };
  }
}

export async function setQboFrom(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const from = text(fd, "from");
      if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error("Pick a date.");
      must(await supabase.from("qbo_connections").update({ sync_from: from || null }).eq("workspace_id", ws.id));
      return from ? "Days from then on go to QuickBooks." : "Everything since the books started goes to QuickBooks.";
    },
    ["owner", "manager"],
  );
}

export async function disconnectQbo(slug: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const env = qboEnv();
      const { data: conn } = await supabase.from("qbo_connections").select("tokens").eq("workspace_id", ws.id).maybeSingle();
      if (env && conn) {
        try {
          await revoke(env, unsealTokens(env, conn.tokens).refresh);
        } catch {
          // Already revoked on their side, or the key changed: disconnecting here is what matters.
        }
      }
      must(await supabase.from("qbo_connections").delete().eq("workspace_id", ws.id));
      return "Disconnected. What was already sent stays in QuickBooks.";
    },
    ["owner", "manager"],
  );
}
