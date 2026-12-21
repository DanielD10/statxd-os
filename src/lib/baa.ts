import "server-only";
import { cache } from "react";
import type { Ctx } from "@/lib/workspace";

export type Agreements = { database: boolean; hosting: boolean; ai: boolean; texting: boolean; email: boolean };

/** Which of StatXD's business associate agreements are signed, once per request. */
export const agreements = cache(async (supabase: Ctx["supabase"]): Promise<Agreements> => {
  const { data } = await supabase.rpc("baa_ready");
  const a = (data ?? {}) as Partial<Agreements>;
  return { database: !!a.database, hosting: !!a.hosting, ai: !!a.ai, texting: !!a.texting, email: !!a.email };
});

/** AI may see this workspace's records: anything that isn't real patient data, or patient data under a signed AI agreement. */
export const aiAllowed = (ws: { industry: string; phi_enabled: boolean }, a: Agreements) => !(ws.industry === "clinic" && ws.phi_enabled) || a.ai;
