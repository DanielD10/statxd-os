import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addReader, removeReader, saveAutopaySettings } from "@/lib/act/cards";
import { LEADS } from "@/lib/act/run";
import { money } from "@/lib/format";
import { can } from "@/lib/industry";
import { stripeTestMode } from "@/lib/stripe";
import type { Ctx } from "@/lib/workspace";

/** Autopay rules and card readers, under Card payments in Settings. */
export async function CardSettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, role } = ctx;
  const [{ data: ps }, { data: readers }, { count: onAutopay }] = await Promise.all([
    supabase.from("payment_settings").select("charges_enabled, autopay_on, autopay_cap").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("card_readers").select("id, label, device_type, simulated").eq("workspace_id", ws.id).eq("active", true).order("label"),
    supabase.from("saved_cards").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("status", "active").eq("autopay", true),
  ]);
  const lead = can(role, LEADS);
  const live = ws.is_demo || Boolean(ps?.charges_enabled);

  return (
    <section className="section" id="cards">
      <div className="section-head">
        <h2>Autopay and card readers</h2>
      </div>
      <p className="small" style={{ marginTop: 0 }}>
        People save a card from their pay link and agree to be charged when bills come due; {onAutopay ? `${onAutopay} ${onAutopay === 1 ? "is" : "are"} on autopay now` : "nobody is on autopay yet"}.
        Card readers take cards at the counter, sent from any open bill.
      </p>

      {lead ? (
        <ActionForm action={saveAutopaySettings.bind(null, ws.slug)} reset={false} className="form tight">
          <label className="check">
            <input type="checkbox" name="on" value="yes" defaultChecked={ps?.autopay_on ?? true} />
            <span>Offer autopay on pay links, and charge saved cards when bills come due</span>
          </label>
          <div className="inline">
            <label className="field">
              Never charge more than this on its own
              <input name="cap" type="number" inputMode="decimal" step="1" min="1" max="100000" defaultValue={Number(ps?.autopay_cap ?? 2500)} required />
            </label>
            <Submit className="btn ghost small">Save</Submit>
          </div>
          <p className="small quiet" style={{ margin: 0 }}>
            A bill over {money(Number(ps?.autopay_cap ?? 2500))} waits for someone to charge it with the person&apos;s OK. A decline is tried again three days later; two in a row stop autopay and text them their pay link.
          </p>
        </ActionForm>
      ) : null}

      <h3 className="sub-head">Card readers</h3>
      {readers?.length ? (
        <ul className="lines">
          {readers.map((r) => (
            <li key={r.id}>
              <span>
                {r.label}
                <span className="sub">
                  {r.device_type || "Stripe reader"}
                  {r.simulated ? (ws.is_demo ? ", pretend for the demo" : ", simulated for testing") : ""}
                </span>
              </span>
              {lead && !ws.is_demo ? (
                <span className="end">
                  <ActionButton action={removeReader.bind(null, ws.slug, r.id)} className="btn ghost small" confirm={`Remove ${r.label}? It stops taking cards here.`}>
                    Remove
                  </ActionButton>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="small quiet">No readers yet.</p>
      )}
      {lead && !ws.is_demo ? (
        live ? (
          <details className="fold">
            <summary>Add a card reader</summary>
            <ActionForm action={addReader.bind(null, ws.slug)} className="form tight">
              <p className="small quiet" style={{ margin: 0 }}>
                On the reader (a Stripe Reader S700 or WisePOS E), open Settings and choose Generate pairing code, then type the code here.
                {stripeTestMode() ? " In test mode, simulated-s700 makes a pretend reader." : ""}
              </p>
              <div className="grid-2">
                <label className="field">
                  Pairing code
                  <input name="code" required autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="sepia-cerulean-aqua" />
                </label>
                <label className="field">
                  Name it
                  <input name="label" maxLength={60} placeholder="Front counter" />
                </label>
              </div>
              <div>
                <Submit className="btn small" busy="Pairing…">
                  Add the reader
                </Submit>
              </div>
            </ActionForm>
          </details>
        ) : (
          <p className="small quiet">Readers can be added once card payments are set up above.</p>
        )
      ) : null}
    </section>
  );
}
