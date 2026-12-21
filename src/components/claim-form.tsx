import { ActionForm, Submit } from "@/components/forms";
import { POS } from "@/lib/claims/words";
import type { Result } from "@/lib/actions";

export type FormLine = { code: string; modifiers: string[]; pointers: number[]; units: number; charge: number | null; why?: string; description?: string };

/**
 * One claim form for coding a visit and for fixing a draft: where the visit
 * happened, who saw the patient, up to twelve diagnoses, and the lines.
 */
export function ClaimForm({
  action,
  diagnoses,
  lines,
  pos,
  providerId,
  providers,
  fees,
  notes = "",
  saveLabel = "Save draft",
  readyLabel = "Save and mark ready",
}: {
  action: (fd: FormData) => Promise<Result>;
  diagnoses: { code: string; label?: string }[];
  lines: FormLine[];
  pos: string;
  providerId: string | null;
  providers: { id: string; name: string }[];
  fees: { code: string; description: string; charge: number }[];
  notes?: string;
  saveLabel?: string;
  readyLabel?: string;
}) {
  const rows = [...lines, ...Array.from({ length: Math.max(2, 6 - lines.length) }, () => null)];
  const dxSlots = Array.from({ length: 12 }, (_, i) => diagnoses[i] ?? null);
  return (
    <ActionForm action={action} className="form claim-form" reset={false}>
      <div className="grid-2">
        <label className="field">
          Where the visit happened
          <select name="pos" defaultValue={pos}>
            {Object.entries(POS).map(([k, v]) => (
              <option key={k} value={k}>
                {k} {v}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Rendering provider
          <select name="provider_id" defaultValue={providerId ?? ""}>
            <option value="">Choose…</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="dx-grid">
        <legend>Diagnoses, in order of importance</legend>
        {dxSlots.map((d, i) => (
          <label key={i} className="field">
            <span className="small quiet">{i + 1}</span>
            <input name={`dx_${i + 1}`} defaultValue={d?.code ?? ""} title={d?.label ?? undefined} autoCapitalize="characters" spellCheck={false} placeholder={i === 0 ? "J02.0" : ""} />
          </label>
        ))}
      </fieldset>

      <div className="table-wrap">
        <table className="ledger claim-lines">
          <thead>
            <tr>
              <th>Code</th>
              <th>Modifiers</th>
              <th>Diagnoses</th>
              <th className="num">Units</th>
              <th className="num">Charge</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((l, i) => (
              <tr key={i}>
                <td>
                  <input name={`code_${i + 1}`} defaultValue={l?.code ?? ""} list="fee-codes" aria-label={`Line ${i + 1} code`} autoCapitalize="characters" spellCheck={false} />
                  {l?.why ? <p className="why">{l.why}</p> : l?.description ? <p className="why">{l.description}</p> : null}
                </td>
                <td>
                  <input name={`mods_${i + 1}`} defaultValue={l?.modifiers.join(" ") ?? ""} aria-label={`Line ${i + 1} modifiers`} placeholder="25" autoCapitalize="characters" />
                </td>
                <td>
                  <input name={`ptr_${i + 1}`} defaultValue={l?.pointers.join(" ") ?? ""} aria-label={`Line ${i + 1} diagnosis numbers`} placeholder="1" inputMode="numeric" />
                </td>
                <td className="num">
                  <input name={`units_${i + 1}`} defaultValue={l ? String(l.units) : ""} aria-label={`Line ${i + 1} units`} inputMode="decimal" />
                </td>
                <td className="num">
                  <input name={`charge_${i + 1}`} defaultValue={l?.charge ? String(l.charge) : ""} aria-label={`Line ${i + 1} charge`} inputMode="decimal" placeholder="fee" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small quiet">Leave a charge empty to use the fee schedule. Modifiers and diagnosis numbers go in separated by spaces.</p>
      <datalist id="fee-codes">
        {fees.map((f) => (
          <option key={f.code} value={f.code}>
            {f.description}
          </option>
        ))}
      </datalist>

      <label className="field">
        Note on the claim, for your team
        <textarea name="notes" rows={2} defaultValue={notes} />
      </label>
      <div className="form-foot">
        <Submit name="intent" value="draft" className="btn ghost">
          {saveLabel}
        </Submit>
        <Submit name="intent" value="ready" busy="Checking…">
          {readyLabel}
        </Submit>
      </div>
    </ActionForm>
  );
}
