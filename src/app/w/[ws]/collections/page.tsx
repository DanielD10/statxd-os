import type { Metadata } from "next";
import Link from "next/link";
import { saveReminders } from "@/lib/act/collections";
import { MONEY } from "@/lib/act/run";
import { ActionForm, Submit } from "@/components/forms";
import { money, moneyRound, phone, plural, shortDate } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Collections" };

type Row = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  opted_out: boolean;
  balance: number;
  oldest_due: string;
  late: number;
  bills: number;
  stage: "open" | "promised" | "plan" | "paused" | "agency";
  flag: "broken_promise" | "plan_behind" | "agency_due" | "call" | "late" | "promised" | "plan" | "paused" | "agency" | "current";
  promised_amount: number | null;
  promised_on: string | null;
  paused_until: string | null;
  pause_reason: string;
  agency: string;
  last_contact_at: string | null;
  last_event: { kind: string; outcome: string; at: string; body: string } | null;
  plan: { next_amount: number; next_due: string; behind: boolean; paid: number; total: number; done: boolean } | null;
  next_reminder: string | null;
};

type Collections = {
  today: string;
  settings: { reminders_on: boolean; steps: number[]; min_balance: number; agency_after: number; started_on: string } | null;
  total: number;
  accounts: number;
  late_total: number;
  buckets: [number, number, number, number, number];
  promised_week: number;
  counts: { work: number; promised: number; plan: number; paused: number; agency: number };
  rows: Row[];
};

const VIEWS = [
  { key: "work", label: "To work" },
  { key: "promised", label: "Promised" },
  { key: "plan", label: "Plans" },
  { key: "paused", label: "Paused" },
  { key: "agency", label: "With an agency" },
  { key: "all", label: "Everyone" },
] as const;

const EVENT: Record<string, string> = {
  call: "Call",
  text: "Text",
  email: "Email",
  letter: "Letter",
  statement: "Statement",
  reminder: "Reminder text",
  promise: "Promise",
  plan: "Plan set",
  plan_cancelled: "Plan cancelled",
  paused: "Paused",
  resumed: "Reminders back on",
  agency: "Sent to an agency",
  write_off: "Written off",
  payment: "Paid online",
  note: "Note",
};

const OUTCOME: Record<string, string> = { no_answer: "no answer", left_message: "left a message", talked: "talked", wrong_number: "wrong number", promised: "promised", disputed: "disputed", refused: "refused" };

/** What to do about this account, in a line. */
function why(r: Row, agencyAfter: number): { text: string; urgent?: boolean; todo?: boolean } {
  switch (r.flag) {
    case "broken_promise":
      return { text: `Promised ${money(r.promised_amount)} by ${shortDate(r.promised_on)}, and it hasn't come in`, urgent: true };
    case "plan_behind":
      return { text: `Behind on their plan: ${money(r.plan?.next_amount)} was due ${shortDate(r.plan?.next_due)}`, urgent: true };
    case "agency_due":
      return { text: `Past your ${agencyAfter}-day line: call once more, then an agency`, todo: true };
    case "call":
      return { text: r.last_contact_at ? `Time for a call: nobody has reached them since ${shortDate(r.last_contact_at)}` : "Time for a call: nobody has reached them yet", todo: true };
    case "promised":
      return { text: `Promised ${money(r.promised_amount)} by ${shortDate(r.promised_on)}` };
    case "plan":
      return { text: r.plan ? `On a plan: ${money(r.plan.next_amount)} due ${shortDate(r.plan.next_due)}` : "On a plan" };
    case "paused":
      return { text: `Paused until ${shortDate(r.paused_until)}${r.pause_reason ? `: ${r.pause_reason.toLowerCase()}` : ""}` };
    case "agency":
      return { text: `With ${r.agency || "an agency"}` };
    case "late":
      return { text: `${plural(r.late, "day")} late` };
    default:
      return { text: r.late === 0 ? "Due today" : `Due ${shortDate(r.oldest_due)}` };
  }
}

