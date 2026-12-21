import { Writing, WritingArea, type WritingSetup } from "@/components/writing";
import type { Row } from "@/lib/database.types";

/** The fields every record has. Date of birth only where it matters (clinics, gyms). */
export function PersonFields({ person, dob, billing = false, writing }: { person?: Partial<Row<"contacts">>; dob: boolean; billing?: boolean; writing?: WritingSetup }) {
  return (
    <>
      <div className="grid-2">
        <label className="field">
          First name
          <input name="first_name" required maxLength={60} defaultValue={person?.first_name ?? ""} autoComplete="off" />
        </label>
        <label className="field">
          Last name
          <input name="last_name" maxLength={60} defaultValue={person?.last_name ?? ""} autoComplete="off" />
        </label>
      </div>
      <div className="grid-2">
        <label className="field">
          Phone
          <input name="phone" type="tel" inputMode="tel" defaultValue={person?.phone ?? ""} placeholder="210 555 0100" autoComplete="off" />
        </label>
        <label className="field">
          Email
          <input name="email" type="email" defaultValue={person?.email ?? ""} autoComplete="off" />
        </label>
      </div>
      <div className="grid-2">
        {dob ? (
          <label className="field">
            Date of birth
            <input name="dob" type="date" defaultValue={person?.dob ?? ""} />
          </label>
        ) : (
          <label className="field">
            Address
            <input name="address" defaultValue={person?.address ?? ""} autoComplete="off" />
          </label>
        )}
        <label className="field">
          Language
          <select name="lang" defaultValue={person?.lang ?? "en"}>
            <option value="en">English</option>
            <option value="es">Spanish</option>
          </select>
        </label>
      </div>
      {dob ? (
        <label className="field">
          {billing ? "Street address" : "Address"}
          <input name="address" defaultValue={person?.address ?? ""} autoComplete="off" />
        </label>
      ) : null}
      {billing ? (
        <>
          <div className="grid-3">
            <label className="field">
              City
              <input name="city" defaultValue={person?.city ?? ""} autoComplete="off" />
            </label>
            <label className="field">
              State
              <input name="state" maxLength={2} defaultValue={person?.state ?? "TX"} autoComplete="off" />
            </label>
            <label className="field">
              ZIP
              <input name="zip" inputMode="numeric" defaultValue={person?.zip ?? ""} autoComplete="off" />
            </label>
          </div>
          <div className="grid-2">
            <label className="field">
              Sex, as the insurer has it
              <select name="sex" defaultValue={person?.sex ?? ""}>
                <option value="">Not on file</option>
                <option value="F">Female</option>
                <option value="M">Male</option>
                <option value="U">Unknown</option>
              </select>
            </label>
            <label className="field">
              Last visit before StatXD
              <input name="prior_visit_on" type="date" defaultValue={person?.prior_visit_on ?? ""} />
              <span className="hint">From your old system. Decides new or established patient.</span>
            </label>
          </div>
        </>
      ) : null}
      {writing ? (
        <Writing setup={writing}>
          <WritingArea name="notes" label="Notes" rows={2} defaultValue={person?.notes ?? ""} />
        </Writing>
      ) : (
        <label className="field">
          Notes
          <textarea name="notes" rows={2} defaultValue={person?.notes ?? ""} />
        </label>
      )}
    </>
  );
}
