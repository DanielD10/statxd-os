import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PrintButton } from "@/components/print";
import { dateYear, phone, when } from "@/lib/format";
import { LAB_STATUS } from "@/lib/labs";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Lab requisition" };

type Req = {
  order: {
    id: string;
    number: number;
    contact_id: string;
    lab: string;
    tests: { code: string; name: string }[];
    diagnoses: string[];
    priority: string;
    fasting: boolean;
    status: string;
    accession: string;
    notes: string;
    ordered_at: string;
    collected_at: string | null;
  };
  patient: { first_name: string; last_name: string; dob: string | null; sex: string | null; phone: string | null; address: string | null; city: string | null; state: string | null; zip: string | null };
  insurance: { payer: string; member_id: string; group_no: string; relationship: string; subscriber_name: string } | null;
  provider: { name: string; npi: string | null } | null;
  practice: { name: string; npi: string | null; address: string | null; city: string | null; state: string | null; zip: string | null; phone: string | null };
};

const SEX: Record<string, string> = { F: "Female", M: "Male", U: "Unknown" };

/** What goes with the specimen. The order number is what the lab's results file sends back. */
export default async function Requisition({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "provider", "front_desk"]);
  const { data, error } = await supabase.rpc("lab_requisition", { p_order: id });
  if (error || !data) notFound();
  const r = data as unknown as Req;
  const o = r.order;
  const p = r.patient;
  const place = (x: { address: string | null; city: string | null; state: string | null; zip: string | null }) => [x.address, [x.city, x.state].filter(Boolean).join(", "), x.zip].filter(Boolean).join(" ");

  return (
    <>
      <div className="head no-print">
        <div>
          <Link className="back" href={`${base}/people/${o.contact_id}/chart#lab-${o.number}`}>
            {p.first_name} {p.last_name}
          </Link>
          <h1>Lab requisition</h1>
          <p className="lede">{LAB_STATUS[o.status]}. Print it to go with the specimen.</p>
        </div>
        <div className="actions">
          <PrintButton />
        </div>
      </div>

      <article className="requisition">
        <p className="req-number">Order {o.number}</p>
        <p className="small quiet" style={{ marginTop: -6 }}>
          {o.priority === "stat" ? "STAT. " : ""}
          {o.fasting ? "Fasting specimen. " : ""}
          Ordered {when(o.ordered_at, ws.timezone)}
          {o.collected_at ? `, collected ${when(o.collected_at, ws.timezone)}` : ""}.
        </p>

        <h2>Patient</h2>
        <dl>
          <dt>Name</dt>
          <dd>
            {p.last_name}, {p.first_name}
          </dd>
          <dt>Born</dt>
          <dd>{p.dob ? dateYear(p.dob) : "Not on file"}</dd>
          <dt>Sex</dt>
          <dd>{p.sex ? (SEX[p.sex] ?? p.sex) : "Not on file"}</dd>
          <dt>Address</dt>
          <dd>{place(p) || "Not on file"}</dd>
          <dt>Phone</dt>
          <dd>{p.phone ? phone(p.phone) : "Not on file"}</dd>
        </dl>

        <h2>Tests</h2>
        <table className="ledger">
          <thead>
            <tr>
              <th>Test</th>
              <th>LOINC</th>
            </tr>
          </thead>
          <tbody>
            {o.tests.map((t) => (
              <tr key={`${t.code}${t.name}`}>
                <td>{t.name}</td>
                <td>{t.code || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl style={{ marginTop: 14 }}>
          <dt>Diagnoses</dt>
          <dd>{o.diagnoses.length ? o.diagnoses.join(", ") : "None given"}</dd>
          <dt>Lab</dt>
          <dd>
            {o.lab}
            {o.accession ? `, accession ${o.accession}` : ""}
          </dd>
          {o.notes ? (
            <>
              <dt>Note</dt>
              <dd>{o.notes}</dd>
            </>
          ) : null}
        </dl>

        <h2>Bill to</h2>
        <dl>
          {r.insurance ? (
            <>
              <dt>Insurer</dt>
              <dd>{r.insurance.payer}</dd>
              <dt>Member ID</dt>
              <dd>
                {r.insurance.member_id || "Missing"}
                {r.insurance.group_no ? `, group ${r.insurance.group_no}` : ""}
              </dd>
              {r.insurance.relationship !== "self" && r.insurance.subscriber_name ? (
                <>
                  <dt>Subscriber</dt>
                  <dd>
                    {r.insurance.subscriber_name} ({r.insurance.relationship})
                  </dd>
                </>
              ) : null}
            </>
          ) : (
            <>
              <dt>Insurer</dt>
              <dd>None on file: bill the practice or the patient</dd>
            </>
          )}
        </dl>

        <h2>Ordered by</h2>
        <dl>
          <dt>Provider</dt>
          <dd>
            {r.provider?.name ?? "Not given"}
            {r.provider?.npi ? `, NPI ${r.provider.npi}` : ""}
          </dd>
          <dt>Practice</dt>
          <dd>
            {r.practice.name}
            {r.practice.npi ? `, NPI ${r.practice.npi}` : ""}
          </dd>
          <dt>Results to</dt>
          <dd>
            {place(r.practice) || "On file with the lab"}
            {r.practice.phone ? `. ${phone(r.practice.phone)}` : ""}
          </dd>
        </dl>
      </article>
    </>
  );
}
