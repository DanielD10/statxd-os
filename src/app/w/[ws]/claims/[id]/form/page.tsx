import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PrintButton } from "@/components/print";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "CMS-1500" };

type View = {
  number: number;
  frequency: string;
  payer_claim_number: string;
  service_date: string;
  place_of_service: string;
  diagnoses: string[];
  charge: number;
  paid: number;
  patient: { name: string; dob: string | null; sex: string | null; address: string | null; city: string | null; state: string | null; zip: string | null; phone: string | null };
  payer: { name: string; kind: string } | null;
  policy: { member_id: string; group_no: string; relationship: string; subscriber_name: string; subscriber_dob: string | null } | null;
  provider: { name: string; npi: string | null; taxonomy: string | null } | null;
  practice: { legal_name: string; npi: string | null; tin: string | null; taxonomy: string | null; address: string; city: string; state: string; zip: string; phone: string | null } | null;
  lines: { line_no: number; code: string; modifiers: string[]; pointers: number[]; units: number; charge: number }[];
};

const LETTER = "ABCDEFGHIJKL";
const mdy = (iso: string | null | undefined) => (iso ? `${iso.slice(5, 7)} ${iso.slice(8, 10)} ${iso.slice(0, 4)}` : "");
const amt = (n: number) => Number(n).toFixed(2);
const KIND: Record<string, string> = { medicare: "Medicare", medicaid: "Medicaid", tricare: "TRICARE", commercial: "Group health plan", workers_comp: "FECA / other", other: "Other" };
const REL: Record<string, string> = { self: "Self", spouse: "Spouse", child: "Child", other: "Other" };

/** The paper claim form, box by box, for insurers that take paper and for the file. */
export default async function Form({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing", "provider"]);
  const { data, error } = await supabase.rpc("claim_view", { p_claim: id });
  if (error || !data) notFound();
  const c = data as unknown as View;
  const p = c.practice;
  const self = !c.policy || c.policy.relationship === "self";
  const insured = self ? c.patient.name : c.policy!.subscriber_name;

  const box = (n: string, label: string, value: React.ReactNode, wide = false) => (
    <div className={`box${wide ? " wide" : ""}`}>
      <span className="bn">
        {n} {label}
      </span>
      <span className="bv">{value || "\u00a0"}</span>
    </div>
  );

  return (
    <>
      <div className="head no-print">
        <div>
          <p className="small quiet">
            <Link href={`${base}/claims/${id}`}>Claim {c.number}</Link>
          </p>
          <h1>CMS-1500 for claim {c.number}</h1>
          <p className="lede">The standard paper claim, filled in from the claim. Most insurers take the electronic file instead; this is for the ones that don&rsquo;t, and for your records.</p>
        </div>
        <div className="actions">
          <PrintButton />
        </div>
      </div>

      <article className="cms1500">
        <header>
          <strong>Health insurance claim form</strong>
          <span>Approved by the National Uniform Claim Committee (NUCC) 02/12</span>
          <span className="payer">
            {c.payer?.name}
            <br />
            Claim {c.number}
          </span>
        </header>
        <div className="grid">
          {box("1", "Insurance type", KIND[c.payer?.kind ?? "other"] ?? "Other")}
          {box("1a", "Insured's ID number", c.policy?.member_id)}
          {box("2", "Patient's name", c.patient.name)}
          {box("3", "Patient's birth date, sex", `${mdy(c.patient.dob)}  ${c.patient.sex ?? ""}`)}
          {box("4", "Insured's name", insured)}
          {box("5", "Patient's address", [c.patient.address, [c.patient.city, c.patient.state, c.patient.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "))}
          {box("6", "Patient relationship to insured", REL[c.policy?.relationship ?? "self"])}
          {box("7", "Insured's address", self ? "Same" : "")}
          {box("10", "Condition related to employment, auto or other accident", "No")}
          {box("11", "Insured's policy group", c.policy?.group_no || "None")}
          {box("11a", "Insured's birth date", self ? mdy(c.patient.dob) : mdy(c.policy?.subscriber_dob))}
          {box("11d", "Another health benefit plan", "No")}
          {box("12", "Patient's signature", "Signature on file")}
          {box("13", "Insured's signature", "Signature on file")}
          {box(
            "21",
            "Diagnosis (ICD Ind. 0)",
            <span className="dx">
              {c.diagnoses.map((d, i) => (
                <span key={i}>
                  {LETTER[i]}. {d}
                </span>
              ))}
            </span>,
            true,
          )}
          {box("22", "Resubmission code, original ref. no.", c.frequency !== "1" ? `${c.frequency}  ${c.payer_claim_number}` : "")}
          {box("23", "Prior authorization number", "")}
        </div>

        <table className="lines24">
          <thead>
            <tr>
              <th>24A Date of service</th>
              <th>B Place</th>
              <th>D Procedure, modifiers</th>
              <th>E Dx pointer</th>
              <th className="num">F Charges</th>
              <th className="num">G Units</th>
              <th>J Rendering NPI</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: Math.max(6, c.lines.length) }, (_, i) => c.lines[i] ?? null).map((l, i) => (
              <tr key={i}>
                <td>{l ? `${mdy(c.service_date)} – ${mdy(c.service_date)}` : ""}</td>
                <td>{l ? c.place_of_service : ""}</td>
                <td>{l ? [l.code, ...l.modifiers].join(" ") : ""}</td>
                <td>{l ? l.pointers.map((n) => LETTER[n - 1]).join("") : ""}</td>
                <td className="num">{l ? amt(l.charge) : ""}</td>
                <td className="num">{l ? Number(l.units) : ""}</td>
                <td>{l ? c.provider?.npi : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="grid">
          {box("25", "Federal tax ID (EIN)", p?.tin)}
          {box("26", "Patient's account no.", String(c.number))}
          {box("27", "Accept assignment", "Yes")}
          {box("28", "Total charge", amt(c.charge))}
          {box("29", "Amount paid", amt(c.paid))}
          {box("31", "Signature of physician", `${c.provider?.name ?? ""}  ${mdy(c.service_date)}`)}
          {box("32", "Service facility", p ? `${p.legal_name}, ${p.address}, ${p.city} ${p.state} ${p.zip}` : "", true)}
          {box("32a", "Facility NPI", p?.npi)}
          {box("33", "Billing provider, phone", p ? `${p.legal_name}, ${p.address}, ${p.city} ${p.state} ${p.zip}, ${p.phone ?? ""}` : "", true)}
          {box("33a", "Billing NPI", p?.npi)}
          {box("33b", "Other ID", p?.taxonomy ? `ZZ ${p.taxonomy}` : "")}
        </div>
      </article>
    </>
  );
}
