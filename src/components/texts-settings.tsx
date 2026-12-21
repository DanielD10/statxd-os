import { saveAutoTexts } from "@/lib/act/collections";
import { ActionForm, Submit } from "@/components/forms";
import { has } from "@/lib/industry";
import { stripeReady } from "@/lib/stripe";
import type { Ctx } from "@/lib/workspace";

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Settings: the texts that go out on their own around appointments. */
export async function AutoTextSettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, words } = ctx;
  if (!has(ws.industry, "schedule")) return null;
  const { data: t } = await supabase.from("auto_texts").select("*").eq("workspace_id", ws.id).maybeSingle();
  const v = t ?? { confirm_on: true, day_before_on: true, day_before_at: 600, hours_before: 2, no_show_on: true, waitlist_on: true, quiet_start: 1200, quiet_end: 480 };
  return (
    <section className="section" id="texts">
      <div className="section-head">
        <h2>Automatic texts</h2>
        <span className="aside">Sent for every booking, in English or Spanish</span>
      </div>
      <p className="small quiet" style={{ marginTop: 0 }}>
        Each {words.person} can reply C to confirm or R to ask for a new time; R lands in the inbox for someone to answer. STOP turns their texts off.
        {ws.industry === "clinic" ? " Texts to patients never say what the visit is for." : ""}
      </p>
      <ActionForm action={saveAutoTexts.bind(null, ws.slug)} reset={false}>
        <label className="check">
          <input type="checkbox" name="confirm_on" defaultChecked={v.confirm_on} /> A confirmation when they book
        </label>
        <div className="grid-2">
          <label className="check" style={{ alignSelf: "end", paddingBottom: 9 }}>
            <input type="checkbox" name="day_before_on" defaultChecked={v.day_before_on} /> A reminder the day before, at
          </label>
          <label className="field">
            <span className="sr-only">Time for the day-before reminder</span>
            <input type="time" name="day_before_at" defaultValue={hhmm(v.day_before_at)} min="08:00" max="20:00" step="900" />
          </label>
        </div>
        <label className="field">
          Another reminder, hours before
          <select name="hours_before" defaultValue={String(v.hours_before)}>
            <option value="0">None</option>
            {[1, 2, 3, 4, 6].map((h) => (
              <option key={h} value={h}>
                {h} hour{h === 1 ? "" : "s"} before
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" name="no_show_on" defaultChecked={v.no_show_on} /> &ldquo;We missed you&rdquo; after a no-show
        </label>
        <label className="check">
          <input type="checkbox" name="waitlist_on" defaultChecked={v.waitlist_on} /> Text the waitlist when a spot opens
        </label>
        <div className="grid-2">
          <label className="field">
            No texts after
            <input type="time" name="quiet_start" defaultValue={hhmm(v.quiet_start)} />
          </label>
          <label className="field">
            Or before
            <input type="time" name="quiet_end" defaultValue={hhmm(v.quiet_end)} />
          </label>
        </div>
        <div className="form-foot">
          <Submit className="btn ghost">Save</Submit>
        </div>
      </ActionForm>
    </section>
  );
}

const STRIPE_SAYS: Record<string, string> = {
  ready: "Stripe is set up. Pay links take cards now.",
  pending: "Stripe still needs a few things from you before it pays out. Finish it below.",
  owner: "Only the owner can set up card payments.",
  demo: "The demo doesn't take real cards.",
  off: "Card payments aren't switched on for StatXD yet.",
  error: "Stripe didn't answer just now. Try again in a minute.",
};

/** Settings: taking cards through each person's pay link, into the business's own Stripe account. */
export async function PaymentSettings({ ctx, said }: { ctx: Ctx; said?: string }) {
  const { supabase, ws, role } = ctx;
  const { data: ps } = await supabase.from("payment_settings").select("stripe_account, charges_enabled").eq("workspace_id", ws.id).maybeSingle();
  const ready = Boolean(ps?.charges_enabled);
  return (
    <section className="section" id="payments">
      <div className="section-head">
        <h2>Card payments</h2>
        <span className="aside">{ready ? "On" : ps?.stripe_account ? "Almost" : "Off"}</span>
      </div>
      {said && STRIPE_SAYS[said] ? (
        <p className={`status ${said === "ready" ? "ok" : said === "pending" ? "" : "error"}`} role="status">
          {STRIPE_SAYS[said]}
        </p>
      ) : null}
      <p className="small" style={{ marginTop: 0 }}>
        {ready
          ? "Pay links and statements take cards. Money goes straight to your own Stripe account, and each payment posts to the right bills by itself."
          : "Turn on card payments and every pay link and statement takes cards. Stripe pays you directly; StatXD never holds the money."}
      </p>
      {ws.is_demo ? (
        <p className="small quiet">The demo shows the pay page, but no card is charged.</p>
      ) : role === "owner" ? (
        stripeReady() ? (
          <form method="post" action={`/w/${ws.slug}/settings/stripe`}>
            <button className={ready ? "btn ghost small" : "btn small"} type="submit">
              {ready ? "Open Stripe setup again" : ps?.stripe_account ? "Finish setting up Stripe" : "Set up card payments with Stripe"}
            </button>
          </form>
        ) : (
          <p className="small quiet">Card payments switch on once StatXD adds its Stripe key.</p>
        )
      ) : (
        <p className="small quiet">The owner sets this up.</p>
      )}
    </section>
  );
}
