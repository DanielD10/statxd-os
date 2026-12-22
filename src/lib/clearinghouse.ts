import "server-only";
import { parse835 } from "@/lib/claims/x12";
import type { Json } from "@/lib/database.types";
import { inboundX12, pollInbound, stediReady } from "@/lib/stedi";
import { supabasePublic } from "@/lib/supabase/public";

/**
 * Each morning: the insurers' payment files that reached the clearinghouse
 * since the last run, each posted to the practice it pays (by NPI or tax ID).
 * It reads a day back past the last run; a file already posted is skipped.
 */
export async function runClearinghouse(maxPages = 20): Promise<{ files: number; posted: number; duplicates: number; unrouted: number } | null> {
  const key = process.env.STATXD_CRON_KEY;
  if (!key) return null;
  const out = { files: 0, posted: 0, duplicates: 0, unrouted: 0 };
  if (!stediReady()) return out;
  const db = supabasePublic();
  const started = new Date();
  const { data: state, error } = await db.rpc("clearinghouse_poll_state", { p_key: key });
  if (error) throw new Error(error.message);
  const last = new Date(String((state as { polled_until?: string } | null)?.polled_until ?? started.toISOString()));
  const since = new Date(Math.min(last.getTime(), started.getTime()) - 86400_000).toISOString();
  let token: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const r = await pollInbound(since, token);
    for (const id of r.eras) {
      const raw = await inboundX12(id);
      const remit = parse835(raw);
      if (!remit.claims.length) continue;
      const { data, error: e } = await db.rpc("remit_post_routed", {
        p_key: key,
        p_npi: remit.payee_npi ?? "",
        p_tin: remit.payee_tin ?? "",
        p_remit: { ...remit, source_id: id, file: raw.slice(0, 200_000) } as unknown as Json,
      });
      if (e) throw new Error(e.message);
      const d = (data ?? {}) as { unrouted?: boolean; duplicate?: boolean; posted?: number };
      if (d.unrouted) out.unrouted++;
      else if (d.duplicate) out.duplicates++;
      else {
        out.files++;
        out.posted += Number(d.posted ?? 0);
      }
    }
    if (!r.count || !r.next) break;
    token = r.next;
  }
  const { error: saveErr } = await db.rpc("clearinghouse_poll_save", { p_key: key, p_until: started.toISOString(), p_token: "" });
  if (saveErr) throw new Error(saveErr.message);
  return out;
}
