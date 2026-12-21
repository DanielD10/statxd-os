import type { Row } from "@/lib/database.types";

/** The fields every record has. Date of birth only where it matters (clinics, gyms). */
export function PersonFields({ person, dob }: { person?: Partial<Row<"contacts">>; dob: boolean }) {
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
          Address
          <input name="address" defaultValue={person?.address ?? ""} autoComplete="off" />
        </label>
      ) : null}
      <label className="field">
        Notes
        <textarea name="notes" rows={2} defaultValue={person?.notes ?? ""} />
      </label>
    </>
  );
}
