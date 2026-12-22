import Link from "next/link";
import { DaySheet, type SheetAppt } from "@/components/daysheet";
import { addDays, dayBounds, fullName, longDate, minutesIn, plural, shortDate, time, weekdayName } from "@/lib/format";
import { isOpen, nextOpenDay, todaysAppointments } from "@/lib/queries";
import type { Ctx } from "@/lib/workspace";
import { Messages, StockWaiting } from "./shared";
import { AideBrief } from "@/components/aide-brief";
import { WorthALook } from "@/components/worth-a-look";

export async function TodayWellness({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, today } = ctx;
  const { start, end } = dayBounds(today, ws.timezone);
  const [{ staff, appts }, { data: checkins }, { data: members }] = await Promise.all([
    todaysAppointments(ctx),
    supabase
      .from("check_ins")
      .select("id, at, contact:contacts(id, first_name, last_name), membership:memberships(plan:membership_plans(name))")
      .eq("workspace_id", ws.id)
      .gte("at", start.toISOString())
      .lt("at", end.toISOString())
      .order("at", { ascending: false }),
    supabase
      .from("memberships")
      .select("id, status, renews_on, visits_left, contact:contacts(id, first_name, last_name), plan:membership_plans(name, period)")
      .eq("workspace_id", ws.id),
  ]);
  const ms = members ?? [];
  const active = ms.filter((m) => m.status === "active");
  const renewing = active.filter((m) => m.renews_on && m.renews_on >= today && m.renews_on <= addDays(today, 7));
  const lapsed = active.filter((m) => m.renews_on && m.renews_on < today);
  const lowPacks = active.filter((m) => m.visits_left != null && m.visits_left <= 1);
  const sessions = appts.filter((a) => a.status !== "cancelled");
  const sheetDay = !sessions.length && !isOpen(ws.hours, today) ? nextOpenDay(ws.hours, today) : today;
  const sheet = sheetDay === today ? { staff, appts } : await todaysAppointments(ctx, sheetDay);
  const door = checkins ?? [];

  return (
    <>
      <div className="head">
        <div>
          <h1>{longDate(today)}</h1>
          <p className="lede">
            {plural(door.length, "check-in")} so far today and {plural(sessions.length, "session")} booked. {renewing.length ? `${plural(renewing.length, "membership")} renew this week.` : ""}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/check-in`}>
            Check someone in
          </Link>
          <Link className="btn ghost" href={`${base}/schedule`}>
            Book a session
          </Link>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Check-ins today</dt>
          <dd>{door.length}</dd>
        </div>
        <div>
          <dt>Active members</dt>
          <dd>{active.length}</dd>
        </div>
        <div>
          <dt>Sessions today</dt>
          <dd>{sessions.length}</dd>
        </div>
        <div>
          <dt>Renewing this week</dt>
          <dd>{renewing.length}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>{sheetDay === today ? "Trainers and rooms" : `${weekdayName(sheetDay)}, the next day open`}</h2>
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
          <section className="section">
            <div className="section-head">
              <h2>At the door</h2>
              <Link className="aside" href={`${base}/check-in`}>
                Check-in desk
              </Link>
            </div>
            <ul className="lines">
              {door.slice(0, 8).map((c) => (
                <li key={c.id}>
                  <span>
                    <Link href={`${base}/people/${c.contact?.id}`}>{fullName(c.contact)}</Link>
                    <span className="sub">{c.membership?.plan?.name ?? "Drop-in"}</span>
                  </span>
                  <span className="end small">{time(c.at, ws.timezone)}</span>
                </li>
              ))}
              {!door.length ? <li className="quiet">Nobody&apos;s checked in yet today.</li> : null}
            </ul>
          </section>

          {lapsed.length || lowPacks.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Waiting on you</h2>
                <Link className="aside" href={`${base}/memberships`}>
                  Plans
                </Link>
              </div>
              <ul className="lines">
                {lapsed.slice(0, 5).map((m) => (
                  <li key={m.id}>
                    <span>
                      <Link href={`${base}/people/${m.contact?.id}`}>{fullName(m.contact)}</Link>
                      <span className="sub">{m.plan?.name}</span>
                    </span>
                    <span className="end small">
                      <span className="mark">renewal due {shortDate(m.renews_on)}</span>
                    </span>
                  </li>
                ))}
                {lowPacks.slice(0, 5).map((m) => (
                  <li key={m.id}>
                    <span>
                      <Link href={`${base}/people/${m.contact?.id}`}>{fullName(m.contact)}</Link>
                      <span className="sub">{m.plan?.name}</span>
                    </span>
                    <span className="end small">
                      <span className="mark">{m.visits_left === 0 ? "pack used up" : "1 visit left"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <StockWaiting ctx={ctx} title="Front desk stock" />
          <Messages ctx={ctx} />
        </aside>
      </div>
    </>
  );
}
