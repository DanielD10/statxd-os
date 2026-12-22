import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { PhotoUpload } from "@/components/photo-upload";
import { addPhoto, removePhoto, setPhoto, sharePhoto } from "@/lib/act/jobs";
import { when } from "@/lib/format";
import type { Ctx } from "@/lib/workspace";

const STAGES: { key: string; label: string }[] = [
  { key: "before", label: "Before" },
  { key: "during", label: "The work" },
  { key: "after", label: "After" },
  { key: "issue", label: "Problems found" },
];

/** Photos from the job site: taken on a phone, kept with the job, and shared with the customer one by one. */
export async function JobPhotos({ ctx, slug, jobId, customer }: { ctx: Ctx; slug: string; jobId: string; customer: string | null }) {
  const { supabase, ws, base, user, role } = ctx;
  const { data } = await supabase
    .from("job_photos")
    .select("id, stage, caption, width, height, shared, taken_at, taken_by, by_name")
    .eq("job_id", jobId)
    .eq("workspace_id", ws.id)
    .order("taken_at", { ascending: false });
  const photos = data ?? [];
  const lead = role === "owner" || role === "manager";
  const src = (id: string, thumb = false) => `${base}/jobs/${jobId}/photos/${id}${thumb ? "?size=thumb" : ""}`;
  const shared = photos.filter((p) => p.shared).length;

  return (
    <section className="section" id="photos">
      <div className="section-head">
        <h2>Photos</h2>
        <span className="aside">
          {photos.length ? `${photos.length} so far` : "None yet"}
          {customer && shared ? `, ${shared} shared with ${customer}` : ""}
        </span>
      </div>
      <PhotoUpload upload={addPhoto.bind(null, slug, jobId)} />
      {STAGES.map((st) => {
        const these = photos.filter((p) => p.stage === st.key);
        if (!these.length) return null;
        return (
          <div key={st.key} className="photo-group">
            <h3>{st.label}</h3>
            <ul className="photo-grid">
              {these.map((p) => {
                const mine = lead || p.taken_by === user.id;
                return (
                  <li key={p.id} className={p.shared ? "shared" : undefined}>
                    <a href={src(p.id)} target="_blank" rel="noopener noreferrer" className="photo-link">
                      {/* eslint-disable-next-line @next/next/no-img-element -- served from our own route, already small */}
                      <img src={src(p.id, true)} alt={p.caption || `${st.label} photo`} width={p.width} height={p.height} loading="lazy" decoding="async" />
                    </a>
                    <div className="photo-meta">
                      {p.caption ? <p className="photo-caption">{p.caption}</p> : null}
                      <p className="small quiet">
                        {p.by_name ? `${p.by_name}, ` : ""}
                        {when(p.taken_at, ws.timezone)}
                      </p>
                      {mine ? (
                        <div className="photo-actions">
                          {customer ? (
                            <ActionButton action={sharePhoto.bind(null, slug, p.id, !p.shared)} className="linkish small">
                              {p.shared ? `Shared with ${customer}. Unshare` : `Share with ${customer}`}
                            </ActionButton>
                          ) : null}
                          <details className="fold">
                            <summary>Edit</summary>
                            <ActionForm action={setPhoto.bind(null, slug, p.id)} className="form tight" reset={false}>
                              <label className="field">
                                Caption
                                <input name="caption" maxLength={300} defaultValue={p.caption} />
                              </label>
                              <label className="field">
                                It shows
                                <select name="stage" defaultValue={p.stage}>
                                  {STAGES.map((s) => (
                                    <option key={s.key} value={s.key}>
                                      {s.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div className="form-foot">
                                <Submit className="btn small">Save</Submit>
                              </div>
                            </ActionForm>
                          </details>
                          <ActionButton action={removePhoto.bind(null, slug, p.id)} className="linkish small danger" confirm="Remove this photo for good?">
                            Remove
                          </ActionButton>
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
