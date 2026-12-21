import type { Metadata } from "next";
import Link from "next/link";
import { money } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "My pay" };

const day = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

type Mine = { id: string; pay_date: string; period_start: string; period_end: string; kind: string; gross: number; net: number; check_number: number | null };

export default async function MyPay({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const { supabase, ws, base } = await loadWorkspace(slug);
  const { data } = await supabase.rpc("my_pay", { p_ws: ws.id });
  const mine = (data as unknown as Mine[]) ?? [];
  const year = new Date().getFullYear();
  const thisYear = mine.filter((m) => m.pay_date.startsWith(String(year)));
  return (
    <>
      <div className="head">
        <div>
          <h1>My pay</h1>
          <p className="lede">Your pay stubs, once each run is approved.</p>
        </div>
      </div>
      {mine.length ? (
        <>
          <dl className="figures">
            <div>
              <dt>Gross this year</dt>
              <dd>{money(thisYear.reduce((t, m) => t + Number(m.gross), 0))}</dd>
            </div>
            <div>
              <dt>Take-home this year</dt>
              <dd>{money(thisYear.reduce((t, m) => t + Number(m.net), 0))}</dd>
            </div>
          </dl>
          <section className="section">
            <ul className="lines">
              {mine.map((m) => (
                <li key={m.id}>
                  <span>
                    <Link href={`${base}/pay/${m.id}`}>{day(m.pay_date)}</Link>
                    <span className="sub">{m.kind === "off_cycle" ? "Off-cycle pay" : `For ${day(m.period_start)} to ${day(m.period_end)}`}</span>
                  </span>
                  <span className="end">{money(m.net)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <p className="empty">No pay stubs yet. If you&rsquo;re paid here and see none, ask an owner to link your login to your name on the team.</p>
      )}
    </>
  );
}
