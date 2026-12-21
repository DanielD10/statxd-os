"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { decide } from "@/lib/act/aide";
import type { Proposal } from "@/lib/aide/converse";
import { nowMs } from "@/lib/format";

export type AideMessage = { id: string; role: "user" | "assistant"; body: string; actions: Proposal[]; created_at: string };

const KIND: Record<string, string> = { message: "Message", book: "Booking", note: "Note", team: "Team post" };

/** A conversation with AIDE. What it proposes shows as a card with a yes and a no. */
export function AideChat({ slug, initial, starters, ready }: { slug: string; initial: AideMessage[]; starters: string[]; ready: boolean }) {
  const [list, setList] = useState(initial);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [list.length, busy]);

  async function ask(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setError(null);
    setBusy(true);
    setDraft("");
    const at = nowMs();
    const mine: AideMessage = { id: `local-${at}`, role: "user", body: message, actions: [], created_at: new Date(at).toISOString() };
    setList((l) => [...l, mine]);
    try {
      const res = await fetch(`/w/${slug}/aide/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message }) });
      const data = (await res.json()) as { message?: AideMessage; error?: string };
      if (!res.ok || !data.message) throw new Error(data.error ?? "AIDE couldn't answer just now.");
      setList((l) => [...l, { ...data.message!, role: "assistant", actions: data.message!.actions ?? [] }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "AIDE couldn't answer just now.");
      setDraft(message);
    } finally {
      setBusy(false);
    }
  }

  function choose(m: AideMessage, i: number, yes: boolean) {
    start(async () => {
      const r = await decide(slug, m.id, i, yes);
      if (r?.error) {
        setError(r.error);
        return;
      }
      setList((l) => l.map((x) => (x.id === m.id ? { ...x, actions: x.actions.map((a, j) => (j === i ? { ...a, state: yes ? "done" : "skipped", result: r?.ok } : a)) } : x)));
      router.refresh();
    });
  }

  return (
    <div className="aide">
      <div className="aide-log" aria-live="polite">
        {!list.length ? (
          <div className="aide-empty">
            <p>Ask about today, a customer, the schedule, money owed, stock, or anything else in StatXD. AIDE looks it up with your permissions and proposes anything it would do.</p>
            <div className="aide-starters">
              {starters.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => ask(s)} disabled={!ready || busy}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {list.map((m) => (
          <div key={m.id} className={`aide-msg ${m.role}`}>
            <div className="aide-body">{m.body}</div>
            {m.actions.map((a, i) => (
              <div key={i} className={`aide-card ${a.state ?? "open"}`}>
                <span className="small quiet">{KIND[a.kind]}</span>
                <p>{a.summary}</p>
                {a.state === "open" || !a.state ? (
                  <div className="aide-card-do">
                    <button type="button" className="btn small" disabled={pending} onClick={() => choose(m, i, true)}>
                      {a.kind === "message" ? "Send it" : a.kind === "book" ? "Book it" : a.kind === "team" ? "Post it" : "Add it"}
                    </button>
                    <button type="button" className="btn ghost small" disabled={pending} onClick={() => choose(m, i, false)}>
                      Skip
                    </button>
                  </div>
                ) : (
                  <p className="small quiet">{a.state === "done" ? a.result || "Done." : "Skipped."}</p>
                )}
              </div>
            ))}
          </div>
        ))}
        {busy ? <div className="aide-msg assistant thinking">Looking it up…</div> : null}
        <div ref={end} />
      </div>
      {error ? (
        <p className="status error" role="alert">
          {error}
        </p>
      ) : null}
      <form
        className="aide-ask"
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
      >
        <label className="sr-only" htmlFor="aide-q">
          Ask AIDE
        </label>
        <textarea
          id="aide-q"
          value={draft}
          rows={2}
          maxLength={4000}
          disabled={!ready}
          placeholder={ready ? "Ask AIDE" : "AIDE turns on once the server has its key"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              ask(draft);
            }
          }}
        />
        <button type="submit" className="btn" disabled={!ready || busy || !draft.trim()}>
          {busy ? "Asking…" : "Ask"}
        </button>
      </form>
    </div>
  );
}
