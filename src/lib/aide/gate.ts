import "server-only";
import { agreements, aiAllowed } from "@/lib/baa";
import { aideReady } from "@/lib/aide/claude";
import type { Ctx } from "@/lib/workspace";

/** Before AIDE reads anything of a business's: it's switched on, allowed to see these records, and under today's limit. */
export async function aiGate(ctx: Pick<Ctx, "supabase" | "ws">, calls = 1) {
  const { supabase, ws } = ctx;
  if (!aideReady()) throw new Error("AIDE isn't switched on yet: add ANTHROPIC_API_KEY on the server.");
  if (!aiAllowed(ws, await agreements(supabase))) throw new Error("AIDE waits for StatXD's AI agreement (BAA) before it reads real patient records.");
  if (!(await supabase.rpc("aide_take", { p_ws: ws.id, p_calls: calls })).data) throw new Error("AIDE has hit today's limit for this business. It resets tomorrow.");
}

/** Can AIDE be offered here at all (to show or hide its buttons)? */
export async function aiOffered(ctx: Pick<Ctx, "supabase" | "ws">) {
  return aideReady() && aiAllowed(ctx.ws, await agreements(ctx.supabase));
}
