import Link from "next/link";
import { AutoRefresh } from "@/components/forms";
import { dayBounds, longDate, money, plural, qty, when } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";
import { Messages, StockWaiting } from "./shared";
import { AideBrief } from "@/components/aide-brief";
import { WorthALook } from "@/components/worth-a-look";

export async function TodayRestaurant({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, today } = ctx;
  const { start, end } = dayBounds(today, ws.timezone);
  const { data } = await supabase
    .from("orders")
    .select("id, number, customer_name, channel, status, placed_at, total, order_lines(name, qty, unit_price)")
    .eq("workspace_id", ws.id)
    .gte("placed_at", start.toISOString())
    .lt("placed_at", end.toISOString())
    .order("placed_at");
  const orders = (data ?? []).filter((o) => o.status !== "cancelled");
  const sales = orders.reduce((s, o) => s + Number(o.total), 0);
  const open = orders.filter((o) => o.status === "new" || o.status === "preparing" || o.status === "ready");
  const sold = new Map<string, { n: number; amount: number }>();
  for (const o of orders)
    for (const l of o.order_lines) {
      const s = sold.get(l.name) ?? { n: 0, amount: 0 };
      s.n += Number(l.qty);
      s.amount += Number(l.qty) * Number(l.unit_price);
      sold.set(l.name, s);
    }
  const top = [...sold.entries()].sort((a, b) => b[1].n - a[1].n);

  // Orders by hour, for the shape of the morning.
  const byHour = new Map<number, number>();
  for (const o of orders) {
    const h = Number(new Date(o.placed_at).toLocaleString("en-US", { timeZone: ws.timezone, hour: "numeric", hourCycle: "h23" }));
    byHour.set(h, (byHour.get(h) ?? 0) + 1);
  }
  const hours = [...byHour.keys()].sort((a, b) => a - b);
  const peak = Math.max(1, ...byHour.values());

  return (
    <>
      <AutoRefresh seconds={30} />
      <div className="head">
        <div>
          <h1>{longDate(today)}</h1>
          <p className="lede">
            {orders.length ? `${plural(orders.length, "order")} so far today, ${money(sales)} in sales.` : "No orders yet today."}
            {open.length ? ` ${open.length} on the rail right now.` : ""}
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/orders?new=1`}>
            Ring up an order
          </Link>
          <Link className="btn ghost" href={`${base}/orders`}>
            Open the rail
          </Link>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Orders today</dt>
          <dd>{orders.length}</dd>
        </div>
        <div>
          <dt>Sales today</dt>
          <dd>{money(sales)}</dd>
        </div>
        <div>
          <dt>Average ticket</dt>
          <dd>{money(orders.length ? sales / orders.length : 0)}</dd>
        </div>
        <div>
          <dt>Waiting now</dt>
          <dd>{open.length}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>On the rail</h2>
              <Link className="aside" href={`${base}/orders`}>
                All orders
              </Link>
            </div>
            <ul className="lines">
              {open.map((o) => (
                <li key={o.id}>
                  <span>
                    #{o.number} {o.customer_name}
                    <span className="sub">{o.order_lines.map((l) => `${qty(l.qty)} ${l.name}`).join(", ")}</span>
                  </span>
                  <span className="end small">
                    {o.status === "ready" ? <span className="tag ok">ready</span> : <span className="mark">{when(o.placed_at, ws.timezone)}</span>}
                  </span>
                </li>
              ))}
              {!open.length ? <li className="quiet">The rail is clear.</li> : null}
            </ul>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Selling today</h2>
            </div>
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Sold</th>
                    <th className="num">Sales</th>
                  </tr>
                </thead>
                <tbody>
                  {top.map(([name, s]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td className="num">{qty(s.n)}</td>
                      <td className="num">{money(s.amount)}</td>
                    </tr>
                  ))}
                  {!top.length ? (
                    <tr>
                      <td colSpan={3} className="quiet">
                        Nothing sold yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>

          {hours.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Orders by hour</h2>
              </div>
              <div className="hours-chart" role="img" aria-label={hours.map((h) => `${h}:00, ${byHour.get(h)} orders`).join("; ")}>
                {hours.map((h) => (
                  <div key={h} className="hours-bar">
                    <span style={{ height: `${(100 * (byHour.get(h) ?? 0)) / peak}%` }} />
                    <small>{h % 12 === 0 ? 12 : h % 12}{h < 12 ? "a" : "p"}</small>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <aside>
          <AideBrief ctx={ctx} />
          <WorthALook ctx={ctx} />
          <StockWaiting ctx={ctx} title="Running low" />
          <Messages ctx={ctx} />
        </aside>
      </div>
    </>
  );
}
