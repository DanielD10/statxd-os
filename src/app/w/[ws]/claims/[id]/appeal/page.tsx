import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PrintButton } from "@/components/print";
import { dateYear, phone } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Appeal letter" };

type Letter = {
  id: string;
  number: number;
  service_date: string;
  payer_claim_number: string;
  appeal_letter: string;
  charge: number;
  patient: { name: string; dob: string | null };
  payer: { name: string; phone: string | null } | null;
  policy: { member_id: string; group_no: string } | null;
  provider: { name: string; npi: string | null } | null;
  practice: { legal_name: string; npi: string | null; address: string; city: string; state: string; zip: string; phone: string | null } | null;
};

/** The appeal, on the practice's letterhead, ready to print and sign. */
export default async function AppealLetter({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { data, error } = await supabase.rpc("claim_view", { p_claim: id });
  if (error || !data) notFound();
  const c = data as unknown as Letter;
  if (!c.appeal_letter) redirect(`${base}/claims/${id}`);
  const pr = c.practice;
  const name = pr?.legal_name || ws.name;

  return (
    <>
      <div className="head no-print">
        <div>
          <Link className="back" href={`${base}/claims/${id}`}>
            Claim {c.number}
          </Link>
          <h1>Appeal letter</h1>
          <p className="lede">Print it, sign it, and send it with the visit note and anything the letter mentions.</p>
        </div>
        <div className="actions">
          <PrintButton />
        </div>
      </div>

      <article className="letter">
        <header>
          <strong>{name}</strong>
          {pr?.address ? <span>{pr.address}</span> : null}
          {pr?.city ? (
            <span>
              {pr.city}, {pr.state} {pr.zip}
            </span>
          ) : null}
          {pr?.phone ? <span>{phone(pr.phone)}</span> : null}
          {pr?.npi ? <span>NPI {pr.npi}</span> : null}
        </header>
        <p>{new Date(`${today}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}</p>
        <p>
          {c.payer?.name ?? "Insurer"}
          <br />
          Appeals department
        </p>
        <dl className="letter-re">
          <dt>Patient</dt>
          <dd>
            {c.patient.name}
            {c.patient.dob ? `, born ${dateYear(c.patient.dob)}` : ""}
          </dd>
          <dt>Member ID</dt>
          <dd>
            {c.policy?.member_id || "Not on file"}
            {c.policy?.group_no ? `, group ${c.policy.group_no}` : ""}
          </dd>
          <dt>Claim</dt>
          <dd>{c.payer_claim_number || `Our claim ${c.number}`}</dd>
          <dt>Date of service</dt>
          <dd>{dateYear(c.service_date)}</dd>
          {c.provider ? (
            <>
              <dt>Provider</dt>
              <dd>
                {c.provider.name}
                {c.provider.npi ? `, NPI ${c.provider.npi}` : ""}
              </dd>
            </>
          ) : null}
        </dl>
        <div className="letter-body">
          {c.appeal_letter.split(/\n{2,}/).map((para, i) => (
            <p key={i}>{para}</p>
          ))}
        </div>
        <p className="letter-sign">
          <span className="line" />
          {name}
        </p>
      </article>
    </>
  );
}
