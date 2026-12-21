import { addCustomField, toggleCustomField } from "@/lib/act/oil";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { has, INDUSTRY } from "@/lib/industry";
import type { Ctx } from "@/lib/workspace";

const KIND: Record<string, string> = { text: "Text", number: "Number", date: "Date", choice: "A choice from a list", yes_no: "Yes or no" };

/** Settings: the fields a business adds to its own records, for whatever else it tracks. */
export async function OwnFields({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, words } = ctx;
  const i = ws.industry;
  const entities: [string, string][] = [
    ["contacts", INDUSTRY[i].people],
    ...(has(i, "jobs") ? ([["jobs", words.job ? words.job.many.replace(/^./, (c) => c.toUpperCase()) : "Jobs"]] as [string, string][]) : []),
    ...(has(i, "production")
      ? ([
          ["wells", "Wells"],
          ["leases", "Leases"],
          ["well_readings", "Daily well readings"],
        ] as [string, string][])
      : []),
    ...(has(i, "field")
      ? ([
          ["field_tickets", "Field tickets"],
          ["equipment", "Equipment"],
        ] as [string, string][])
      : []),
  ];
  const { data } = await supabase.from("custom_fields").select("*").eq("workspace_id", ws.id).order("entity").order("position");
  const name = new Map(entities);
  const slug = ws.slug;

  return (
    <section className="section">
      <div className="section-head">
        <h2>Your own fields</h2>
        <span className="aside">Anything else you track, on the forms where you&rsquo;d fill it in</span>
      </div>
      {data?.length ? (
        <ul className="lines">
          {data
            .filter((f) => name.has(f.entity))
            .map((f) => (
              <li key={f.id}>
                <span className={f.active ? undefined : "quiet"}>
                  {f.label}
                  {f.unit ? `, ${f.unit}` : ""}
                  <span className="sub">
                    {name.get(f.entity)}. {KIND[f.kind]}
                    {f.kind === "choice" && f.options.length ? `: ${f.options.join(", ")}` : ""}
                    {f.entity === "well_readings" && f.kind === "number" ? ". Added up on the production page" : ""}
                  </span>
                </span>
                <span className="end">
                  <ActionButton action={toggleCustomField.bind(null, slug, f.id, !f.active)} className="linkish small">
                    {f.active ? "Hide" : "Show again"}
                  </ActionButton>
                </span>
              </li>
            ))}
        </ul>
      ) : (
        <p className="empty">None yet. A gate code on customers, a rod string on wells, a permit number on jobs: add what you need.</p>
      )}
      <ActionForm action={addCustomField.bind(null, slug)}>
        <div className="grid-2">
          <label className="field">
            Field name
            <input name="label" required maxLength={60} />
          </label>
          <label className="field">
            On
            <select name="entity" defaultValue={entities[0][0]}>
              {entities.map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Kind of answer
            <select name="kind" defaultValue="text">
              {Object.entries(KIND).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Unit
            <input name="unit" maxLength={16} />
            <span className="hint">For numbers, like gal or psi</span>
          </label>
        </div>
        <label className="field">
          Choices
          <input name="options" />
          <span className="hint">For a choice from a list, separated by commas</span>
        </label>
        <div className="form-foot">
          <Submit className="btn ghost">Add field</Submit>
        </div>
      </ActionForm>
    </section>
  );
}
