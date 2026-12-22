import { ActionForm, Submit } from "@/components/forms";
import { connectErx, setPrescriber } from "@/lib/act/clinic-connect";
import { agreements, phiAllowed } from "@/lib/baa";
import { dateYear } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";

/** E-prescribing through DoseSpot, under Settings at a clinic: the practice's connection, and each prescriber's DoseSpot number. */
export async function ErxSettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, role } = ctx;
  if (ws.industry !== "clinic") return null;
  const owner = role === "owner";
  const lead = owner || role === "manager";
  const [{ data: erx }, { data: staff }, signed] = await Promise.all([
    supabase.from("erx_settings").select("clinic_id, updated_at").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("staff").select("id, name, npi, dosespot_user_id").eq("workspace_id", ws.id).eq("active", true).not("npi", "is", null).order("name"),
    agreements(supabase),
  ]);
  const held = !phiAllowed(ws, signed.erx);

  return (
    <section className="section" id="erx">
      <div className="section-head">
        <h2>E-prescribing</h2>
        <span className="aside">Through DoseSpot</span>
      </div>
      <p className="small" style={{ marginTop: 0 }}>
        Providers prescribe from a patient&rsquo;s chart. DoseSpot opens on that patient, checks interactions and allergies, and sends the prescription to their pharmacy, controlled
        substances included once DoseSpot has verified the prescriber.
      </p>
      {held ? <p className="status error">Patient information goes to DoseSpot once StatXD&rsquo;s agreement with DoseSpot is signed.</p> : null}
      {ws.is_demo ? (
        <p className="quiet small">The demo shows the button on each chart, but doesn&rsquo;t open DoseSpot.</p>
      ) : erx ? (
        <p className="status ok">
          Connected to DoseSpot clinic {erx.clinic_id} since {dateYear(erx.updated_at, ws.timezone)}.
        </p>
      ) : owner ? (
        <details className="drawer">
          <summary>Connect DoseSpot</summary>
          <ActionForm action={connectErx.bind(null, ws.slug)}>
            <p className="small">DoseSpot gives the practice a clinic ID and a clinic key when the account is set up. The key is stored encrypted and never shown again.</p>
            <div className="grid-2">
              <label className="field">
                Clinic ID
                <input name="clinic_id" inputMode="numeric" required maxLength={12} autoComplete="off" />
              </label>
              <label className="field">
                Clinic key
                <input name="clinic_key" type="password" required autoComplete="off" />
              </label>
            </div>
            <div className="form-foot">
              <Submit busy="Connecting…">Connect</Submit>
            </div>
          </ActionForm>
        </details>
      ) : (
        <p className="quiet small">Not connected yet. The owner connects DoseSpot here.</p>
      )}
      {staff?.length ? (
        <ul className="lines" style={{ marginTop: 12 }}>
          {staff.map((s) => (
            <li key={s.id}>
              <span>
                {s.name}
                <span className="sub">{s.dosespot_user_id ? `DoseSpot prescriber ${s.dosespot_user_id}` : "No DoseSpot number yet"}</span>
              </span>
              {lead ? (
                <span className="end">
                  <ActionForm action={setPrescriber.bind(null, ws.slug, s.id)} className="inline" reset={false}>
                    <label className="field">
                      <span className="sr-only">DoseSpot prescriber number for {s.name}</span>
                      <input name="dosespot_user_id" inputMode="numeric" maxLength={12} defaultValue={s.dosespot_user_id ?? ""} placeholder="DoseSpot number" style={{ width: 150 }} />
                    </label>
                    <Submit className="btn small ghost">Save</Submit>
                  </ActionForm>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet small">Add each provider&rsquo;s NPI on the team page; they show up here to get a DoseSpot number.</p>
      )}
    </section>
  );
}
