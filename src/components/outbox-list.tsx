import { cancelText } from "@/lib/act/collections";
import { ActionButton } from "@/components/forms";
import { ahead, fullName, nowMs, when } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";

const KIND: Record<string, string> = {
  confirm: "Booking confirmation",
  moved: "New time",
  reminder: "Day-before reminder",
  soon: "Same-day reminder",
  no_show: "Missed you",
  waitlist: "Waitlist opening",
  reply: "Reply",
  dunning: "Balance reminder",
  promise: "Promise-day reminder",
  plan: "Plan payment reminder",
};
const STATUS: Record<string, [string, string]> = {
  queued: ["goes out", "wait"],
  sending: ["sending", "wait"],
  held: ["held", "off"],
  sent: ["sent", "ok"],
  logged: ["saved", "ok"],
  failed: ["failed", "off"],
  cancelled: ["cancelled", "off"],
  skipped: ["skipped", "off"],
};

/** Texts that go out on their own: what's lined up, what just went, and a way to call one off. */
export async function OutboxList({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, base } = ctx;
  const t = nowMs();
  const since = new Date(t - 3 * 86400_000).toISOString();
  const until = new Date(t + 7 * 86400_000).toISOString();
  const { data: rows } = await supabase
    .from("outbox")
    .select("id, kind, body, status, note, send_after, sent_at, contact:contacts(id, first_name, last_name)")
    .eq("workspace_id", ws.id)
    .gte("send_after", since)
    .lte("send_after", until)
    .order("send_after", { ascending: true })
    .limit(300);
  const now = new Date(t).toISOString();
  const list = rows ?? [];
  // A demo never sends: what's past due shows as saved.
  const state = (r: (typeof list)[number]) => (ws.is_demo && r.status === "queued" && r.send_after <= now ? "logged" : r.status);
  const lined = list.filter((r) => ["queued", "held", "sending"].includes(state(r)));
  const done = list.filter((r) => !["queued", "held", "sending"].includes(state(r))).reverse();
  const show = (body: string) => body.replaceAll("{link}", "[pay link]").replaceAll("{book}", "[booking page]");

  const item = (r: (typeof list)[number]) => {
    const st = state(r);
    const c = r.contact as unknown as { id: string; first_name: string; last_name: string } | null;
    return (
      <li key={r.id}>
        <span>
          <b>{c ? fullName(c) : "Someone"}</b> <span className="quiet small">{KIND[r.kind] ?? r.kind}</span>
          <span className="sub">{show(r.body)}</span>
          {r.note && st !== "logged" ? <span className="sub">{r.note}</span> : null}
        </span>
        <span className="end">
          <span className={`tag ${STATUS[st]?.[1] ?? ""}`}>{STATUS[st]?.[0] ?? st}</span>
          <span className="sub">{["queued", "held", "sending"].includes(st) ? ahead(r.send_after, ws.timezone, new Date(t)) : when(r.sent_at ?? r.send_after, ws.timezone, new Date(t))}</span>
          {st === "queued" || st === "held" ? (
            <ActionButton action={cancelText.bind(null, ws.slug, r.id)} className="linkish small" confirm="Cancel this text?">
              Cancel
            </ActionButton>
          ) : null}
          {c ? (
            <a className="sub" href={`${base}/inbox?c=${c.id}`}>
              Conversation
            </a>
          ) : null}
        </span>
      </li>
    );
  };

  return (
    <div className="cols">
      <section className="section" style={{ minWidth: 0 }}>
        <div className="section-head">
          <h2>Lined up</h2>
          <span className="aside">{lined.length ? `${lined.length} in the next week` : "Nothing waiting"}</span>
        </div>
        {lined.length ? <ul className="lines">{lined.map(item)}</ul> : <p className="empty">Nothing lined up. Bookings and balances add texts here as they come due.</p>}
        <div className="section-head" style={{ marginTop: 28 }}>
          <h2>Gone out</h2>
          <span className="aside">The last three days</span>
        </div>
        {done.length ? <ul className="lines">{done.slice(0, 120).map(item)}</ul> : <p className="empty">Nothing sent in the last three days.</p>}
      </section>
      <aside>
        <section className="section">
          <div className="section-head">
            <h2>How these work</h2>
          </div>
          <ul className="plain-list small">
            <li>Bookings line up a confirmation and reminders. Moving or cancelling a booking updates them.</li>
            <li>Balances get reminders with the pay link on the days set under Collections.</li>
            <li>Nothing goes out at night: texts wait until morning.</li>
            {ws.industry === "clinic" ? <li>Patient texts are held until real patient data is switched on and the texting agreement is signed.</li> : null}
            {ws.is_demo ? <li>This is a demo: nothing is really sent.</li> : null}
          </ul>
        </section>
      </aside>
    </div>
  );
}
