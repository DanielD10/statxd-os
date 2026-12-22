import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addKiosk, kioskOff } from "@/lib/act/desk";
import { when } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";

/** Tablets by the door where members check themselves in. At a gym or studio. */
export async function KioskSettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, role } = ctx;
  if (ws.industry !== "wellness") return null;
  const lead = role === "owner" || role === "manager";
  const { data: kiosks } = await supabase.from("kiosks").select("id, label, created_at, last_used_at").eq("workspace_id", ws.id).eq("active", true).order("created_at");

  return (
    <section className="section" id="kiosk">
      <div className="section-head">
        <h2>Check-in tablets</h2>
      </div>
      <p className="small" style={{ marginTop: 0 }}>
        A tablet by the door where members check themselves in with their phone number, or by holding up the code on their own page. It shows a first name and the plan, nothing
        else.
      </p>
      <ul className="lines">
        {(kiosks ?? []).map((k) => (
          <li key={k.id}>
            <span>
              {k.label}
              <span className="sub">{k.last_used_at ? `Last used ${when(k.last_used_at, ws.timezone)}` : `Set up ${when(k.created_at, ws.timezone)}, not used yet`}</span>
            </span>
            {lead ? (
              <span className="end">
                <ActionButton action={kioskOff.bind(null, ws.slug, k.id)} className="linkish small" confirm={`Turn off the ${k.label} tablet? Its link stops working.`}>
                  Turn off
                </ActionButton>
              </span>
            ) : null}
          </li>
        ))}
        {!kiosks?.length ? <li className="quiet">None set up.</li> : null}
      </ul>
      {lead ? (
        <ActionForm action={addKiosk.bind(null, ws.slug)} className="form inline kiosk-add">
          <label className="field">
            Where it sits
            <input name="label" maxLength={40} placeholder="Front door" />
          </label>
          <Submit className="btn small" busy="Setting up…">
            Set up a tablet
          </Submit>
        </ActionForm>
      ) : null}
    </section>
  );
}
