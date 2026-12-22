import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { collectionAction, textPayLink } from "@/lib/act/collections";
import { chargeCardOnFile, setCard, textAutopayLink } from "@/lib/act/cards";
import { CHARGE_KIND, CHARGE_STATUS, cardName } from "@/lib/card-text";
import { MONEY } from "@/lib/act/run";
import { ActionButton, ActionForm, CopyLink, Submit } from "@/components/forms";
import { ReplyBox } from "@/components/reply-box";
import { aiOffered } from "@/lib/aide/gate";
import { Writing, WritingArea } from "@/components/writing";
import { addDays, dateYear, money, phone, plural, shortDate } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { loadWorkspace, requireRole } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Account" };

type Account = {
  today: string;
  person: { id: string; first_name: string; last_name: string; phone: string | null; email: string | null; lang: string; opted_out: boolean };
  account: { stage: string; promised_amount?: number | null; promised_on?: string | null; paused_until?: string | null; pause_reason?: string; agency?: string; agency_on?: string | null };
  bills: { id: string; number: number | null; kind: string; issued_on: string; due_on: string | null; total: number; paid: number; balance: number; late: number; job: string | null }[];
  balance: number;
  plan: { paid: number; left: number; count: number; covered: number; installment: number; every: string; next_due: string; next_amount: number; behind: boolean; total: number; done: boolean } | null;
  events: { kind: string; outcome: string; body: string; amount: number | null; on_date: string | null; by: string; at: string }[];
};

const KIND: Record<string, string> = {
  call: "Call",
  text: "Text",
  email: "Email",
  letter: "Letter",
  statement: "Statement",
  reminder: "Reminder",
  promise: "Promised to pay",
  plan: "Payment plan",
  plan_cancelled: "Plan cancelled",
  paused: "Reminders paused",
  resumed: "Reminders back on",
  agency: "Sent to an agency",
  write_off: "Written off",
  payment: "Payment",
  note: "Note",
  autopay: "Autopay",
};
const OUTCOME: Record<string, string> = { no_answer: "No answer", left_message: "Left a message", talked: "Talked", wrong_number: "Wrong number", promised: "", disputed: "Disputed it", refused: "Refused to pay" };
const EVERY: Record<string, string> = { week: "a week", "2weeks": "every two weeks", month: "a month" };
const STAGE: Record<string, [string, string]> = {
  open: ["Owes", ""],
  promised: ["Promised", "wait"],
  plan: ["On a plan", "wait"],
  paused: ["Paused", "off"],
  agency: ["With an agency", "off"],
  closed: ["Paid up", "ok"],
};

