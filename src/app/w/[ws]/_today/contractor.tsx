import Link from "next/link";
import { dayBounds, daysBetween, fullName, longDate, money, moneyRound, plural, shortDate, time } from "@/lib/format";
import { openInvoices, todaysAppointments } from "@/lib/queries";
import type { Ctx } from "@/lib/workspace";
import { Messages, StockWaiting } from "./shared";
import { AideBrief } from "@/components/aide-brief";
import { WorthALook } from "@/components/worth-a-look";

export const STAGES = [
  { key: "lead", label: "Leads" },
  { key: "estimating", label: "Estimating" },
  { key: "scheduled", label: "Scheduled" },
  { key: "in_progress", label: "Underway" },
  { key: "punch_list", label: "Punch list" },
  { key: "complete", label: "Complete" },
  { key: "lost", label: "Lost" },
] as const;

/** The same stages, in each trade's own words. */
const STAGE_WORDS: Partial<Record<string, Record<string, string>>> = {
  auto: { lead: "Waiting", estimating: "Quoting", scheduled: "Approved", in_progress: "In the bay", punch_list: "Ready for pickup", complete: "Picked up", lost: "Declined" },
  home_services: { lead: "New calls", estimating: "Quoting", scheduled: "Scheduled", in_progress: "On site", punch_list: "Follow-up", complete: "Done", lost: "Lost" },
};

export function stagesFor(industry: string) {
  const w = STAGE_WORDS[industry] ?? {};
  return STAGES.map((s) => ({ key: s.key, label: w[s.key] ?? s.label }));
}

export async function TodayContractor({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, today, words } = ctx;
  const job = words.job ?? { one: "job", many: "jobs" };
  const Cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const monthStart = `${today.slice(0, 8)}01`;
  const [{ data: jobs }, owed, { appts }, { data: estimates }, { data: paidThisMonth }] = await Promise.all([
    supabase.from("jobs").select("id, number, title, stage, value, starts_on, contact:contacts(first_name, last_name)").eq("workspace_id", ws.id),
    openInvoices(ctx),
    todaysAppointments(ctx),
    supabase
      .from("invoices")
      .select("id, number, total, issued_on, job:jobs(id, title), contact:contacts(first_name, last_name)")
      .eq("workspace_id", ws.id)
      .eq("kind", "estimate")
      .eq("status", "open")
      .order("issued_on"),
    supabase.from("payments").select("amount").eq("workspace_id", ws.id).not("method", "in", "(write_off,gift_card)").gte("received_at", dayBounds(monthStart, ws.timezone).start.toISOString()),
  ]);
  const all = jobs ?? [];
  const by = (k: string) => all.filter((j) => j.stage === k);
  const underway = [...by("in_progress"), ...by("punch_list")];
  const pipeline = [...by("lead"), ...by("estimating"), ...by("scheduled")].reduce((s, j) => s + Number(j.value), 0);
  const owedTotal = owed.reduce((s, i) => s + Number(i.total) - Number(i.paid), 0);
  const overdue = owed.filter((i) => i.due_on && i.due_on < today);
  const collected = (paidThisMonth ?? []).reduce((s, p) => s + Number(p.amount), 0);
  const live = appts.filter((a) => a.status !== "cancelled");

  return (
    <>
      <div className="head">
        <div>
          <h1>{longDate(today)}</h1>
          <p className="lede">
            {plural(underway.length, job.one, job.many)} underway, {moneyRound(pipeline)} in the pipeline, and {moneyRound(owedTotal)} waiting to be paid.
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/jobs?new=1`}>
            Add a {job.one}
          </Link>
          <Link className="btn ghost" href={`${base}/jobs`}>
            Open the {job.one} board
          </Link>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Underway</dt>
          <dd>{underway.length}</dd>
        </div>
        <div>
          <dt>In the pipeline</dt>
          <dd>{moneyRound(pipeline)}</dd>
        </div>
        <div>
          <dt>Owed to you</dt>
          <dd>{moneyRound(owedTotal)}</dd>
        </div>
        <div>
          <dt>Collected this month</dt>
          <dd>{moneyRound(collected)}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>{Cap(job.many)} by stage</h2>
              <Link className="aside" href={`${base}/jobs`}>
                {Cap(job.one)} board
              </Link>
            </div>
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Stage</th>
                    <th className="num">{Cap(job.many)}</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {stagesFor(ws.industry).filter((s) => s.key !== "lost").map((s) => (
                    <tr key={s.key}>
                      <td>{s.label}</td>
                      <td className="num">{by(s.key).length}</td>
                      <td className="num">{moneyRound(by(s.key).reduce((t, j) => t + Number(j.value), 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>On the calendar today</h2>
              <Link className="aside" href={`${base}/schedule`}>
                Schedule
              </Link>
            </div>
            <ul className="lines">
              {live.map((a) => (
                <li key={a.id}>
                  <span>
                    {fullName(a.contact) || a.title}
                    <span className="sub">{a.service?.name ?? a.title}</span>
                  </span>
                  <span className="end">{time(a.starts_at, ws.timezone)}</span>
                </li>
              ))}
              {!live.length ? <li className="quiet">Nothing on the calendar today.</li> : null}
            </ul>
          </section>
        </div>

        <aside>
          <AideBrief ctx={ctx} />
          <WorthALook ctx={ctx} />
          <section className="section">
            <div className="section-head">
              <h2>Waiting on you</h2>
            </div>
            <ul className="lines">
              {overdue.slice(0, 5).map((i) => (
                <li key={i.id}>
                  <span>
                    <Link href={`${base}/billing/${i.id}`}>Invoice {i.number}</Link>
                    <span className="sub">{fullName(i.contact)}</span>
                  </span>
                  <span className="end small">
                    <span className="mark">
                      {money(Number(i.total) - Number(i.paid))}, {daysBetween(i.due_on!, today)} days late
                    </span>
                  </span>
                </li>
              ))}
              {(estimates ?? []).slice(0, 5).map((e) => (
                <li key={e.id}>
                  <span>
                    <Link href={e.job ? `${base}/jobs/${e.job.id}` : `${base}/billing/${e.id}`}>Estimate {e.number}</Link>
                    <span className="sub">
                      {fullName(e.contact)}
                      {e.job ? `, ${e.job.title}` : ""}
                    </span>
                  </span>
                  <span className="end small">
                    {money(e.total)}
                    <span className="sub">sent {shortDate(e.issued_on)}</span>
                  </span>
                </li>
              ))}
              {!overdue.length && !estimates?.length ? <li className="quiet">No late invoices or unanswered estimates.</li> : null}
            </ul>
          </section>
          <StockWaiting ctx={ctx} title="Materials" />
          <Messages ctx={ctx} />
        </aside>
      </div>
    </>
  );
}
