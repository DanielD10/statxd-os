"use client";

import { useMemo, useState, useTransition } from "react";
import { book, openTimes, type Booked, type OpenTime } from "@/lib/act/front";

type Service = { id: string; name: string; category: string; minutes: number; price: number };

const fmtDay = (ymd: string, opts: Intl.DateTimeFormatOptions) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
const fmtTime = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
const hourIn = (iso: string, tz: string) => Number(new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", hour12: false }));

function addDays(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Pick a visit, a day, a time, then who you are. */
export function Booking({
  slug,
  services,
  hours,
  today,
  tz,
  clinic,
  phone,
}: {
  slug: string;
  services: Service[];
  hours: ([number, number] | null)[];
  today: string;
  tz: string;
  clinic: boolean;
  phone: string | null;
}) {
  const [service, setService] = useState<Service | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [times, setTimes] = useState<OpenTime[] | null>(null);
  const [who, setWho] = useState<string>("");
  const [time, setTime] = useState<OpenTime | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Booked | null>(null);
  const [loading, startLoad] = useTransition();
  const [saving, startSave] = useTransition();

  const days = useMemo(
    () =>
      Array.from({ length: 21 }, (_, i) => addDays(today, i + 1)).map((d) => ({ d, open: Boolean(hours[new Date(`${d}T12:00:00Z`).getUTCDay()]) })),
    [today, hours],
  );
  const staff = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of times ?? []) for (const s of t.staff) m.set(s.id, s.name);
    return [...m.entries()];
  }, [times]);
  const shown = (times ?? []).filter((t) => !who || t.staff.some((s) => s.id === who));

  function load(svc: Service, d: string) {
    setTime(null);
    setTimes(null);
    startLoad(async () => setTimes(await openTimes(slug, svc.id, d)));
  }

  if (done) {
    return (
      <section className="front-done" aria-live="polite">
        <h2>You&rsquo;re booked</h2>
        <p className="big">
          {done.service} with {done.with}, {new Date(done.starts_at).toLocaleDateString("en-US", { timeZone: done.timezone, weekday: "long", month: "long", day: "numeric" })} at{" "}
          {fmtTime(done.starts_at, done.timezone)}.
        </p>
        <p>
          {done.address ? `We're at ${done.address}. ` : ""}
          {clinic ? "Bring your insurance card and a photo ID. " : ""}
          To change or cancel, call {done.phone ? <a href={`tel:${done.phone}`}>{formatPhone(done.phone)}</a> : "us"}.
        </p>
      </section>
    );
  }

  return (
    <form
      className="front-flow"
      onSubmit={(e) => {
        e.preventDefault();
        if (!service || !time) return;
        const fd = new FormData(e.currentTarget);
        const data: Record<string, string> = { service_id: service.id, starts_at: time.at, staff_id: who || time.staff[0].id };
        for (const [k, v] of fd.entries()) if (typeof v === "string") data[k] = v.trim();
        setError("");
        startSave(async () => {
          const r = await book(slug, data);
          if (r.ok) setDone(r.ok);
          else {
            setError(r.error ?? "That didn't go through.");
            if (/taken/.test(r.error ?? "") && day) load(service, day);
          }
        });
      }}
    >
      <fieldset className="step">
        <legend>
          <span className="n">1</span> What it&rsquo;s for
        </legend>
        <div className="choices">
          {services.map((s) => (
            <button
              type="button"
              key={s.id}
              className={`choice${service?.id === s.id ? " on" : ""}`}
              aria-pressed={service?.id === s.id}
              onClick={() => {
                setService(s);
                if (day) load(s, day);
              }}
            >
              <b>{s.name}</b>
              <span>
                {s.minutes} min{!clinic && s.price > 0 ? `, $${Number(s.price).toFixed(0)}` : !clinic && s.price === 0 ? ", free" : ""}
              </span>
            </button>
          ))}
        </div>
        {clinic ? <p className="small quiet">We bill your insurance. Without insurance, ask the front desk for our self-pay prices.</p> : null}
      </fieldset>

      <fieldset className="step" disabled={!service}>
        <legend>
          <span className="n">2</span> When
        </legend>
        <div className="days">
          {days.map(({ d, open }) => (
            <button
              type="button"
              key={d}
              disabled={!open}
              className={`day${day === d ? " on" : ""}`}
              aria-pressed={day === d}
              onClick={() => {
                setDay(d);
                if (service) load(service, d);
              }}
            >
              <span>{fmtDay(d, { weekday: "short" })}</span>
              <b>{fmtDay(d, { day: "numeric" })}</b>
              <span>{fmtDay(d, { month: "short" })}</span>
            </button>
          ))}
        </div>
        {service && day ? (
          loading ? (
            <p className="quiet">Finding open times…</p>
          ) : times && times.length ? (
            <>
              {staff.length > 1 ? (
                <label className="field narrow">
                  With
                  <select value={who} onChange={(e) => setWho(e.target.value)}>
                    <option value="">Whoever&rsquo;s free</option>
                    {staff.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {[
                ["Morning", (t: OpenTime) => hourIn(t.at, tz) < 12],
                ["Afternoon", (t: OpenTime) => hourIn(t.at, tz) >= 12],
              ].map(([label, test]) => {
                const list = shown.filter(test as (t: OpenTime) => boolean);
                return list.length ? (
                  <div key={label as string} className="times">
                    <span className="small quiet">{label as string}</span>
                    <div>
                      {list.map((t) => (
                        <button type="button" key={t.at} className={`time${time?.at === t.at ? " on" : ""}`} aria-pressed={time?.at === t.at} onClick={() => setTime(t)}>
                          {fmtTime(t.at, tz)}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null;
              })}
            </>
          ) : (
            <p className="quiet">Nothing open that day. Try another.</p>
          )
        ) : (
          <p className="small quiet">{service ? "Pick a day." : "Pick what it's for first."}</p>
        )}
      </fieldset>

      <fieldset className="step" disabled={!time}>
        <legend>
          <span className="n">3</span> Who you are
        </legend>
        <div className="grid-2">
          <label className="field">
            First name
            <input name="first_name" required autoComplete="given-name" />
          </label>
          <label className="field">
            Last name
            <input name="last_name" required autoComplete="family-name" />
          </label>
        </div>
        <div className="grid-2">
          <label className="field">
            Mobile phone
            <input name="phone" type="tel" required autoComplete="tel" inputMode="tel" />
          </label>
          {clinic ? (
            <label className="field">
              Date of birth
              <input name="dob" type="date" required autoComplete="bday" />
            </label>
          ) : (
            <label className="field">
              Email, optional
              <input name="email" type="email" autoComplete="email" />
            </label>
          )}
        </div>
        <label className="field">
          {clinic ? "What's going on, in a few words" : "Anything we should know"}
          <textarea name="notes" rows={2} maxLength={1000} />
        </label>
        <label className="trap" aria-hidden="true">
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
        {clinic ? <p className="small quiet">If this is an emergency, call 911.</p> : null}
        {error ? (
          <p className="status error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-foot">
          <button className="btn" disabled={!time || saving} aria-busy={saving}>
            {saving ? "Booking…" : time ? `Book ${fmtTime(time.at, tz)}, ${fmtDay(day!, { weekday: "long" })}` : "Book it"}
          </button>
        </div>
        {phone ? (
          <p className="small quiet">
            Rather talk to someone? Call <a href={`tel:${phone}`}>{formatPhone(phone)}</a>.
          </p>
        ) : null}
      </fieldset>
    </form>
  );
}

export function formatPhone(p: string) {
  const d = p.replace(/\D/g, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p;
}
