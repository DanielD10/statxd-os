"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { syncQbo } from "@/lib/act/qbo";

/** Sends the books in chunks until QuickBooks has every changed day. */
export function QboSync({ slug }: { slug: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="form-foot">
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setNote(null);
          let total = 0;
          for (let i = 0; i < 50; i++) {
            const r = await syncQbo(slug);
            total += r.sent;
            if (!r.ok) {
              setNote({ ok: false, text: r.error ?? "QuickBooks didn't answer." });
              break;
            }
            setNote({ ok: true, text: r.left ? `${total} days sent, ${r.left} to go` : r.message });
            if (!r.left) break;
          }
          setBusy(false);
          router.refresh();
        }}
      >
        {busy ? "Sending" : "Send the books now"}
      </button>
      {note ? (
        <p className={`status ${note.ok ? "ok" : "error"}`} aria-live="polite">
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