export default async function CollectionsPage({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ show?: string }> }) {
  const { ws: slug } = await params;
  const { show = "work" } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, MONEY);
  const { supabase, ws, base, role, words } = ctx;
  const [{ data, error }, { data: cards }] = await Promise.all([
    supabase.rpc("collections", { p_ws: ws.id }),
    supabase.from("saved_cards").select("contact_id, status, autopay").eq("workspace_id", ws.id).in("status", ["active", "failing"]),
  ]);
  if (error) throw new Error(error.message);
  const card = new Map((cards ?? []).map((k) => [k.contact_id, k]));
  const c = data as unknown as Collections;
  const s = c.settings;
  const agencyAfter = s?.agency_after ?? 90;
  const rows = c.rows.filter((r) =>
    show === "work"
      ? ["broken_promise", "plan_behind", "agency_due", "call"].includes(r.flag)
      : show === "all"
        ? true
        : r.stage === show,
  );
  const count = (k: string) => (k === "all" ? c.accounts : c.counts[k as keyof Collections["counts"]]);
  const canSet = role === "owner" || role === "manager" || role === "billing";
  const buckets = ["Not due yet", "1 to 30 days late", "31 to 60", "61 to 90", "Over 90"];

  return (
    <>
      <div className="head">
        <div>
          <h1>Collections</h1>
          <p className="lede">
            {c.accounts
              ? `${moneyRound(c.total)} is owed by ${plural(c.accounts, words.person, `${words.person}s`)}${c.late_total > 0 ? `, ${moneyRound(c.late_total)} of it late` : ""}.${c.promised_week > 0 ? ` ${moneyRound(c.promised_week)} is promised this week.` : ""}`
              : "Nobody owes anything right now."}
          </p>
        </div>
        <div className="actions">
          <Link className="btn ghost" href={`${base}/billing`}>
            {words.billing}
          </Link>
        </div>
      </div>

      <dl className="figures aging">
        {buckets.map((label, i) => (
          <div key={label} className={i >= 3 && c.buckets[i] > 0 ? "warn" : undefined}>
            <dt>{label}</dt>
            <dd>{moneyRound(c.buckets[i])}</dd>
          </div>
        ))}
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <nav className="actions" aria-label="Show" style={{ marginBottom: 12 }}>
            {VIEWS.map((v) => (
              <Link key={v.key} href={`${base}/collections?show=${v.key}`} className={`btn small ${show === v.key ? "" : "ghost"}`} aria-current={show === v.key ? "page" : undefined}>
                {v.label}
                {count(v.key) ? <span className="count">{count(v.key)}</span> : null}
              </Link>
            ))}
          </nav>
          {rows.length ? (
            <ul className="lines collect">
              {rows.slice(0, 200).map((r) => {
                const w = why(r, agencyAfter);
                return (
                  <li key={r.id}>
                    <span>
                      <Link href={`${base}/collections/${r.id}`}>
                        <b>{r.name}</b>
                      </Link>
                      {card.get(r.id) ? (
                        <span className={`tag ${card.get(r.id)!.status === "failing" ? "bad" : card.get(r.id)!.autopay ? "ok" : "off"}`} style={{ marginLeft: 8 }}>
                          {card.get(r.id)!.status === "failing" ? "Card declined" : card.get(r.id)!.autopay ? "Autopay" : "Card on file"}
                        </span>
                      ) : null}
                      <span className={`sub${w.urgent ? " urgent" : w.todo ? " todo" : ""}`}>{w.text}</span>
                      <span className="sub">
                        {r.last_event
                          ? `Last: ${EVENT[r.last_event.kind] ?? r.last_event.kind}${r.last_event.outcome ? `, ${OUTCOME[r.last_event.outcome] ?? r.last_event.outcome}` : ""}, ${shortDate(r.last_event.at)}`
                          : "Nothing logged yet"}
                        {r.next_reminder ? `. Next reminder ${shortDate(r.next_reminder)}` : ""}
                        {r.opted_out ? ". Texted STOP" : ""}
                      </span>
                    </span>
                    <span className="end">
                      <b>{money(r.balance)}</b>
                      <span className="sub">{r.late > 0 ? `${r.late} days late` : r.late === 0 ? "due today" : "not due yet"}</span>
                      {r.phone ? (
                        <a className="sub" href={`tel:${r.phone}`}>
                          {phone(r.phone)}
                        </a>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="empty">
              {show === "work"
                ? "Nothing needs a call right now. Reminders are handling the rest."
                : show === "all"
                  ? "Nobody owes anything right now."
                  : "Nobody here right now."}
            </p>
          )}
          {rows.length > 200 ? <p className="small quiet">Showing the first 200, most urgent first.</p> : null}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Reminders</h2>
              <span className="aside">{s?.reminders_on ? "On" : "Off"}</span>
            </div>
            <p className="small" style={{ marginTop: 0 }}>
              {s?.reminders_on
                ? `StatXD texts each ${words.person} their balance and pay link ${describeSteps(s.steps)}. A promise, a plan, a pause or an agency stops them.`
                : `When they're on, StatXD texts each ${words.person} their balance and pay link on the days you pick.`}
            </p>
            {canSet ? (
              <details className="fold">
                <summary>Change the schedule</summary>
                <ActionForm action={saveReminders.bind(null, slug)} reset={false}>
                  <label className="check">
                    <input type="checkbox" name="reminders_on" defaultChecked={s?.reminders_on ?? false} /> Send reminders by text
                  </label>
                  <label className="field">
                    Days from the due date
                    <input name="steps" defaultValue={(s?.steps ?? [-3, 0, 7, 14, 30, 45, 60]).join(", ")} inputMode="numeric" />
                    <span className="hint">-3 is three days before it&rsquo;s due, 0 the day it&rsquo;s due, 30 a month late.</span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      Smallest balance
                      <input name="min_balance" type="number" min="0" step="1" defaultValue={s?.min_balance ?? 5} />
                    </label>
                    <label className="field">
                      Agency after (days)
                      <input name="agency_after" type="number" min="30" max="365" step="1" defaultValue={agencyAfter} />
                    </label>
                  </div>
                  <div className="form-foot">
                    <Submit className="btn ghost">Save</Submit>
                  </div>
                </ActionForm>
              </details>
            ) : null}
          </section>
          <section className="section">
            <div className="section-head">
              <h2>How it works</h2>
            </div>
            <ul className="plain-list small">
              <li>Everyone gets one pay link for everything they owe. Paying online posts to their bills by itself.</li>
              <li>Reminders go out on the schedule above, between 8 AM and 8 PM, and stop the moment they pay.</li>
              <li>A promise or a plan that slips shows up under To work, with their number to call.</li>
            </ul>
          </section>
        </aside>
      </div>
    </>
  );
}

function describeSteps(steps: number[]) {
  const before = steps.filter((x) => x < 0).map((x) => -x);
  const late = steps.filter((x) => x > 0);
  const parts: string[] = [];
  if (before.length) parts.push(`${before.join(" and ")} day${before.length === 1 && before[0] === 1 ? "" : "s"} before it's due`);
  if (steps.includes(0)) parts.push("on the due date");
  if (late.length) parts.push(`${late.length > 1 ? `${late.slice(0, -1).join(", ")} and ${late.at(-1)}` : late[0]} days late`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
}
