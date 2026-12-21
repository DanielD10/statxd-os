import { unseal } from "@/lib/payroll/crypto";
import { buildNacha } from "@/lib/payroll/nacha";
import { loadWorkspace } from "@/lib/workspace";

/** The run's direct deposits as a NACHA file, to upload at the business's bank. */
export async function GET(_req: Request, { params }: { params: Promise<{ ws: string; run: string }> }) {
  const { ws: slug, run: runId } = await params;
  const { supabase, ws, role } = await loadWorkspace(slug);
  if (role !== "owner" && role !== "manager") return new Response("Not allowed", { status: 403 });
  const { data: r } = await supabase.from("pay_runs").select("id, number, status, pay_date").eq("id", runId).eq("workspace_id", ws.id).maybeSingle();
  if (!r) return new Response("Not found", { status: 404 });
  if (r.status !== "approved" && r.status !== "paid") return new Response("Approve the run first.", { status: 409 });
  const [{ data: ps }, { data: stubs }, { data: people }] = await Promise.all([
    supabase.from("payroll_settings").select("*").eq("workspace_id", ws.id).single(),
    supabase.from("pay_stubs").select("net, pay_method, staff_id, staff(name)").eq("run_id", r.id),
    supabase.from("employees").select("staff_id, legal_name, bank_routing, bank_account_enc, bank_type").eq("workspace_id", ws.id),
  ]);
  const bank = new Map((people ?? []).map((p) => [p.staff_id, p]));
  if (!ps?.bank_routing || !ps.ach_company_id) return new Response("Add the business's bank and ACH company ID in payroll setup first.", { status: 409 });
  try {
    const entries = (stubs ?? [])
      .filter((s) => s.pay_method === "direct_deposit" && Number(s.net) > 0)
      .map((s) => {
        const e = bank.get(s.staff_id);
        const name = e?.legal_name || s.staff?.name || "Employee";
        if (!e?.bank_routing || !e.bank_account_enc) throw new Error(`${name} has no bank account on file.`);
        return {
          id: s.staff_id.replace(/-/g, "").slice(0, 15).toUpperCase(),
          name,
          routing: e.bank_routing,
          account: unseal(e.bank_account_enc),
          type: (e.bank_type === "savings" ? "savings" : "checking") as "checking" | "savings",
          cents: Math.round(Number(s.net) * 100),
        };
      });
    const file = buildNacha({
      bankRouting: ps.bank_routing,
      bankName: ps.bank_name || "Bank",
      companyId: ps.ach_company_id,
      companyName: ps.legal_name || ws.name,
      effective: r.pay_date,
      entries,
      offset: ps.ach_balanced && ps.bank_account_enc ? { routing: ps.bank_routing, account: unseal(ps.bank_account_enc), type: ps.bank_type === "savings" ? "savings" : "checking" } : undefined,
    });
    await supabase.rpc("note_export", { p_ws: ws.id, p_kind: `ach run ${r.number}` });
    return new Response(file, {
      headers: { "content-type": "text/plain; charset=us-ascii", "content-disposition": `attachment; filename="${ws.slug}-payroll-${r.number}.ach"`, "cache-control": "no-store" },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "The file couldn't be made.", { status: 422 });
  }
}
