"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { Result } from "@/lib/actions";
import { shrink } from "@/lib/shrink";

export function PhotoUpload({ upload }: { upload: (fd: FormData) => Promise<Result> }) {
  const router = useRouter();
  const files = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok?: string; error?: string } | null>(null);

  async function send(form: HTMLFormElement) {
    const picked = Array.from(files.current?.files ?? []);
    if (!picked.length) {
      setSaid({ error: "Choose a photo, or take one." });
      return;
    }
    const stage = String(new FormData(form).get("stage") ?? "during");
    const caption = String(new FormData(form).get("caption") ?? "");
    let added = 0;
    const problems: string[] = [];
    setSaid(null);
    for (const [i, f] of picked.entries()) {
      setBusy(picked.length > 1 ? `Adding ${i + 1} of ${picked.length}…` : "Adding…");
      try {
        const full = await shrink(f, 1600, 0.82);
        const small = await shrink(f, 480, 0.72);
        const fd = new FormData();
        fd.set("photo", full.blob, "photo.jpg");
        fd.set("thumb", small.blob, "thumb.jpg");
        fd.set("width", String(full.width));
        fd.set("height", String(full.height));
        fd.set("stage", stage);
        fd.set("caption", caption);
        const r = await upload(fd);
        if (r?.error) problems.push(`${f.name}: ${r.error}`);
        else added++;
      } catch (e) {
        problems.push(`${f.name}: ${e instanceof Error && e.message ? e.message : "it couldn't be read. Phone photos in HEIC format need to be saved as JPEG first."}`);
      }
    }
    setBusy(null);
    form.reset();
    setSaid(problems.length ? { error: `${added ? `Added ${added}. ` : ""}${problems.join(" ")}` } : { ok: `Added ${added} ${added === 1 ? "photo" : "photos"}.` });
    router.refresh();
  }

  return (
    <form
      className="form tight photo-upload"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void send(e.currentTarget);
      }}
    >
      <label className="field">
        Photos
        <input ref={files} type="file" name="files" accept="image/*" multiple />
      </label>
      <div className="grid-2">
        <label className="field">
          They show
          <select name="stage" defaultValue="during">
            <option value="before">Before</option>
            <option value="during">The work</option>
            <option value="after">After</option>
            <option value="issue">A problem found</option>
          </select>
        </label>
        <label className="field">
          Caption
          <input name="caption" maxLength={300} placeholder="North slope, after tear-off" />
        </label>
      </div>
      <div className="form-foot">
        <button type="submit" className="btn" disabled={!!busy}>
          {busy ?? "Add photos"}
        </button>
        {said ? (
          <span className={`status ${said.error ? "error" : "ok"}`} role={said.error ? "alert" : "status"}>
            {said.error ?? said.ok}
          </span>
        ) : null}
      </div>
    </form>
  );
}
