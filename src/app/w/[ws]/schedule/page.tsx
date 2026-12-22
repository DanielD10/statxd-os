import type { Metadata } from "next";
import Link from "next/link";
import { book, finishAppt, setApptStatus } from "@/lib/act/schedule";
import { startVideo, textVideoLink } from "@/lib/act/clinic-connect";
import { addToWaitlist, removeFromWaitlist } from "@/lib/act/collections";
import { DaySheet, type SheetAppt } from "@/components/daysheet";
import { ApptTag } from "@/components/bits";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addDays, clock, dayBounds, fullName, longDate, minutesIn, money, phone, plural, shortDate, time, todayIn, weekday } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Schedule" };

const SOURCE: Record<string, string> = { staff: "the front desk", phone: "phone", web: "the website", walk_in: "walk-in", aide: "AIDE, the AI front desk" };

export default async function Schedule({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ d?: string; a?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, words, today } = ctx;
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(sp.d ?? "") ? sp.d! : today;
  const { start, end } = dayBounds(ymd, ws.timezone);

  const [{ data: staff }, { data: appts }, { data: services }, { data: people }, { data: waiting }] = await Promise.all([
    supabase.from("staff").select("id, name, title, color").eq("workspace_id", ws.id).eq("bookable", true).eq("active", true).order("created_at"),
    supabase
      .from("appointments")
      .select("id, staff_id, starts_at, ends_at, status, title, price, invoice_id, source, notes, confirmed_at, video, contact:contacts(id, first_name, last_name, phone), service:services(id, name, minutes)")
      .eq("workspace_id", ws.id)
      .gte("starts_at", start.toISOString())
      .lt("starts_at", end.toISOString())
      .order("starts_at"),
    supabase.from("services").select("id, name, minutes, price, category").eq("workspace_id", ws.id).eq("active", true).order("category").order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("first_name").order("last_name").limit(1000),
    supabase
      .from("waitlist")
      .select("id, from_on, to_on, note, status, offered_at, contact:contacts(id, first_name, last_name), service:services(name)")
      .eq("workspace_id", ws.id)
      .in("status", ["waiting", "offered"])
      .gte("to_on", today)
      .order("from_on")
      .limit(50),
  ]);

  const list = appts ?? [];
  const live = list.filter((a) => a.status !== "cancelled");
  const sel = list.find((a) => a.id === sp.a);
  const isToday = ymd === todayIn(ws.timezone);
  const link = (q: Record<string, string>) => `${base}/schedule?${new URLSearchParams(q).toString()}`;
  const day = (Array.isArray(ws.hours) ? ws.hours[weekday(ymd)] : null) as [number, number] | null;

  return (
    <>
      <div className="head">
        <div>
          <h1>{longDate(ymd)}</h1>
          <p className="lede">
            {live.length ? plural(live.length, "booking") : "Nothing booked"}
            {day ? `. Open ${clock(day[0])} to ${clock(day[1])}.` : ". Closed this day."}
          </p>
        </div>
        <div className="actions daynav">
          <Link className="btn ghost" href={link({ d: addDays(ymd, -1) })}>
            Previous day
          </Link>
          {!isToday ? (
            <Link className="btn ghost" href={`${base}/schedule`}>
              Today
            </Link>
          ) : null}
          <Link className="btn ghost" href={link({ d: addDays(ymd, 1) })}>
            Next day
          </Link>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {staff?.length ? (
            <DaySheet
              staff={staff}
              appts={list as SheetAppt[]}
              tz={ws.timezone}
              ymd={ymd}
              hours={ws.hours}
              current={sel?.id}
              href={(id) => link({ d: ymd, a: id })}
              nowMinutes={isToday ? minutesIn(new Date(), ws.timezone) : null}
            />
          ) : (
            <p className="empty">
              Nobody takes bookings yet. Turn on bookings for someone in <Link href={`${base}/team`}>Team</Link>.
            </p>
          )}
        </div>

        <aside>
          {sel ? (
            <section className="section" aria-label="Booking">
              <div className="section-head">
                <h2>{fullName(sel.contact) || sel.title || "Held time"}</h2>
                <Link className="aside" href={link({ d: ymd })} scroll={false}>
                  Close
                </Link>
              </div>
              <ul className="lines">
                <li>
                  <span>{sel.service?.name ?? sel.title}</span>
                  <span className="end">
                    {time(sel.starts_at, ws.timezone)} to {time(sel.ends_at, ws.timezone)}
                  </span>
                </li>
                <li>
                  <span>With {staff?.find((s) => s.id === sel.staff_id)?.name}</span>
                  <span className="end">{money(sel.price)}</span>
                </li>
                {sel.contact?.phone ? (
                  <li>
                    <span>Phone</span>
                    <span className="end">{phone(sel.contact.phone)}</span>
                  </li>
                ) : null}
                {sel.status === "booked" ? (
                  <li>
                    <span>Confirmed</span>
                    <span className="end">{sel.confirmed_at ? `by text, ${time(sel.confirmed_at, ws.timezone)}` : "not yet"}</span>
                  </li>
                ) : null}
                <li>
                  <span>Booked by {SOURCE[sel.source] ?? sel.source}</span>
                  <span className="end">
                    <ApptTag status={sel.status} />
                  </span>
                </li>
                {sel.notes ? <li className="quiet">{sel.notes}</li> : null}
                {sel.video && sel.status !== "completed" && sel.status !== "cancelled" ? (
                  <li className="video-line">
                    <span>
                      Video visit
                      <span className="sub">The room opens 15 minutes before. The patient&rsquo;s link works only around the visit.</span>
                    </span>
                    <span className="end video-actions">
                      <ActionButton action={startVideo.bind(null, slug, sel.id)} className="btn small" busy="Opening…">
                        Open the room
                      </ActionButton>
                      {sel.contact?.phone ? (
                        <ActionButton action={textVideoLink.bind(null, slug, sel.id)} className="linkish small" busy="Texting…">
                          Text them the link
                        </ActionButton>
                      ) : null}
                    </span>
                  </li>
                ) : null}
              </ul>
              <div className="actions" style={{ marginTop: 14 }}>
                {sel.status !== "completed" && sel.status !== "cancelled" ? (
                  <ActionButton action={finishAppt.bind(null, slug, sel.id)} className="btn" busy="Billing…">
                    Finish and bill
                  </ActionButton>
                ) : null}
                {sel.status === "booked" ? (
                  <ActionButton action={setApptStatus.bind(null, slug, sel.id, "checked_in")} className="btn ghost">
                    Check in
                  </ActionButton>
                ) : null}
                {sel.status === "booked" || sel.status === "checked_in" ? (
                  <ActionButton action={setApptStatus.bind(null, slug, sel.id, "no_show")} className="btn ghost">
                    No-show
                  </ActionButton>
                ) : null}
                {sel.status === "booked" ? (
                  <ActionButton action={setApptStatus.bind(null, slug, sel.id, "cancelled")} className="btn danger" confirm="Cancel this booking?">
                    Cancel booking
                  </ActionButton>
                ) : null}
                {sel.status === "no_show" || sel.status === "cancelled" ? (
                  <ActionButton action={setApptStatus.bind(null, slug, sel.id, "booked")} className="btn ghost">
                    Put back on the books
                  </ActionButton>
                ) : null}
              </div>
              <p className="small" style={{ marginTop: 14, display: "flex", gap: 16, flexWrap: "wrap" }}>
                {sel.contact ? <Link href={`${base}/people/${sel.contact.id}`}>Open {words.person} record</Link> : null}
                {sel.contact && ws.industry === "clinic" ? <Link href={`${base}/people/${sel.contact.id}/chart`}>Open chart</Link> : null}
                {sel.invoice_id ? <Link href={`${base}/billing/${sel.invoice_id}`}>See the invoice</Link> : null}
              </p>
            </section>
          ) : (
            <section className="section" aria-label="Book">
              <div className="section-head">
                <h2>Book</h2>
              </div>
              <ActionForm action={book.bind(null, slug)}>
                <label className="field">
                  {words.person[0].toUpperCase() + words.person.slice(1)}
                  <select name="contact_id" required defaultValue="">
                    <option value="" disabled>
                      Choose…
                    </option>
                    {(people ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {fullName(p)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Service
                  <select name="service_id" required>
                    {(services ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}, {s.minutes} min{s.price ? `, ${money(s.price)}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  With
                  <select name="staff_id" required>
                    {(staff ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid-2">
                  <label className="field">
                    Day
                    <input type="date" name="date" defaultValue={ymd} required />
                  </label>
                  <label className="field">
                    Time
                    <input type="time" name="time" step={300} defaultValue={day ? `${String(Math.floor(day[0] / 60)).padStart(2, "0")}:00` : "09:00"} required />
                  </label>
                </div>
                <label className="field">
                  How they booked
                  <select name="source" defaultValue="phone">
                    <option value="phone">Phone</option>
                    <option value="walk_in">Walk-in</option>
                    <option value="staff">In person</option>
                  </select>
                </label>
                <label className="field">
                  Notes
                  <input name="notes" placeholder="Optional" />
                </label>
                <div className="form-foot">
                  <Submit busy="Booking…">Book it</Submit>
                </div>
              </ActionForm>
              <p className="quiet small" style={{ marginTop: 12 }}>
                Pick a booking on the sheet to check them in, bill them or move them.
              </p>
            </section>
          )}
          <section className="section" aria-label="Waitlist">
            <div className="section-head">
              <h2>Waitlist</h2>
              <span className="aside">{waiting?.length ? plural(waiting.length, "person", "people") : "Empty"}</span>
            </div>
            {waiting?.length ? (
              <ul className="lines">
                {waiting.map((w) => {
                  const c = w.contact as unknown as { id: string; first_name: string; last_name: string } | null;
                  const svc = w.service as unknown as { name: string } | null;
                  return (
                    <li key={w.id}>
                      <span>
                        {c ? fullName(c) : "Someone"}
                        <span className="sub">
                          {svc?.name ?? "Any opening"}, {w.from_on === w.to_on ? shortDate(w.from_on) : `${shortDate(w.from_on)} to ${shortDate(w.to_on)}`}
                          {w.status === "offered" && w.offered_at ? `. Texted an opening ${time(w.offered_at, ws.timezone)}` : ""}
                          {w.note ? `. ${w.note}` : ""}
                        </span>
                      </span>
                      <span className="end">
                        <ActionButton action={removeFromWaitlist.bind(null, slug, w.id)} className="linkish small">
                          Remove
                        </ActionButton>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="small quiet" style={{ marginTop: 0 }}>
                When a booking is cancelled, the first person waiting for that day gets a text with the opening.
              </p>
            )}
            <details className="fold">
              <summary>Add someone</summary>
              <ActionForm action={addToWaitlist.bind(null, slug)}>
                <label className="field">
                  Who
                  <select name="contact_id" required defaultValue="">
                    <option value="" disabled>
                      Choose…
                    </option>
                    {(people ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {fullName(p)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  For
                  <select name="service_id" defaultValue="">
                    <option value="">Any opening</option>
                    {(services ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid-2">
                  <label className="field">
                    From
                    <input type="date" name="from_on" defaultValue={ymd} min={today} required />
                  </label>
                  <label className="field">
                    Through
                    <input type="date" name="to_on" defaultValue={addDays(ymd, 7)} min={today} required />
                  </label>
                </div>
                <label className="field">
                  Note
                  <input name="note" maxLength={300} placeholder="Mornings only" />
                </label>
                <div className="form-foot">
                  <Submit className="btn ghost">Add to the waitlist</Submit>
                </div>
              </ActionForm>
            </details>
          </section>
        </aside>
      </div>
    </>
  );
}
