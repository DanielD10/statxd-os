import { timingSafeEqual } from "node:crypto";
import { runClearinghouse } from "@/lib/clearinghouse";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Once each morning, with the same key as the outbox: insurers' payments posted from the clearinghouse. */
async function handle(req: Request) {
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const keys = [process.env.STATXD_CRON_KEY, process.env.CRON_SECRET].filter((k): k is string => Boolean(k));
  if (!given || !keys.some((k) => same(given, k))) return new Response("Not allowed", { status: 401 });
  try {
    const r = await runClearinghouse();
    if (!r) return Response.json({ error: "STATXD_CRON_KEY isn't set" }, { status: 503 });
    return Response.json(r);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
