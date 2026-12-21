import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { moveOrder, ringUp } from "@/lib/act/restaurant";
import { ActionButton, ActionForm, AutoRefresh, Submit } from "@/components/forms";
import { dayBounds, money, nowMs, qty, time } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Orders" };

const COLUMNS = [
  { key: "new", label: "New", next: "preparing", verb: "Start" },
  { key: "preparing", label: "Making", next: "ready", verb: "Ready" },
  { key: "ready", label: "Ready for pickup", next: "completed", verb: "Picked up" },
] as const;

const CHANNEL: Record<string, string> = { counter: "Counter", online: "Online", phone: "Phone", aide: "AIDE" };

export default async function Orders({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ new?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (ws.industry !== "restaurant") redirect(base);
  const { start } = dayBounds(today, ws.timezone);

  const [{ data: open }, { data: done }, { data: menu }] = await Promise.all([
    supabase
      .from("orders")
      .select("id, number, customer_name, channel, status, placed_at, pickup_at, total, paid, notes, order_lines(id, name, qty, notes)")
      .eq("workspace_id", ws.id)
      .in("status", ["new", "preparing", "ready"])
      .order("placed_at"),
    supabase.from("orders").select("id, number, customer_name, status, placed_at, ready_at, total").eq("workspace_id", ws.id).in("status", ["completed", "cancelled"]).gte("placed_at", start.toISOString()).order("placed_at", { ascending: false }).limit(30),
    supabase.from("menu_items").select("id, name, category, price").eq("workspace_id", ws.id).eq("active", true).order("category").order("name"),
  ]);
  const tickets = open ?? [];
  const now = nowMs();
  const cats = [...new Set((menu ?? []).map((m) => m.category || "Menu"))];

  return (
    <>
      <AutoRefresh seconds={15} />
      <div className="head">
        <div>
          <h1>Orders</h1>
          <p className="lede">{tickets.length ? `${tickets.length} on the rail. Oldest first; anything waiting over 8 minutes is marked.` : "The rail is clear."}</p>
        </div>
        <div className="actions">
          <Link className="btn" href={sp.new ? `${base}/orders` : `${base}/orders?new=1`} scroll={false}>
            {sp.new ? "Close the register" : "Ring up an order"}
          </Link>
        </div>
      </div>

      {sp.new ? (
        <section className="section panel" style={{ marginBottom: 28 }}>
          <ActionForm action={ringUp.bind(null, slug)}>
            {cats.map((c) => (
              <fieldset key={c} style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field" style={{ marginBottom: 8, fontWeight: 650, color: "var(--ink)" }}>
                  {c}
                </legend>
                <div className="grid-4">
                  {(menu ?? [])
                    .filter((m) => (m.category || "Menu") === c)
                    .map((m) => (
                      <label className="field" key={m.id}>
                        {m.name}, {money(m.price)}
                        <input name={`qty:${m.id}`} type="number" min={0} max={99} step={1} defaultValue={0} inputMode="numeric" />
                      </label>
                    ))}
                </div>
              </fieldset>
            ))}
            <div className="grid-3">
              <label className="field">
                Name for the order
                <input name="customer_name" placeholder="Walk-up" />
              </label>
              <label className="field">
                Came in
                <select name="channel" defaultValue="counter">
                  <option value="counter">At the counter</option>
                  <option value="phone">By phone</option>
                  <option value="online">Online</option>
                </select>
              </label>
              <label className="field">
                Notes
                <input name="notes" placeholder="Oat milk, extra hot" />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="paid" defaultChecked /> Paid now
            </label>
            <div className="form-foot">
              <Submit busy="Sending…">Send to the rail</Submit>
            </div>
          </ActionForm>
        </section>
      ) : null}

      <div className="board" style={{ "--cols": 3 } as CSSProperties}>
        {COLUMNS.map((col) => {
          const list = tickets.filter((t) => t.status === col.key);
          return (
            <section className="board-col" key={col.key} aria-label={col.label}>
              <h2>
                {col.label} <span>{list.length}</span>
              </h2>
              {list.map((t) => {
                const mins = Math.floor((now - Date.parse(t.placed_at)) / 60000);
                return (
                  <article className="ticket" key={t.id}>
                    <div className="ticket-top">
                      <b>
                        #{t.number} {t.customer_name}
                      </b>
                      <span className="meta">{mins >= 8 && col.key !== "ready" ? <span className="mark">{mins} min</span> : `${mins} min`}</span>
                    </div>
                    <ul>
                      {t.order_lines.map((l) => (
                        <li key={l.id}>
                          <span className="q">{qty(l.qty)}</span>
                          <span>
                            {l.name}
                            {l.notes ? <span className="quiet">, {l.notes}</span> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {t.notes ? <p className="small" style={{ marginBottom: 8 }}>{t.notes}</p> : null}
                    {t.pickup_at ? (
                      <p className="small" style={{ marginBottom: 8 }}>
                        <span className="mark">Pickup at {time(t.pickup_at, ws.timezone)}</span>
                      </p>
                    ) : null}
                    <div className="ticket-top">
                      <span className="meta">
                        {CHANNEL[t.channel]}, {money(t.total)}
                        {t.paid ? "" : ", not paid"}
                      </span>
                      <span className="row-actions">
                        <ActionButton action={moveOrder.bind(null, slug, t.id, col.next)} className="btn small">
                          {col.verb}
                        </ActionButton>
                        {col.key === "new" ? (
                          <ActionButton action={moveOrder.bind(null, slug, t.id, "cancelled")} className="btn ghost small" confirm={`Cancel order #${t.number}?`}>
                            Cancel
                          </ActionButton>
                        ) : null}
                      </span>
                    </div>
                  </article>
                );
              })}
              {!list.length ? <p className="empty">Nothing here.</p> : null}
            </section>
          );
        })}
      </div>

      <section className="section" style={{ marginTop: 34 }}>
        <div className="section-head">
          <h2>Done today</h2>
          <span className="aside">Picking up takes the ingredients off the shelf.</span>
        </div>
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Ticket</th>
                <th>Name</th>
                <th>Placed</th>
                <th className="num">Wait</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {(done ?? []).map((o) => (
                <tr key={o.id}>
                  <td>#{o.number}</td>
                  <td>{o.customer_name}</td>
                  <td>{time(o.placed_at, ws.timezone)}</td>
                  <td className="num">{o.ready_at ? `${Math.max(1, Math.round((Date.parse(o.ready_at) - Date.parse(o.placed_at)) / 60000))} min` : ""}</td>
                  <td className="num">{o.status === "cancelled" ? <span className="tag off">cancelled</span> : money(o.total)}</td>
                </tr>
              ))}
              {!done?.length ? (
                <tr>
                  <td colSpan={5} className="quiet">
                    Nothing finished yet today.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
