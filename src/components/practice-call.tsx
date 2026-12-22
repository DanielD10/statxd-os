"use client";

import { useRef, useState, useTransition } from "react";
import { hangUpPractice, practiceCall } from "@/lib/act/voice";

type Line = { who: "caller" | "aide"; text: string };

/** Try the receptionist without a phone: type what a caller would say, read what AIDE would say back. */
export function PracticeCall({ slug }: { slug: string }) {
  const [call, setCall] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [said, setSaid] = useState("");
  const [state, setState] = useState<"idle" | "live" | "over">("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const box = useRef<HTMLInputElement>(null);

  const go = (text: string) =>
    start(async () => {
      setError(null);
      const r = await practiceCall(slug, call, text);
      if (!r.ok) {
        setError(r.error ?? "That didn't work.");
        return;
      }
      if (!call) setCall(r.call!);
      setLines((l) => [...l, ...(text ? [{ who: "caller" as const, text }] : []), { who: "aide", text: r.say! }]);
      setSaid("");
      if (r.next !== "listen") setState("over");
      else {
        setState("live");
        setTimeout(() => box.current?.focus(), 0);
      }
    });

  return (
    <div className="practice-call">
      {lines.length ? (
        <ol className="call-lines" aria-live="polite">
          {lines.map((l, i) => (
            <li key={i} className={l.who}>
              <span className="who">{l.who === "aide" ? "AIDE" : "Caller"}</span>
              {l.text}
            </li>
          ))}
        </ol>
      ) : null}
      {state === "idle" ? (
        <button type="button" className="btn" disabled={pending} onClick={() => go("")}>
          {pending ? "Ringing" : "Start a practice call"}
        </button>
      ) : state === "live" ? (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (said.trim()) go(said.trim());
          }}
        >
          <label className="field" style={{ flex: "1 1 280px" }}>
            <span className="sr-only">What the caller says</span>
            <input ref={box} value={said} onChange={(e) => setSaid(e.target.value)} placeholder="Say what a caller would say" maxLength={500} disabled={pending} />
          </label>
          <button className="btn" disabled={pending || !said.trim()}>
            {pending ? "AIDE is answering" : "Say it"}
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={pending}
            onClick={() =>
              start(async () => {
                if (call) await hangUpPractice(slug, call);
                setState("over");
              })
            }
          >
            Hang up
          </button>
        </form>
      ) : (
        <p className="small quiet">
          The call ended. It&apos;s in the call log.{" "}
          <button
            type="button"
            className="linkish"
            onClick={() => {
              setCall(null);
              setLines([]);
              setState("idle");
            }}
          >
            Try another
          </button>
        </p>
      )}
      {error ? <p className="status error">{error}</p> : null}
    </div>
  );
}
