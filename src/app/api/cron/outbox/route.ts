import { timingSafeEqual } from "node:crypto";
import { flushOutbox } from "@/lib/outbox";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The scheduler's door: every few minutes something (Supabase's pg_cron, or
 * Vercel Cron) calls this with the sending key, and what's due goes out.
 */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const keys = [process.env.STATXD_CRON_KEY, process.env.CRON_SECRET].filter((k): k is string => Boolean(k));
  if (!given || !keys.some((k) => same(given, k))) return new Response("Not allowed", { status: 401 });
  try {
    const r = await flushOutbox(100);
    if (!r) return Response.json({ error: "STATXD_CRON_KEY isn't set" }, { status: 503 });
    return Response.json(r);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
