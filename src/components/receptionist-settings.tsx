import Link from "next/link";
import { ActionForm, Submit } from "@/components/forms";
import { PracticeCall } from "@/components/practice-call";
import { saveVoiceSettings } from "@/lib/act/voice";
import { aideReady } from "@/lib/aide/claude";
import { has } from "@/lib/industry";
import type { Ctx } from "@/lib/workspace";

const show = (n: string | null | undefined) => (n ? `(${n.slice(-10, -7)}) ${n.slice(-7, -4)}-${n.slice(-4)}` : "");

/** Settings: AIDE answering the business's phone. */
export async function ReceptionistSettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, words } = ctx;
  const [{ data: v }, { data: connected }] = await Promise.all([
    supabase.from("voice_settings").select("*").eq("workspace_id", ws.id).maybeSingle(),
    supabase.rpc("inbound_connected", { p_ws: ws.id }),
  ]);
  const books = has(ws.industry, "schedule");
  return (
    <section className="section" id="phone">
      <div className="section-head">
        <h2>Phone receptionist</h2>
        <span className="aside">AIDE answers your calls</span>
      </div>
      <p className="small quiet" style={{ marginTop: 0 }}>
        AIDE picks up in English or Spanish, {books ? `books, moves and cancels ${words.person}s' appointments, ` : ""}answers what you write below, takes messages for the inbox, and hands
        the caller to your front desk when they ask. Every call is in the <Link href={`/w/${ws.slug}/inbox/calls`}>call log</Link> with a summary.
        {ws.industry === "clinic" ? " It never discusses symptoms or what a visit is for." : ""}
      </p>
      <ActionForm action={saveVoiceSettings.bind(null, ws.slug)} reset={false}>
        <label className="check">
          <input type="checkbox" name="answering" defaultChecked={v?.answering ?? false} /> AIDE answers calls
        </label>
        <div className="grid-2">
          <label className="field">
            Your Twilio number
            <input name="number" inputMode="tel" defaultValue={show(v?.number)} placeholder="(210) 555-0144" />
          </label>
          <label className="field">
            Send callers who want a person to
            <input name="transfer_to" inputMode="tel" defaultValue={show(v?.transfer_to ?? ws.phone)} placeholder="The front desk's phone" />
          </label>
        </div>
        <label className="field">
          Greeting
          <input name="greeting" maxLength={300} defaultValue={v?.greeting ?? ""} placeholder={`Thanks for calling ${ws.name}. How can I help?`} />
        </label>
        <label className="field">
          After hours
          <select name="after_hours" defaultValue={v?.after_hours ?? "answer"}>
            <option value="answer">AIDE answers like it does during the day</option>
            <option value="message">AIDE only takes a message</option>
          </select>
        </label>
        {books ? (
          <div className="actions">
            <label className="check">
              <input type="checkbox" name="can_book" defaultChecked={v?.can_book ?? true} /> Books and moves appointments
            </label>
            <label className="check">
              <input type="checkbox" name="can_cancel" defaultChecked={v?.can_cancel ?? true} /> Cancels appointments
            </label>
          </div>
        ) : (
          <>
            <input type="hidden" name="can_book" value="" />
            <input type="hidden" name="can_cancel" value="" />
          </>
        )}
        <label className="field">
          What AIDE can tell callers
          <textarea
            name="facts"
            rows={5}
            maxLength={4000}
            defaultValue={v?.facts ?? ""}
            placeholder={
              ws.industry === "clinic"
                ? "Insurance we take, new patient paperwork, where to park, the late policy."
                : "Prices, the area you serve, how estimates work, payment options, where to park."
            }
          />
        </label>
        <div className="form-foot">
          <Submit className="btn ghost">Save</Submit>
        </div>
      </ActionForm>
      {!connected ? (
        <p className="small quiet">
          To route your Twilio number&apos;s calls here, connect the phone line from the <Link href={`/w/${ws.slug}/inbox`}>inbox</Link>; it gives the addresses to paste into Twilio.
        </p>
      ) : null}
      <div className="section-head" style={{ marginTop: 22 }}>
        <h3 className="small-head">Try it</h3>
      </div>
      {aideReady() ? <PracticeCall slug={ws.slug} /> : <p className="small quiet">AIDE isn&apos;t switched on yet: ANTHROPIC_API_KEY isn&apos;t set on the server.</p>}
    </section>
  );
}
