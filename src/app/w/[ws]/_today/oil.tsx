import Link from "next/link";
import { TicketTag } from "@/components/bits";
import { addDays, longDate, money, plural } from "@/lib/format";
import { change, EQUIP_STATUS, one, pct, whole, type FieldReport, type ProductionReport } from "@/lib/oil";
import type { Ctx } from "@/lib/workspace";
import { Messages, StockWaiting } from "./shared";
import { AideBrief } from "@/components/aide-brief";
import { WorthALook } from "@/components/worth-a-look";

/**
 * Today for an operator with a service crew: what the wells made yesterday
 * against their week, what needs a look before the pumpers head out, and
 * the tickets and trucks.
 */
export async function TodayOil({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, today } = ctx;
  const yday = addDays(today, -1);
  const [{ data: day }, { data: week }, { data: fr }, { data: drafts }] = await Promise.all([
    supabase.rpc("production_report", { p_ws: ws.id, p_from: yday, p_to: yday }),
    supabase.rpc("production_report", { p_ws: ws.id, p_from: addDays(yday, -7), p_to: addDays(yday, -1) }),
    supabase.rpc("field_report", { p_ws: ws.id, p_from: addDays(today, -29), p_to: today }),
    supabase
      .from("field_tickets")
      .select("id, number, lease_name, well_name, status, subtotal, contact:contacts(first_name, last_name)")
      .eq("workspace_id", ws.id)
      .in("status", ["draft", "signed"])
      .order("work_on", { ascending: false })
      .limit(8),
  ]);
  const y = day as unknown as ProductionReport | null;
  const wk = week as unknown as ProductionReport | null;
  const f = fr as unknown as FieldReport | null;
  const per = (k: "oil" | "gas" | "water") => (wk ? Number(wk.totals[k]) / Math.max(Number(wk.totals.days) || 0, 1) : 0);
  const fig = (label: string, now: number, avg: number, unit: string) => {
    const c = change(now, avg);
    return (
      <div>
        <dt>{label}</dt>
        <dd>
          {whole(now)}
          <span className="unit"> {unit}</span>
        </dd>
        {c ? <span className={`delta ${c.down ? "down" : "up"}`}>{c.text} on the week&rsquo;s average</span> : null}
      </div>
    );
  };
  const producing = y?.wells.filter((w) => w.status === "producing").length ?? 0;
  const down = y?.flags.filter((x) => x.kind === "down" || x.kind === "missing").length ?? 0;
  const trouble = (f?.equipment ?? []).filter((e) => e.status === "down" || e.service_due);

  return (
    <>
      <div className="head">
        <div>
          <h1>{longDate(today)}</h1>
          <p className="lede">
            Yesterday&rsquo;s gauge sheet: {producing} producing wells{down ? `, ${plural(down, "needs", "need")} a look before the routes go out` : ", all running"}.
          </p>
        </div>
        <div className="actions">
          <Link className="btn" href={`${base}/production/gauge`}>
            Gauge sheet
          </Link>
          <Link className="btn ghost" href={`${base}/tickets`}>
            Field tickets
          </Link>
        </div>
      </div>

      {y ? (
        <dl className="figures">
          {fig("Oil yesterday", Number(y.totals.oil), per("oil"), "bbl")}
          {fig("Gas yesterday", Number(y.totals.gas), per("gas"), "mcf")}
          {fig("Water yesterday", Number(y.totals.water), per("water"), "bbl")}
          <div>
            <dt>Uptime</dt>
            <dd>{pct(y.totals.uptime)}</dd>
          </div>
        </dl>
      ) : null}

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>Needs a look</h2>
              <Link href={`${base}/production`} className="aside">
                Production
              </Link>
            </div>
            {y?.flags.length ? (
              <ul className="issues">
                {y.flags.map((x) => (
                  <li key={`${x.well_id}-${x.kind}`} className={x.kind === "missing" || x.kind === "pressure" ? "warning" : "error"}>
                    <Link href={`${base}/wells/${x.well_id}`}>{x.name}</Link>: {x.text}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Every well made what it usually does.</p>
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Tickets waiting</h2>
              {f ? (
                <span className="aside">
                  {money(f.unbilled.amount)} signed and not billed
                </span>
              ) : null}
            </div>
            {drafts?.length ? (
              <ul className="lines">
                {drafts.map((t) => (
                  <li key={t.id}>
                    <span>
                      <Link href={`${base}/tickets/${t.id}`}>
                        No. {t.number}, {[t.lease_name, t.well_name].filter(Boolean).join(", ")}
                      </Link>
                      <span className="sub">{t.contact ? `${t.contact.first_name} ${t.contact.last_name}`.trim() : "No customer yet"}</span>
                    </span>
                    <span className="end">
                      {money(t.subtotal)} <TicketTag status={t.status} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Every ticket is signed and billed.</p>
            )}
          </section>
        </div>

        <aside>
          <AideBrief ctx={ctx} />
          <WorthALook ctx={ctx} />
          {trouble.length ? (
            <section className="section">
              <div className="section-head">
                <h2>Equipment</h2>
                <Link href={`${base}/equipment`} className="aside">
                  All units
                </Link>
              </div>
              <ul className="lines">
                {trouble.map((e) => (
                  <li key={e.id}>
                    <span>
                      {e.name}
                      <span className="sub">
                        {e.status === "down" ? "Out of service" : (e.hours_to_service ?? 0) < 0 ? `Service due, ${one(-(e.hours_to_service ?? 0))} h over` : "Service due now"}
                      </span>
                    </span>
                    <span className="end">
                      <span className={`tag ${e.status === "down" ? "bad" : "wait"}`}>{e.status === "down" ? EQUIP_STATUS.down : "service"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <Messages ctx={ctx} />
          <StockWaiting ctx={ctx} title="Supplies" />
        </aside>
      </div>
    </>
  );
}
