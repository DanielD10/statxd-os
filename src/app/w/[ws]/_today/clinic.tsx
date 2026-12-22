import Link from "next/link";
import { DaySheet, type SheetAppt } from "@/components/daysheet";
import { longDate, minutesIn, money, plural, weekdayName, when } from "@/lib/format";
import { isOpen, moneyToday, nextOpenDay, todaysAppointments } from "@/lib/queries";
import type { Ctx } from "@/lib/workspace";
import { Messages, StockWaiting } from "./shared";
import { AideBrief } from "@/components/aide-brief";
import { WorthALook } from "@/components/worth-a-look";

type Queue = {
  refills: { id: string; contact_id: string; patient: string; medication: string; pharmacy: string; question: string; created_at: string }[];
  unsigned: { encounter_id: string; contact_id: string; patient: string; visit_type: string; started_at: string; provider: string | null }[];
};

export async function TodayClinic({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, today, role } = ctx;
  const chartRoles = ["owner", "provider", "front_desk", "billing"];
  const billing = ["owner", "manager", "billing"].includes(role);
  const [{ staff, appts }, cash, queue, counts] = await Promise.all([
    todaysAppointments(ctx),
    moneyToday(ctx),
    chartRoles.includes(role) ? supabase.rpc("clinic_queue", { p_ws: ws.id }).then((r) => r.data as Queue | null) : Promise.resolve(null),
    billing ? supabase.rpc("billing_counts", { p_ws: ws.id }).then((r) => (r.data as { to_code?: number; attention?: number; ready?: number } | null) ?? {}) : Promise.resolve({} as { to_code?: number; attention?: number; ready?: number }),
  ]);
  const claimWork = [
    counts.to_code ? { n: counts.to_code, what: plural(counts.to_code, "visit") + " to code" } : null,
    counts.ready ? { n: counts.ready, what: plural(counts.ready, "claim") + " ready to send" } : null,
    counts.attention ? { n: counts.attention, what: plural(counts.attention, "claim") + " denied, rejected or stuck" } : null,
  ].filter((x): x is { n: number; what: string } => x !== null);
  const live = appts.filter((a) => a.status !== "cancelled");
  // Closed today: show the next day the practice opens, so the page still answers "what's coming".
  const sheetDay = !live.length && !isOpen(ws.hours, today) ? nextOpenDay(ws.hours, today) : today;
  const sheet = sheetDay === today ? { staff, appts } : await todaysAppointments(ctx, sheetDay);
  const upcoming = sheet.appts.filter((a) => a.status !== "cancelled").length;
  const seen = live.filter((a) => a.status === "completed").length;
  const refills = queue?.refills ?? [];
  const unsigned = queue?.unsigned ?? [];
  const waiting = [refills.length ? plural(refills.length, "refill") : "", unsigned.length ? plural(unsigned.length, "unsigned note") : ""].filter(Boolean);

  return (
    <>
      <div className="head">
        <div>
          <h1>{longDate(today)}</h1>
          <p className="lede">
            {live.length
              ? `${plural(live.length, "visit")} on the books today`
              : sheetDay !== today
                ? `Closed today, with ${plural(upcoming, "visit")} booked for ${weekdayName(sheetDay)}`
                : "No visits booked today"}
            {waiting.length ? `, and ${waiting.join(" and ")} waiting.` : "."}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/schedule`}>
            Book a visit
          </Link>
          <Link className="btn ghost" href={`${base}/people`}>
            Find a patient
          </Link>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Visits today</dt>
          <dd>{live.length}</dd>
        </div>
        <div>
          <dt>Seen so far</dt>
          <dd>{seen}</dd>
        </div>
        <div>
          <dt>Billed today</dt>
          <dd>{money(cash.billed)}</dd>
        </div>
        <div>
          <dt>Collected today</dt>
          <dd>{money(cash.collected)}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>{sheetDay === today ? "The day" : `${weekdayName(sheetDay)}, the next day open`}</h2>
              <Link className="aside" href={`${base}/schedule`}>
                Open the schedule
              </Link>
            </div>
            <DaySheet
              compact
              staff={sheet.staff}
              appts={sheet.appts as SheetAppt[]}
              tz={ws.timezone}
              ymd={sheetDay}
              hours={ws.hours}
              href={(id) => `${base}/schedule?d=${sheetDay}&a=${id}`}
              nowMinutes={sheetDay === today ? minutesIn(new Date(), ws.timezone) : null}
            />
          </section>
        </div>

        <aside>
          <AideBrief ctx={ctx} />
          <WorthALook ctx={ctx} />
          {queue || claimWork.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Waiting on you</h2>
                <Link className="aside" href={`${base}/refills`}>
                  Refills
                </Link>
              </div>
              <ul className="lines">
                {refills.slice(0, 5).map((r) => (
                  <li key={r.id}>
                    <span>
                      <Link href={`${base}/people/${r.contact_id}/chart`}>{r.patient}</Link>
                      <span className="sub">
                        Refill: {r.medication}
                        {r.question ? `. Asks: “${r.question}”` : ""}
                      </span>
                    </span>
                    <span className="end small">
                      <span className="mark">{when(r.created_at, ws.timezone)}</span>
                    </span>
                  </li>
                ))}
                {unsigned.slice(0, 5).map((u) => (
                  <li key={u.encounter_id}>
                    <span>
                      <Link href={`${base}/people/${u.contact_id}/chart#visit-${u.encounter_id}`}>{u.patient}</Link>
                      <span className="sub">
                        {u.visit_type} note{u.provider ? `, ${u.provider}` : ""}
                      </span>
                    </span>
                    <span className="end small">
                      <span className="mark">unsigned</span>
                    </span>
                  </li>
                ))}
                {claimWork.map((w) => (
                  <li key={w.what}>
                    <span>
                      <Link href={`${base}/claims`}>{w.what}</Link>
                    </span>
                    <span className="end small">
                      <span className="mark">claims</span>
                    </span>
                  </li>
                ))}
                {!refills.length && !unsigned.length && !claimWork.length ? <li className="quiet">Nothing waiting. Refills, unsigned notes and claims show up here.</li> : null}
              </ul>
            </section>
          ) : null}
          <StockWaiting ctx={ctx} title="Supplies and vaccines" />
          <Messages ctx={ctx} />
        </aside>
      </div>
    </>
  );
}
