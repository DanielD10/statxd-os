import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print";
import { Stub } from "@/components/stub";
import type { StubView } from "@/lib/payroll/types";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Pay stub" };

export default async function PayStub({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, base, role } = ctx;
  const { data } = await supabase.rpc("pay_stub_view", { p_stub: id });
  if (!data) notFound();
  const v = data as unknown as StubView;
  const lead = role === "owner" || role === "manager";
  return (
    <>
      <div className="head no-print">
        <div>
          <p className="small quiet">
            {lead ? (
              <>
                <Link href={`${base}/payroll`}>Payroll</Link> / <Link href={`${base}/payroll/${v.run.id}`}>Run {v.run.number}</Link>
              </>
            ) : (
              <Link href={`${base}/pay`}>My pay</Link>
            )}
          </p>
          <h1>{v.employee.name}</h1>
        </div>
        <div className="actions">
          <PrintButton label="Print or save as PDF" />
        </div>
      </div>
      {v.run.status === "draft" ? <p className="notice no-print">This run is still a draft. The numbers change until it&rsquo;s approved.</p> : null}
      <Stub v={v} />
    </>
  );
}
