import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { money, phone as formatPhone, shortDate } from "@/lib/format";
import { loadPay } from "@/lib/pay";

// The link is the key to the page: it isn't indexed, and it isn't passed on to the sites it links to.
export const metadata: Metadata = { title: "Pay your balance", robots: { index: false, follow: false }, referrer: "no-referrer" };

const say = {
  paid: "Thank you. Your payment went through, and Stripe is emailing your receipt. It shows here within a few minutes.",
  canceled: "No payment was made. You can try again whenever you're ready.",
  demo: "This is a demo business, so no card is charged. A real one opens Stripe's secure checkout here.",
  offline: "Online payment isn't set up for this business yet.",
  amount: "Enter an amount between $0.50 and your balance.",
  error: "Stripe couldn't open the checkout just now. Try again in a minute.",
} as const;

export default async function Pay({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await params;
  const q = await searchParams;
  const v = await loadPay(token);
  if (!v) notFound();
  const b = v.business;
  const balance = Number(v.balance);
  const online = Boolean(v.stripe_account) || b.demo;
  const note = (Object.keys(say) as (keyof typeof say)[]).find((k) => q[k]);
  const plan = v.plan && !v.plan.done && Number(v.plan.next_amount) > 0 && Number(v.plan.next_amount) < balance ? v.plan : null;

  return (
    <main className="front pay">
      {b.demo ? (
        <p className="notice">
          <strong>A demo business.</strong> Nothing here charges a card.
        </p>
      ) : null}
      <header className="front-head">
        <h1>{b.name}</h1>
        <p>
          {b.address ? <span>{b.address}</span> : null}
          {b.phone ? <a href={`tel:${b.phone}`}>{formatPhone(b.phone)}</a> : null}
        </p>
      </header>

      {note ? (
        <p className={`pay-note ${note === "paid" ? "ok" : note === "canceled" || note === "demo" ? "" : "error"}`} role="status">
          {say[note]}
          {note === "offline" && b.phone ? ` Call ${formatPhone(b.phone)} to pay by phone.` : ""}
        </p>
      ) : null}

      {balance > 0 ? (
        <>
          <p className="pay-hi">Hi {v.first_name}, here&rsquo;s what you owe {b.name}.</p>
          <p className="pay-total">
            <span className="small quiet">Your balance</span>
            <b>{money(balance)}</b>
          </p>
          <table className="pay-bills">
            <tbody>
              {v.bills.map((x, i) => (
                <tr key={i}>
                  <td>
                    {x.label}
                    {x.number ? ` ${b.industry === "clinic" ? "" : "#"}${b.industry === "clinic" ? "" : x.number}` : ""}
                    <span className="sub">
                      {b.industry === "clinic" ? `On ${shortDate(x.issued_on)}` : `From ${shortDate(x.issued_on)}`}
                      {x.due_on ? `, due ${shortDate(x.due_on)}` : ""}
                    </span>
                  </td>
                  <td className="num">{money(Number(x.balance))}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {online ? (
            <div className="pay-ways">
              {plan ? (
                <form method="post" action={`/pay/${token}/checkout`}>
                  <input type="hidden" name="amount" value={Number(plan.next_amount).toFixed(2)} />
                  <button className="btn big" type="submit">
                    Pay this month&rsquo;s {money(Number(plan.next_amount))}
                  </button>
                  <span className="small quiet">Your payment plan, due {shortDate(plan.next_due)}</span>
                </form>
              ) : null}
              <form method="post" action={`/pay/${token}/checkout`}>
                <button className={plan ? "btn ghost big" : "btn big"} type="submit">
                  Pay {money(balance)}
                </button>
              </form>
              <details className="fold">
                <summary>Pay a different amount</summary>
                <form method="post" action={`/pay/${token}/checkout`} className="pay-other">
                  <label className="field">
                    Amount
                    <input name="amount" type="number" inputMode="decimal" step="0.01" min="0.50" max={balance.toFixed(2)} required />
                  </label>
                  <button className="btn ghost" type="submit">
                    Continue
                  </button>
                </form>
              </details>
            </div>
          ) : (
            <p className="pay-note">Online payment isn&rsquo;t set up for this business yet.{b.phone ? ` Call ${formatPhone(b.phone)} to pay by phone.` : ""}</p>
          )}
        </>
      ) : (
        <p className="pay-hi">{note === "paid" ? "" : `Hi ${v.first_name}, you're all paid up with ${b.name}. Thank you.`}</p>
      )}

      <footer className="pay-foot small quiet">
        <p>Card payments are handled by Stripe. {b.name} never sees your card number.</p>
        <p>
          Questions about a bill? {b.phone ? <a href={`tel:${b.phone}`}>Call {formatPhone(b.phone)}</a> : `Contact ${b.name}`}.
        </p>
        <p>Runs on StatXD</p>
      </footer>
    </main>
  );
}
