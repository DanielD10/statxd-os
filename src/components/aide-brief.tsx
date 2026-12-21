import { writeBrief } from "@/lib/act/aide";
import { ActionButton } from "@/components/forms";
import { aideReady } from "@/lib/aide/claude";
import type { Ctx } from "@/lib/workspace";

/** The morning briefing on Today: written once a day by AIDE, kept for the whole team. */
export async function AideBrief({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, today } = ctx;
  if (!aideReady()) return null;
  const { data } = await supabase.from("aide_briefs").select("body, created_at").eq("workspace_id", ws.id).eq("day", today).maybeSingle();
  return (
    <section className="section brief">
      <div className="section-head">
        <h2>AIDE&rsquo;s briefing</h2>
        {data ? <span className="aside">Written {new Date(data.created_at).toLocaleTimeString("en-US", { timeZone: ws.timezone, hour: "numeric", minute: "2-digit" })}</span> : null}
      </div>
      {data ? (
        <ul className="brief-lines">
          {data.body
            .split("\n")
            .map((l) => l.replace(/^[-•*]\s*/, "").trim())
            .filter(Boolean)
            .map((l, i) => (
              <li key={i}>{l}</li>
            ))}
        </ul>
      ) : (
        <p className="small quiet" style={{ marginBottom: 8 }}>
          A few lines on what matters today, from everything in StatXD.
        </p>
      )}
      <ActionButton action={writeBrief.bind(null, ws.slug)} className="btn ghost small" busy="Writing…">
        {data ? "Write it again" : "Write today's briefing"}
      </ActionButton>
    </section>
  );
}

