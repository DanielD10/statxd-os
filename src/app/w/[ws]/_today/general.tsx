import Link from "next/link";
import { DaySheet, type SheetAppt } from "@/components/daysheet";
import { longDate, money, plural } from "@/lib/format";
import { has } from "@/lib/industry";
import { moneyToday, todaysAppointments } from "@/lib/queries";
import type { Ctx } from "@/lib/workspace";
import { Messages, StockWaiting } from "./shared";
import { AideBrief } from "@/components/aide-brief";
import { WorthALook } from "@/components/worth-a-look";

/**
 * Today for a salon or a shop: the book for the day where there is one,
 * what's been sold, what's running low, and the messages.
 */
export async function TodayGeneral({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, today, words } = ctx;
  const book = has(ws.industry, "schedule");
  const [{ staff, appts }, cash, { data: sales }] = await Promise.all([
    book ? todaysAppointments(ctx) : Promise.resolve({ staff: [], appts: [] as SheetAppt[] }),
    moneyToday(ctx),
    supabase.from("invoices").select("id, number, total, status, contact:contacts(first_name, last_name)").eq("workspace_id", ws.id).eq("issued_on", today).neq("kind", "estimate").order("number", { ascending: false }).limit(12),
  ]);
  const live = appts.filter((a) => a.status !== "cancelled");

  return (
    <>
      <div className="head">
        <div>
          <h1>{longDate(today)}</h1>
          <p className="lede">
            {book ? `${plural(live.length, "appointment")} today. ` : ""}
            {money(cash.collected)} taken in so far{sales?.length ? `, across ${plural(sales.length, "sale")}` : ""}.
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/billing`}>
            Ring up a sale
          </Link>
          {book ? (
            <Link className="btn ghost" href={`${base}/schedule`}>
              Open the schedule
            </Link>
          ) : null}
        </div>
      </div>
      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {book ? (
            <section className="section">
              <div className="section-head">
                <h2>The book</h2>
              </div>
              {staff.length ? (
                <DaySheet staff={staff} appts={appts as SheetAppt[]} tz={ws.timezone} ymd={today} hours={ws.hours} href={(id) => `${base}/schedule?d=${today}&a=${id}`} />
              ) : (
                <p className="empty">No one is set up to take bookings yet.</p>
              )}
            </section>
          ) : null}
          <section className="section">
            <div className="section-head">
              <h2>Sold today</h2>
              <Link className="aside" href={`${base}/billing`}>
                {words.billing}
              </Link>
            </div>
            {sales?.length ? (
              <ul className="lines">
                {sales.map((s) => (
                  <li key={s.id}>
                    <span>
                      <Link href={`${base}/billing/${s.id}`}>Sale {s.number}</Link>
                      <span className="sub">{s.contact ? `${s.contact.first_name} ${s.contact.last_name}`.trim() : "Walk-in"}</span>
                    </span>
                    <span className="end">{money(s.total)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Nothing sold yet today.</p>
            )}
          </section>
        </div>
        <aside>
          <AideBrief ctx={ctx} />
          <WorthALook ctx={ctx} />
          <StockWaiting ctx={ctx} title={`${words.stock} running low`} />
          <Messages ctx={ctx} />
        </aside>
      </div>
    </>
  );
}
