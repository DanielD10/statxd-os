import Link from "next/link";
import { ActionButton } from "@/components/forms";
import { billMilestone, releaseRetainage } from "@/lib/act/jobs";
import { money } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";

export type Contract = {
  estimate: { id: string; number: number; status: string; total: number; retainage_pct: number; retainage_invoice_id: string | null } | null;
  original: number;
  changes: number;
  pending_changes: number;
  billed: number;
  held: number;
  released: number;
  collected: number;
  schedule: {
    id: string;
    position: number;
    title: string;
    due: string;
    percent: number;
    amount: number;
    invoice_id: string | null;
    invoice_number: number | null;
    invoice_status: string | null;
    invoice_total: number | null;
    invoice_paid: number | null;
  }[];
};

export const DUE_LABEL: Record<string, string> = { signing: "At signing", start: "When work starts", milestone: "At a milestone", completion: "At completion" };

/** Where the contract stands, and the payment schedule's parts to bill one at a time. */
export async function JobContract({ ctx, slug, jobId, canBill }: { ctx: Ctx; slug: string; jobId: string; canBill: boolean }) {
  const { supabase, base } = ctx;
  const { data } = await supabase.rpc("contract_view", { p_job: jobId });
  const c = data as unknown as Contract | null;
  if (!c || (!c.estimate && !c.original)) return null;
  const agreed = Number(c.original) + Number(c.changes);
  const left = Math.max(0, agreed - Number(c.billed));
  const nextUp = c.schedule.find((m) => !m.invoice_id);
  const accepted = c.estimate?.status === "accepted";
  const allBilled = c.schedule.length > 0 && !nextUp;

  return (
    <section className="section" id="contract">
      <div className="section-head">
        <h2>The contract</h2>
        {c.estimate ? (
          <Link className="aside" href={`${base}/billing/${c.estimate.id}`}>
            Estimate {c.estimate.number}
          </Link>
        ) : null}
      </div>
      {accepted || agreed ? (
        <dl className="contract-sums">
          <div>
            <dt>Agreed</dt>
            <dd>{money(c.original)}</dd>
          </div>
          <div>
            <dt>Change orders</dt>
            <dd>
              {Number(c.changes) ? `+${money(c.changes)}` : money(0)}
              {Number(c.pending_changes) ? <span className="sub">{money(c.pending_changes)} waiting on a signature</span> : null}
            </dd>
          </div>
          <div>
            <dt>Contract now</dt>
            <dd>{money(agreed)}</dd>
          </div>
          <div>
            <dt>Billed</dt>
            <dd>
              {money(c.billed)}
              <span className="sub">{left > 0.004 ? `${money(left)} left to bill` : "All of it"}</span>
            </dd>
          </div>
          {Number(c.held) ? (
            <div>
              <dt>Retainage held</dt>
              <dd>
                {money(c.held)}
                <span className="sub">{Number(c.released) ? "Billed back" : "Paid at the end"}</span>
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Collected</dt>
            <dd>{money(c.collected)}</dd>
          </div>
        </dl>
      ) : (
        <p className="small quiet">Estimate {c.estimate?.number} is out for a yes. Once it&rsquo;s accepted, what&rsquo;s billed and collected shows here.</p>
      )}

      {c.schedule.length ? (
        <>
          <h3 className="sub-head">
            Paid in {c.schedule.length} parts
            {c.estimate?.retainage_pct ? `, ${Number(c.estimate.retainage_pct)}% held back from each until the end` : ""}
          </h3>
          <div className="table-wrap">
            <table className="ledger middle">
              <thead>
                <tr>
                  <th>Part</th>
                  <th>When</th>
                  <th className="num">Share</th>
                  <th className="num">Amount</th>
                  <th>Bill</th>
                </tr>
              </thead>
              <tbody>
                {c.schedule.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {m.position}. {m.title}
                    </td>
                    <td>{DUE_LABEL[m.due] ?? m.due}</td>
                    <td className="num">{Number(m.percent)}%</td>
                    <td className="num">{money(m.amount)}</td>
                    <td>
                      {m.invoice_id ? (
                        <Link href={`${base}/billing/${m.invoice_id}`}>
                          Invoice {m.invoice_number}
                          <span className="sub">{m.invoice_status === "paid" ? "Paid" : m.invoice_status === "void" ? "Voided" : `${money(Number(m.invoice_total) - Number(m.invoice_paid))} owed`}</span>
                        </Link>
                      ) : accepted && canBill && nextUp?.id === m.id ? (
                        <ActionButton action={billMilestone.bind(null, slug, m.id)} className="btn small" busy="Billing…">
                          Bill this part
                        </ActionButton>
                      ) : (
                        <span className="quiet small">{accepted ? "Not yet" : "Once accepted"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {allBilled && Number(c.held) > 0 && !c.estimate?.retainage_invoice_id && canBill ? (
            <p style={{ marginTop: 12 }}>
              <ActionButton action={releaseRetainage.bind(null, slug, c.estimate!.id)} className="btn" busy="Billing…" confirm={`Bill the ${money(c.held)} of retainage held back?`}>
                Bill the retainage, {money(c.held)}
              </ActionButton>
            </p>
          ) : null}
        </>
      ) : accepted ? (
        <p className="small quiet" style={{ marginTop: 10 }}>
          Billed all at once when it was accepted.
        </p>
      ) : null}
    </section>
  );
}
