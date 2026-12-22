import "server-only";
import type { PrReport, PrSettings } from "@/lib/rrc";
import type { Ctx } from "@/lib/workspace";

export type PrRow = PrReport & { id: string; lease_id: string; filed_at: string | null; updated_at: string };

/** A month's reports with their leases, and the filer's settings. */
export async function loadPr(ctx: Ctx, cycle: string) {
  const { supabase, ws } = ctx;
  const [{ data: rows }, { data: s }] = await Promise.all([
    supabase
      .from("pr_reports")
      .select("id, lease_id, lease_type, gas_produced, liq_produced, gas_disp, liq_disp, remarks, beginning_storage, ending_storage, checked, filed_at, updated_at, lease:leases(name, rrc_number, district)")
      .eq("workspace_id", ws.id)
      .eq("cycle", `${cycle}-01`),
    supabase.from("oil_settings").select("rrc_operator, rrc_agent_id, rrc_agent_name, rrc_agent_email, rrc_agent_phone").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  const reports = ((rows ?? []) as unknown as PrRow[]).filter((r) => r.lease).sort((a, b) => a.lease.name.localeCompare(b.lease.name));
  return { reports, settings: (s ?? null) as PrSettings | null };
}