export default async function AccountPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, MONEY);
  const { supabase, ws, base, role, today } = ctx;
  const [{ data, error }, { data: token }, { data: card }, { data: charges }] = await Promise.all([
    supabase.rpc("collection_account", { p_ws: ws.id, p_contact: id }),
    supabase.rpc("pay_link", { p_ws: ws.id, p_contact: id }),
    supabase.from("saved_cards").select("id, brand, last4, exp_month, exp_year, autopay, status, last_error, created_at, consent:autopay_consents(terms, at, ip)").eq("contact_id", id).in("status", ["active", "failing"]).maybeSingle(),
    supabase.from("card_charges").select("id, kind, amount, status, error, created_at").eq("contact_id", id).order("created_at", { ascending: false }).limit(5),
  ]);
  if (error || !data) notFound();
  const a = data as unknown as Account;
  const p = a.person;
  const name = `${p.first_name} ${p.last_name}`.trim();
  const balance = Number(a.balance);
  const oldest = a.bills[0];
  const stage = balance <= 0 ? "closed" : a.account.stage === "paused" && a.account.paused_until && a.account.paused_until < today ? "open" : a.account.stage;
  const lead = role === "owner" || role === "manager" || role === "billing";
  const act = (kind: string) => collectionAction.bind(null, slug, id, kind);
  const link = token ? `${siteUrl()}/pay/${token}` : null;
  const writing = await writingSetup(ctx, [p.first_name, p.last_name]);
  const ai = await aiOffered(ctx);
  const { data: recent } = await supabase.from("messages").select("id, direction, body, created_at").eq("contact_id", id).order("created_at", { ascending: false }).limit(3);

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/collections`}>
            Collections
          </Link>
          <h1>
            {name}
            <span className={`tag stage ${STAGE[stage]?.[1] ?? ""}`}>{STAGE[stage]?.[0] ?? stage}</span>
          </h1>
          <p className="lede">
            {balance > 0
              ? `Owes ${money(balance)} on ${plural(a.bills.length, "bill")}${oldest && oldest.late > 0 ? `, the oldest ${oldest.late} days late` : ""}.`
              : `Doesn't owe anything right now.`}
            {stage === "promised" && a.account.promised_on ? ` Promised ${money(a.account.promised_amount)} by ${shortDate(a.account.promised_on)}.` : ""}
            {stage === "promised" && a.account.promised_on && a.account.promised_on < today ? <b className="error-text"> It hasn&rsquo;t come in.</b> : null}
            {stage === "paused" && a.account.paused_until ? ` Reminders paused until ${shortDate(a.account.paused_until)}${a.account.pause_reason ? ` (${a.account.pause_reason.toLowerCase()})` : ""}.` : ""}
            {stage === "agency" ? ` With ${a.account.agency} since ${shortDate(a.account.agency_on)}.` : ""}
          </p>
          <p className="small">
            {p.phone ? <a href={`tel:${p.phone}`}>{phone(p.phone)}</a> : "No phone on file"}
            {p.email ? (
              <>
                {" · "}
                <a href={`mailto:${p.email}`}>{p.email}</a>
              </>
            ) : null}
            {p.opted_out ? <span className="tag off" style={{ marginLeft: 8 }}>texted STOP</span> : null}
            {" · "}
            <Link href={`${base}/people/${id}`}>Their record</Link>
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {a.bills.length ? (
            <section className="section">
              <div className="section-head">
                <h2>What they owe</h2>
                <span className="aside">{money(balance)}</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Bill</th>
                      <th>Date</th>
                      <th>Due</th>
                      <th className="num">Total</th>
                      <th className="num">Paid</th>
                      <th className="num">Owed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.bills.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <Link href={`${base}/billing/${b.id}`}>{b.number ? `#${b.number}` : b.kind}</Link>
                          {b.job ? <span className="sub">{b.job}</span> : null}
                        </td>
                        <td>{shortDate(b.issued_on)}</td>
                        <td className={b.late > 0 ? "neg" : undefined}>
                          {b.due_on ? shortDate(b.due_on) : "On receipt"}
                          {b.late > 0 ? <span className="sub">{b.late} days late</span> : null}
                        </td>
                        <td className="num">{money(b.total)}</td>
                        <td className="num">{Number(b.paid) ? money(b.paid) : ""}</td>
                        <td className="num">
                          <b>{money(b.balance)}</b>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {a.plan && !a.plan.done ? (
            <section className="section">
              <div className="section-head">
                <h2>Payment plan</h2>
                <span className="aside">
                  {plural(a.plan.count, "payment")} of {money(a.plan.installment)} {EVERY[a.plan.every]}
                </span>
              </div>
              <p style={{ marginTop: 0 }}>
                {money(a.plan.paid)} paid of {money(a.plan.total)}. Next: <b>{money(a.plan.next_amount)}</b> due {shortDate(a.plan.next_due)}
                {a.plan.behind ? <span className="tag" style={{ marginLeft: 8, color: "var(--danger)" }}>behind</span> : null}
              </p>
              <div className="meter" aria-hidden="true">
                <span style={{ width: `${Math.min(100, (Number(a.plan.paid) / Number(a.plan.total)) * 100)}%` }} />
              </div>
            </section>
          ) : null}

          <section className="section">
            <div className="section-head">
              <h2>History</h2>
            </div>
            {a.events.length ? (
              <ol className="timeline">
                {a.events.map((e, i) => (
                  <li key={i} className={e.kind === "payment" ? "money" : undefined}>
                    <time dateTime={e.at}>{dateYear(e.at, ws.timezone)}</time>
                    <span className="what">
                      <b>{e.kind === "payment" ? e.body : (KIND[e.kind] ?? e.kind)}</b>
                      {e.kind === "call" && OUTCOME[e.outcome] ? `: ${OUTCOME[e.outcome].toLowerCase()}` : ""}
                      {e.kind === "promise" && e.on_date ? ` by ${shortDate(e.on_date)}` : ""}
                      {e.kind === "paused" && e.on_date ? ` until ${shortDate(e.on_date)}` : ""}
                      {e.kind !== "payment" && e.body ? <span className="sub">{e.body}</span> : null}
                      {e.by && e.by !== "StatXD" ? <span className="sub small quiet">{e.by}</span> : null}
                    </span>
                    <span className="amt">{e.amount != null && ["payment", "promise", "write_off", "agency"].includes(e.kind) ? money(e.amount) : ""}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="empty">Nothing yet. Calls, texts, promises and payments show up here.</p>
            )}
          </section>
        </div>

        <aside>
          <section className="section" id="card">
            <div className="section-head">
              <h2>Card on file</h2>
              {card ? <span className={`tag ${card.status === "failing" ? "bad" : card.autopay ? "ok" : "off"}`}>{card.status === "failing" ? "Declined" : card.autopay ? "Autopay on" : "Autopay off"}</span> : null}
            </div>
            {card ? (
              <>
                <p className="small" style={{ marginTop: 0 }}>
                  <strong>{cardName(card)}</strong>
                  <span className="sub">
                    {card.status === "failing"
                      ? `Autopay stopped after a decline: ${card.last_error ?? "declined"}. They were texted their pay link to update it.`
                      : card.autopay
                        ? "Bills are charged on their due date, and payment plan installments when they come due."
                        : "On file. Charged only when they say so."}
                  </span>
                </p>
                {card.consent ? (
                  <details className="fold small-fold">
                    <summary>What they agreed to, {dateYear(card.consent.at, ws.timezone)}</summary>
                    <p className="small quiet">
                      {card.consent.terms}
                      {card.consent.ip ? ` Agreed from ${card.consent.ip}.` : ""}
                    </p>
                  </details>
                ) : null}
                {/* Kept on the page when the balance reaches zero, so the answer to the last charge stays readable. */}
                <ActionForm action={chargeCardOnFile.bind(null, slug, id)} className="form tight">
                  {balance > 0 ? (
                    <>
                      <div className="inline">
                        <label className="field">
                          Charge now
                          <input name="amount" type="number" inputMode="decimal" step="0.01" min="0.50" max={balance.toFixed(2)} defaultValue={balance.toFixed(2)} required />
                        </label>
                      </div>
                      <label className="check">
                        <input type="checkbox" name="ok" value="yes" required />
                        <span>{p.first_name} said yes to this charge</span>
                      </label>
                      <div>
                        <Submit className="btn small" busy="Charging…">
                          Charge the card
                        </Submit>
                      </div>
                    </>
                  ) : (
                    <p className="small quiet" style={{ margin: 0 }}>
                      Nothing to charge: {p.first_name} is paid up.
                    </p>
                  )}
                </ActionForm>
                <div className="actions" style={{ marginTop: 10 }}>
                  <ActionButton action={setCard.bind(null, slug, card.id, !card.autopay || card.status === "failing", false)} className="btn ghost small" busy="Saving…">
                    {card.autopay && card.status !== "failing" ? "Turn autopay off" : "Turn autopay on"}
                  </ActionButton>
                  <ActionButton action={setCard.bind(null, slug, card.id, false, true)} className="btn ghost small" busy="Removing…" confirm={`Remove ${cardName(card, false)}? Nothing more is charged to it.`}>
                    Remove the card
                  </ActionButton>
                </div>
              </>
            ) : (
              <>
                <p className="small" style={{ marginTop: 0 }}>
                  No card saved. {p.first_name} can save one from their pay link and turn on autopay: bills are then charged on their due date.
                </p>
                {p.phone && !p.opted_out ? (
                  <ActionButton action={textAutopayLink.bind(null, slug, id)} className="btn ghost small" busy="Texting…">
                    Text them the link to save a card
                  </ActionButton>
                ) : null}
              </>
            )}
            {charges?.length ? (
              <ul className="lines charges">
                {charges.map((c) => (
                  <li key={c.id}>
                    <span>
                      {CHARGE_KIND[c.kind]} {dateYear(c.created_at, ws.timezone)}
                      {c.status === "failed" && c.error ? <span className="sub">{c.error}</span> : null}
                    </span>
                    <span className="end">
                      {money(Number(c.amount))} <span className={`tag ${c.status === "succeeded" ? "ok" : c.status === "failed" ? "bad" : c.status === "cancelled" ? "off" : "wait"}`}>{CHARGE_STATUS[c.status]}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          {balance > 0 && link ? (
            <section className="section">
              <div className="section-head">
                <h2>Pay link</h2>
              </div>
              <p className="small" style={{ marginTop: 0 }}>
                One link pays everything they owe, by card, on any phone.
              </p>
              <CopyLink url={link} label="Pay link" />
              <div className="actions" style={{ marginTop: 10 }}>
                {p.phone && !p.opted_out ? (
                  <ActionButton action={textPayLink.bind(null, slug, id)} className="btn small" busy="Texting…">
                    Text it to them
                  </ActionButton>
                ) : null}
                <Link className="btn ghost small" href={`${base}/collections/${id}/statement`}>
                  Print a statement
                </Link>
              </div>
            </section>
          ) : null}

          {balance > 0 && !p.opted_out && (p.phone || p.email) && stage !== "agency" ? (
            <section className="section">
              <div className="section-head">
                <h2>Message them</h2>
                <Link href={`${base}/inbox?c=${id}`} className="aside">
                  The whole conversation
                </Link>
              </div>
              {recent?.length ? (
                <ol className="bubbles compact">
                  {[...recent].reverse().map((m) => (
                    <li key={m.id} className={m.direction === "in" ? "in" : "out"}>
                      <p>{m.body}</p>
                    </li>
                  ))}
                </ol>
              ) : null}
              <ReplyBox
                slug={slug}
                contactId={id}
                canEmail={Boolean(p.email)}
                ready={ai}
                writing={writing}
                purpose="collections"
                placeholder={ai ? "Write to them, or let AIDE draft it" : "Write to them"}
              />
            </section>
          ) : null}

          {balance > 0 ? (
            <section className="section">
              <div className="section-head">
                <h2>Log what happened</h2>
              </div>
              <details className="fold" open>
                <summary>A call</summary>
                <ActionForm action={act("call")}>
                  <label className="field">
                    How it went
                    <select name="outcome" defaultValue="talked">
                      <option value="talked">Talked to them</option>
                      <option value="left_message">Left a message</option>
                      <option value="no_answer">No answer</option>
                      <option value="wrong_number">Wrong number</option>
                      <option value="disputed">They dispute it</option>
                      <option value="refused">They won&rsquo;t pay</option>
                    </select>
                  </label>
                  <Writing setup={writing}>
                    <WritingArea name="note" label="What was said" rows={2} />
                  </Writing>
                  <div className="form-foot">
                    <Submit className="btn ghost small">Log the call</Submit>
                  </div>
                </ActionForm>
              </details>
              <details className="fold">
                <summary>A promise to pay</summary>
                <ActionForm action={act("promise")}>
                  <div className="grid-2">
                    <label className="field">
                      How much
                      <input name="amount" type="number" step="0.01" min="0.01" max={balance} defaultValue={balance.toFixed(2)} required />
                    </label>
                    <label className="field">
                      By
                      <input name="on_date" type="date" min={today} max={addDays(today, 60)} defaultValue={addDays(today, 7)} required />
                    </label>
                  </div>
                  <div className="form-foot">
                    <Submit className="btn ghost small">Log the promise</Submit>
                  </div>
                </ActionForm>
              </details>
              <details className="fold">
                <summary>{a.plan && !a.plan.done ? "A new payment plan" : "A payment plan"}</summary>
                <ActionForm action={act("plan")}>
                  <div className="grid-2">
                    <label className="field">
                      Each payment
                      <input name="installment" type="number" step="0.01" min="1" max={balance} defaultValue={Math.max(1, Math.ceil(balance / 4)).toFixed(2)} required />
                    </label>
                    <label className="field">
                      How often
                      <select name="every" defaultValue="month">
                        <option value="week">Every week</option>
                        <option value="2weeks">Every two weeks</option>
                        <option value="month">Every month</option>
                      </select>
                    </label>
                  </div>
                  <label className="field">
                    First payment
                    <input name="starts_on" type="date" min={today} max={addDays(today, 60)} defaultValue={addDays(today, 7)} required />
                    <span className="hint">The plan covers today&rsquo;s balance, {money(balance)}. Each payment gets a reminder with the pay link.</span>
                  </label>
                  <div className="form-foot">
                    <Submit className="btn ghost small">Set the plan</Submit>
                  </div>
                </ActionForm>
                {a.plan && !a.plan.done ? (
                  <ActionForm action={act("cancel_plan")} className="form" confirm="Cancel the payment plan?">
                    <Submit className="linkish small">Cancel the current plan</Submit>
                  </ActionForm>
                ) : null}
              </details>
              <details className="fold">
                <summary>A note</summary>
                <ActionForm action={act("note")}>
                  <Writing setup={writing}>
                    <WritingArea name="note" label="Note" hideLabel rows={2} required />
                  </Writing>
                  <div className="form-foot">
                    <Submit className="btn ghost small">Add the note</Submit>
                  </div>
                </ActionForm>
              </details>
            </section>
          ) : null}

          {balance > 0 ? (
            <section className="section">
              <div className="section-head">
                <h2>Reminders</h2>
              </div>
              {stage === "paused" || stage === "agency" ? (
                <ActionForm action={act("resume")} className="form">
                  <p className="small" style={{ marginTop: 0 }}>
                    {stage === "agency" ? "Took it back from the agency? Put them on the regular reminders again." : "Ready to remind them again?"}
                  </p>
                  <Submit className="btn ghost small">Turn reminders back on</Submit>
                </ActionForm>
              ) : (
                <details className="fold">
                  <summary>Pause reminders</summary>
                  <ActionForm action={act("pause")}>
                    <div className="grid-2">
                      <label className="field">
                        Why
                        <select name="reason" defaultValue={ws.industry === "clinic" ? "Insurance is reprocessing the claim" : "Waiting on their payment"}>
                          {ws.industry === "clinic" ? <option>Insurance is reprocessing the claim</option> : null}
                          <option>Waiting on their payment</option>
                          <option>Disputed</option>
                          <option>Hardship</option>
                          <option>Other</option>
                        </select>
                      </label>
                      <label className="field">
                        Until
                        <input name="until" type="date" min={addDays(today, 1)} max={addDays(today, 120)} defaultValue={addDays(today, 14)} required />
                      </label>
                    </div>
                    <div className="form-foot">
                      <Submit className="btn ghost small">Pause</Submit>
                    </div>
                  </ActionForm>
                </details>
              )}
              {lead && stage !== "agency" ? (
                <details className="fold">
                  <summary>Send to a collection agency</summary>
                  <ActionForm action={act("agency")} confirm="Send this account to the agency? StatXD stops reminding them.">
                    <label className="field">
                      Agency
                      <input name="agency" required maxLength={80} placeholder="Lone Star Recovery Services" />
                    </label>
                    <div className="form-foot">
                      <Submit className="btn ghost small">Send it</Submit>
                    </div>
                  </ActionForm>
                </details>
              ) : null}
              {lead ? (
                <details className="fold">
                  <summary>Write off the balance</summary>
                  <ActionForm action={act("write_off")} confirm={`Write off ${money(balance)}? Their bills close without the money coming in.`}>
                    <label className="field">
                      Why
                      <input name="note" required maxLength={300} placeholder="Under $10, not worth chasing" />
                    </label>
                    <div className="form-foot">
                      <Submit className="btn ghost small">Write off {money(balance)}</Submit>
                    </div>
                  </ActionForm>
                </details>
              ) : null}
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
