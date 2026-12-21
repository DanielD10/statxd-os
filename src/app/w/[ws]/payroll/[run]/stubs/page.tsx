import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print";
import { Stub } from "@/components/stub";
import type { StubView } from "@/lib/payroll/types";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Pay stubs" };

/** Every stub on a run, one to a page, to print and hand out with the checks. */
export default async function RunStubs({ params }: { params: Promise<{ ws: string; run: string }> }) {
  const { ws: slug, run: runId } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base } = ctx;
  const { data: r } = await supabase.from("pay_runs").select("id, number").eq("id", runId).eq("workspace_id", ws.id).maybeSingle();
  if (!r) notFound();
  const { data: ids } = await supabase.from("pay_stubs").select("id, staff(name)").eq("run_id", r.id);
  const views = (
    await Promise.all(
      (ids ?? [])
        .sort((a, b) => (a.staff?.name ?? "").localeCompare(b.staff?.name ?? ""))
        .map(async (s) => (await supabase.rpc("pay_stub_view", { p_stub: s.id })).data as unknown as StubView | null),
    )
  ).filter((v): v is StubView => Boolean(v));
  return (
    <>
      <div className="head no-print">
        <div>
          <p className="small quiet">
            <Link href={`${base}/payroll`}>Payroll</Link> / <Link href={`${base}/payroll/${r.id}`}>Run {r.number}</Link>
          </p>
          <h1>Stubs for run {r.number}</h1>
          <p className="lede">One to a page. Hand them out with the checks, or keep them with the run.</p>
        </div>
        <div className="actions">
          <PrintButton label="Print all" />
        </div>
      </div>
      <div className="stub-stack">
        {views.map((v) => (
          <Stub key={v.stub.id} v={v} />
        ))}
      </div>
    </>
  );
}
