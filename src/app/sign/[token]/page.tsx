import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print";
import { SignForm } from "@/components/sign-form";
import { Signature } from "@/components/signature";
import { declineForm, signForm } from "@/lib/act/sign";
import { dateYear, money, phone as formatPhone, qty } from "@/lib/format";
import { loadSign } from "@/lib/portal";

// The link is the key to the page: it isn't indexed, and it isn't passed on to the sites it links to.
export const metadata: Metadata = { title: "Fill out and sign", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function Sign({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await params;
  const q = await searchParams;
  const v = await loadSign(token);
  if (!v) notFound();
  const b = v.business;
  const s = v.snapshot;
  const estimate = v.kind === "estimate";
  const call = b.phone ? (
    <>
      Call <a href={`tel:${b.phone}`}>{formatPhone(b.phone)}</a>
    </>
  ) : (
    `Contact ${b.name}`
  );

  return (
    <main className="front sign">
      {b.demo ? (
        <p className="notice">
          <strong>A demo business.</strong> Signing here doesn&rsquo;t commit anyone to anything.
        </p>
      ) : null}
      <header className="front-head">
        <h1>{b.name}</h1>
        <p>
          {b.address ? <span>{b.address}</span> : null}
          {b.phone ? <a href={`tel:${b.phone}`}>{formatPhone(b.phone)}</a> : null}
        </p>
      </header>

      <h2 className="sign-title">{v.title}</h2>
      {estimate && s.job ? <p className="sign-sub">For {s.job}</p> : null}

      {v.status === "completed" && v.signed ? (
        <section className="sign-done">
          {q.signed ? <p className="pay-note ok">Thank you, {v.first_name}. {b.name} has it now.</p> : null}
          <Doc v={v} />
          <div className="sign-sealed">
            <Signature method={v.signed.method} path={v.signed.path} name={v.signed.name} />
            <p>
              {v.signed.method ? "Signed" : "Sent"} by <strong>{v.signed.name}</strong> on {dateYear(v.signed.at, b.timezone)} at{" "}
              {new Date(v.signed.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: b.timezone })}
            </p>
            <p className="small quiet seal">Seal {v.signed.hash.slice(0, 16)}…{v.signed.hash.slice(-8)}</p>
          </div>
          <div className="actions no-print">
            <PrintButton label="Print or save a copy" />
            {v.portal ? (
              <Link className="btn ghost" href={`/me/${v.portal}`}>
                Your page with {b.name}
              </Link>
            ) : null}
          </div>
        </section>
      ) : v.status === "declined" ? (
        <p className="pay-note">You declined this. {b.name} has been told. Changed your mind? {call}.</p>
      ) : v.status === "void" ? (
        <p className="pay-note">{b.name} called this one off, so there&rsquo;s nothing to sign. {call} with questions.</p>
      ) : v.status === "expired" ? (
        <p className="pay-note">This link has expired. {call} for a new one.</p>
      ) : (
        <>
          <p className="sign-hi">
            Hi {v.first_name}.{" "}
            {s.intro || (estimate ? "Look it over, and sign below to accept it." : "Fill this out, then sign at the bottom.")}
          </p>
          {estimate ? <Doc v={v} /> : null}
          {!estimate && s.body ? (
            <section className="sign-terms" aria-label="What you're agreeing to">
              {s.body.split(/\n{2,}/).map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </section>
          ) : null}
          <SignForm
            fields={s.fields ?? []}
            needsSignature={s.needs_signature}
            fullName={v.full_name}
            business={b.name}
            estimate={estimate}
            sign={signForm.bind(null, token)}
            decline={estimate ? declineForm.bind(null, token) : undefined}
          />
        </>
      )}

      <footer className="pay-foot small quiet no-print">
        <p>Questions? {call}.</p>
        <p>Runs on StatXD</p>
      </footer>
    </main>
  );
}

/** The document itself: an estimate's lines and total, or a form's terms. */
function Doc({ v }: { v: NonNullable<Awaited<ReturnType<typeof loadSign>>> }) {
  const s = v.snapshot;
  if (v.kind !== "estimate")
    return s.body ? (
      <section className="sign-terms">
        {s.body.split(/\n{2,}/).map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </section>
    ) : null;
  return (
    <section className="sign-estimate">
      <table className="pay-bills">
        <tbody>
          {(s.lines ?? []).map((l, i) => (
            <tr key={i}>
              <td>
                {l.description}
                {Number(l.qty) !== 1 ? <span className="sub">{`${qty(Number(l.qty))} × ${money(Number(l.unit_price))}`}</span> : null}
              </td>
              <td className="num">{money(Number(l.amount))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {Number(s.tax) > 0 ? (
            <>
              <tr>
                <td>Subtotal</td>
                <td className="num">{money(Number(s.subtotal))}</td>
              </tr>
              <tr>
                <td>Sales tax</td>
                <td className="num">{money(Number(s.tax))}</td>
              </tr>
            </>
          ) : null}
          <tr className="total">
            <td>Total</td>
            <td className="num">{money(Number(s.total))}</td>
          </tr>
        </tfoot>
      </table>
      {s.contract ? (
        <p className="sign-notes">
          The contract so far is {money(Number(s.contract.before))}. With this change order it comes to <strong>{money(Number(s.contract.after))}</strong>.
        </p>
      ) : null}
      {s.schedule?.length ? (
        <div className="sign-schedule">
          <h3>How it&rsquo;s paid</h3>
          <table className="pay-bills">
            <tbody>
              {s.schedule.map((p, i) => (
                <tr key={i}>
                  <td>
                    {p.title}
                    <span className="sub">
                      {DUE[p.due] ?? p.due}, {Number(p.percent)}%
                    </span>
                  </td>
                  <td className="num">{money(Number(p.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {Number(s.retainage) ? <p className="small">{Number(s.retainage)}% of each payment is held back as retainage and paid when the work is complete.</p> : null}
        </div>
      ) : null}
      {s.notes && s.notes.trim() !== (s.job ?? "").trim() ? <p className="sign-notes">{s.notes}</p> : null}
      {s.body ? <p className="sign-terms one">{s.body}</p> : null}
    </section>
  );
}

const DUE: Record<string, string> = { signing: "Due at signing", start: "Due when work starts", milestone: "Due at a milestone", completion: "Due at completion" };
