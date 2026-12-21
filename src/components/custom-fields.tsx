import type { CustomField } from "@/lib/oil";

/** Inputs for a business's own fields, named custom.<key> so the action can read them back. */
export function CustomInputs({ fields, values }: { fields: CustomField[]; values?: Record<string, unknown> | null }) {
  if (!fields.length) return null;
  const v = values ?? {};
  return (
    <div className="grid-2">
      <input type="hidden" name="has_custom" value="1" />
      {fields.map((f) => {
        const name = `custom.${f.key}`;
        const now = v[f.key];
        if (f.kind === "yes_no")
          return (
            <label key={f.id} className="check">
              <input type="checkbox" name={name} defaultChecked={Boolean(now)} />
              <span>{f.label}</span>
            </label>
          );
        return (
          <label key={f.id} className="field">
            {f.label}
            {f.unit ? `, ${f.unit}` : ""}
            {f.kind === "choice" ? (
              <select name={name} defaultValue={now == null ? "" : String(now)}>
                <option value="" />
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input name={name} type={f.kind === "date" ? "date" : "text"} inputMode={f.kind === "number" ? "decimal" : undefined} defaultValue={now == null ? "" : String(now)} />
            )}
          </label>
        );
      })}
    </div>
  );
}
