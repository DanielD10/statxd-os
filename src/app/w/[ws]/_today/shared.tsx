import Link from "next/link";
import { daysBetween, fullName, qty, when, units } from "@/lib/format";
import { expiringLots, lowStock, recentMessages } from "@/lib/queries";
import type { Ctx } from "@/lib/workspace";

/** Stock that needs a person: low, expiring, or expired and still on the shelf. */
export async function StockWaiting({ ctx, title = "Stock" }: { ctx: Ctx; title?: string }) {
  const [low, lots] = await Promise.all([lowStock(ctx), expiringLots(ctx, 45)]);
  const { base, today } = ctx;
  if (!low.length && !lots.length) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        <Link className="aside" href={`${base}/inventory`}>
          Inventory
        </Link>
      </div>
      <ul className="lines">
        {lots.map((l) => {
          const d = daysBetween(today, l.expires_on!);
          return (
            <li key={l.id}>
              <span>
                {l.item?.name}
                <span className="sub">
                  Lot {l.lot}, {units(l.qty, l.item?.unit)} left
                </span>
              </span>
              <span className="end">{d < 0 ? <span className="tag bad">expired, pull it</span> : <span className="mark">expires in {d} days</span>}</span>
            </li>
          );
        })}
        {low.slice(0, 6).map((i) => (
          <li key={i.id}>
            <span>
              {i.name}
              <span className="sub">Reorder at {qty(i.reorder_point)}</span>
            </span>
            <span className="end">
              <span className="mark">
                {units(i.on_hand, i.unit)} left
              </span>
            </span>
          </li>
        ))}
        {low.length > 6 ? (
          <li>
            <Link href={`${base}/inventory?show=low`}>{low.length - 6} more running low</Link>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export async function Messages({ ctx }: { ctx: Ctx }) {
  const msgs = await recentMessages(ctx);
  if (!msgs.length) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>Messages</h2>
        <span className="aside">AIDE answers when nobody&apos;s free</span>
      </div>
      <ul className="lines">
        {msgs.map((m) => (
          <li key={m.id}>
            <span>
              <span className="small quiet">
                {m.direction === "in" ? fullName(m.contact) || "Someone" : m.by_aide ? "AIDE" : "You"}
                {", "}
                {when(m.created_at, ctx.ws.timezone)}
              </span>
              <span style={{ display: "block" }}>{m.body}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
