import Link from "next/link";
import type { CSSProperties } from "react";
import { clock, fullName, minutesIn, weekday } from "@/lib/format";

export type SheetStaff = { id: string; name: string; title: string; color: string };
export type SheetAppt = {
  id: string;
  staff_id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  title: string;
  source?: string;
  confirmed_at?: string | null;
  contact: { first_name: string; last_name: string } | null;
  service: { name: string } | null;
};

/**
 * The appointment book: hours down the left, one column per person, the
 * red margin line between them. Hours come from the business's opening
 * times, stretched to fit anything booked outside them.
 */
export function DaySheet({
  staff,
  appts,
  tz,
  ymd,
  hours,
  href,
  current,
  compact,
  nowMinutes,
}: {
  staff: SheetStaff[];
  appts: SheetAppt[];
  tz: string;
  ymd: string;
  hours: unknown;
  href: (id: string) => string;
  current?: string;
  compact?: boolean;
  nowMinutes?: number | null;
}) {
  const shown = appts.filter((a) => a.status !== "cancelled");
  const day = (Array.isArray(hours) ? hours[weekday(ymd)] : null) as [number, number] | null;
  const starts = shown.map((a) => minutesIn(a.starts_at, tz));
  const ends = shown.map((a) => Math.max(minutesIn(a.ends_at, tz), minutesIn(a.starts_at, tz) + 15));
  if (!day && !shown.length) {
    return <div className="daysheet" style={{ "--cols": 1 } as CSSProperties}><p className="ds-closed">Closed this day, and nothing&apos;s booked.</p></div>;
  }
  const open = Math.floor(Math.min(day?.[0] ?? 24 * 60, ...starts) / 60) * 60;
  const close = Math.ceil(Math.max(day?.[1] ?? 0, ...ends) / 60) * 60;
  const span = close - open;
  const hoursList: number[] = [];
  for (let m = open; m < close; m += 60) hoursList.push(m);
  const now = nowMinutes != null && nowMinutes >= open && nowMinutes <= close ? nowMinutes - open : null;

  return (
    <div className={`daysheet${compact ? " compact" : ""}`} style={{ "--cols": staff.length, "--span": span } as CSSProperties}>
      <div className="ds-head" aria-hidden="true" />
      {staff.map((s) => (
        <div className="ds-head" key={s.id}>
          <span className="swatch" style={{ background: s.color }} />
          {s.name}
          <small>{s.title}</small>
        </div>
      ))}
      <div className="ds-times" aria-hidden="true">
        {hoursList.map((m) => (
          <span className="ds-hour" key={m} style={{ top: `calc(${m - open} * var(--ppm))` }}>
            {clock(m)}
          </span>
        ))}
      </div>
      {staff.map((s) => (
        <div className="ds-col" key={s.id}>
          {now != null ? <div className="ds-now" style={{ top: `calc(${now} * var(--ppm))` }} aria-hidden="true" /> : null}
          {shown
            .filter((a) => a.staff_id === s.id)
            .map((a) => {
              const st = minutesIn(a.starts_at, tz);
              const en = Math.max(minutesIn(a.ends_at, tz), st + 15);
              const who = fullName(a.contact) || a.title || "Held";
              const short = en - st < (compact ? 30 : 20);
              const cls = (a.status === "completed" ? " done" : a.status === "no_show" ? " gone" : "") + (short ? " short" : "");
              return (
                <Link
                  key={a.id}
                  href={href(a.id)}
                  scroll={false}
                  className={`ds-appt${cls}`}
                  aria-current={current === a.id ? "true" : undefined}
                  style={{ top: `calc(${st - open} * var(--ppm) + 1px)`, height: `calc(${en - st} * var(--ppm) - 3px)`, "--c": s.color } as CSSProperties}
                >
                  <b>{who}</b>
                  <span>
                    {clock(st)}
                    {short ? "" : ` ${a.service?.name ?? a.title}`}
                    {a.status === "no_show" ? ", no-show" : a.status === "checked_in" ? ", here" : a.status === "booked" && a.confirmed_at ? ", confirmed" : ""}
                    {a.source === "web" && !short ? ", booked online" : ""}
                  </span>
                </Link>
              );
            })}
        </div>
      ))}
    </div>
  );
}
