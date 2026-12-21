import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { logStatement } from "@/lib/act/collections";
import { MONEY } from "@/lib/act/run";
import { ActionButton } from "@/components/forms";
import { PrintButton } from "@/components/print";
import { longDate, money, phone, shortDate } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Statement" };

type Account = {
  person: { first_name: string; last_name: string };
  bills: { id: string; number: number | null; issued_on: string; due_on: string | null; total: number; paid: number; balance: number; late: number; job: string | null }[];
  balance: number;
};

/** A statement to print or mail: what's owed, and a code that opens the pay link. */
export default async function Statement({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, MONEY);
  const { supabase, ws, base, today } = ctx;
  const [{ data }, { data: token }, { data: person }] = await Promise.all([
    supabase.rpc("collection_account", { p_ws: ws.id, p_contact: id }),
    supabase.rpc("pay_link", { p_ws: ws.id, p_contact: id }),
    supabase.from("contacts").select("address").eq("id", id).eq("workspace_id", ws.id).single(),
  ]);
  if (!data || !token) notFound();
  const a = data as unknown as Account;
  const link = `${siteUrl()}/pay/${token}`;
  const qr = await QRCode.toString(link, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#1c2633", light: "#ffffff" } });
  const clinic = ws.industry === "clinic";

  return (
    <>
      <div className="actions no-print" style={{ marginBottom: 16 }}>
        <Link className="back" href={`${base}/collections/${id}`}>
          Back to the account
        </Link>
        <PrintButton label="Print the statement" />
        <ActionButton action={logStatement.bind(null, slug, id)} className="btn ghost small">
          Log it as mailed
        </ActionButton>
      </div>
      <article className="statement">
        <header>
          <div>
            <h1>{ws.name}</h1>
            <p className="small">
              {ws.address ? (
                <>
                  {ws.address}
                  <br />
                </>
              ) : null}
              {ws.phone ? phone(ws.phone) : null}
            </p>
          </div>
          <div style={{ textAlign: "right" }}>
            <p className="small quiet">Statement</p>
            <p>{longDate(today)}</p>
          </div>
        </header>
        <p className="to">
          {a.person.first_name} {a.person.last_name}
          {person?.address ? (
            <>
              <br />
              {person.address}
            </>
          ) : null}
        </p>
        <table className="ledger">
          <thead>
            <tr>
              <th>{clinic ? "Visit" : "Bill"}</th>
              <th>Due</th>
              <th className="num">Charges</th>
              <th className="num">Paid</th>
              <th className="num">Owed</th>
            </tr>
          </thead>
          <tbody>
            {a.bills.map((b) => (
              <tr key={b.id}>
                <td>
                  {clinic ? shortDate(b.issued_on) : `#${b.number ?? ""} ${shortDate(b.issued_on)}`}
                  {!clinic && b.job ? <span className="sub">{b.job}</span> : null}
                </td>
                <td>{b.due_on ? shortDate(b.due_on) : "On receipt"}</td>
                <td className="num">{money(b.total)}</td>
                <td className="num">{Number(b.paid) ? money(b.paid) : ""}</td>
                <td className="num">{money(b.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="due">
          <div>
            <p className="small quiet" style={{ margin: 0 }}>
              Amount due
            </p>
            <b>{money(a.balance)}</b>
            <p className="small" style={{ margin: "10px 0 0" }}>
              Pay online: point your phone&rsquo;s camera at the code, or go to
              <br />
              <span style={{ wordBreak: "break-all" }}>{link}</span>
            </p>
            {ws.phone ? <p className="small">Questions, or to pay by phone: {phone(ws.phone)}</p> : null}
          </div>
          <div className="qr" role="img" aria-label="Code that opens the pay link" dangerouslySetInnerHTML={{ __html: qr }} />
        </div>
      </article>
    </>
  );
}
