import Link from "next/link";
import type { Ctx } from "@/lib/workspace";

type Finding = { kind: string; title: string; detail: string; link: string };

const WHERE: Record<string, string> = { money: "money", schedule: "schedule", collections: "collections", claims: "claims", billing: "billing", inventory: "inventory" };

/** Out of the ordinary this week, against the weeks before: for the people who run the place. */
export async function WorthALook({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base, role } = ctx;
  if (!["owner", "manager", "billing"].includes(role)) return null;
  const { data } = await supabase.rpc("anomalies", { p_ws: ws.id });
  const list = (data ?? []) as unknown as Finding[];
  if (!list.length) return null;
  return (
    <section className="section look">
      <div className="section-head">
        <h2>Out of the ordinary</h2>
        <span className="aside">Against the weeks before</span>
      </div>
      <ul className="lines">
        {list.map((f) => (
          <li key={f.kind}>
            <span>
              <strong>{f.title}</strong>
              <span className="sub">{f.detail}</span>
            </span>
            {WHERE[f.link] ? (
              <span className="end">
                <Link href={`${base}/${WHERE[f.link]}`} className="small">
                  Look
                </Link>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
