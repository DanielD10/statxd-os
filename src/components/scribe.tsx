"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useWriting } from "@/components/writing";
import { scribeDiscard, scribeDraft, scribeSample, scribeStart } from "@/lib/act/ai";
import { codeText, NOTE_PARTS, type NoteDraft } from "@/lib/scribe";

export type ScribeView = {
  id: string;
  status: "recording" | "ready" | "used";
  sample: boolean;
  draft: NoteDraft | null;
  drafted_at: string | null;
  parts: number;
  seconds: number;
  transcript: string;
} | null;

const LABEL: Record<(typeof NOTE_PARTS)[number], string> = {
  subjective: "Subjective",
  objective: "Objective",
  assessment: "Assessment",
  plan: "Plan",
  instructions: "Instructions for the patient",
};

// Each part is its own small file: if the page or the connection drops, what came before is already saved.
const PART_SECONDS = 120;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const length = (s: number) => (s < 60 ? "less than a minute" : `${Math.round(s / 60)} min`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Engine = {
  stream: MediaStream;
  mime: string;
  session: string;
  seq: number;
  rec: MediaRecorder | null;
  rotate: ReturnType<typeof setInterval> | null;
  tick: ReturnType<typeof setInterval> | null;
  chain: Promise<void>;
  failed: { seq: number; blob: Blob }[];
  ctx: AudioContext | null;
  raf: number;
  wake: { release: () => Promise<void> } | null;
  ran: number;
  since: number;
  limit: number;
};

/** Puts a value in a plain input the way typing would, so the page's own listeners hear it. */
function setInput(form: HTMLFormElement | null | undefined, name: string, value: string) {
  const el = form?.elements.namedItem(name);
  if (!(el instanceof HTMLInputElement)) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export function Scribe({
  slug,
  encounterId,
  reason,
  view,
  record,
  sample,
  maxMinutes,
}: {
  slug: string;
  encounterId: string;
  reason: string;
  view: ScribeView;
  /** true, or why recording isn't on here. */
  record: true | string;
  sample: boolean;
  maxMinutes: number;
}) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const [phase, setPhase] = useState<"idle" | "consent" | "recording" | "sending" | "drafting">("idle");
  const [consent, setConsent] = useState(false);
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [heard, setHeard] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [said, setSaid] = useState<{ ok?: string; error?: string } | null>(null);
  const [stranded, setStranded] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const live = phase === "recording" || phase === "sending";

  useEffect(() => {
    if (!live && waiting === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [live, waiting]);

  // Leaving the page stops the microphone.
  useEffect(
    () => () => {
      const e = engine.current;
      if (!e) return;
      if (e.rotate) clearInterval(e.rotate);
      if (e.tick) clearInterval(e.tick);
      cancelAnimationFrame(e.raf);
      e.rec?.stop();
      e.stream.getTracks().forEach((t) => t.stop());
      void e.ctx?.close();
      void e.wake?.release();
    },
    [],
  );

  async function send(e: Engine, seq: number, blob: Blob) {
    setWaiting((n) => n + 1);
    try {
      for (let i = 0; i < 3; i++) {
        try {
          const fd = new FormData();
          fd.set("session", e.session);
          fd.set("seq", String(seq));
          fd.set("audio", blob, `part-${seq}.${e.mime.includes("mp4") ? "m4a" : "webm"}`);
          const r = await fetch(`/w/${slug}/scribe`, { method: "POST", body: fd });
          const j = (await r.json().catch(() => ({}))) as { seconds?: number; error?: string };
          if (r.ok) {
            setHeard((h) => h + (j.seconds ?? 0));
            return;
          }
          if (r.status < 500 && r.status !== 429) {
            setSaid({ error: j.error ?? "A part of the recording was turned away." });
            return;
          }
        } catch {
          // The connection dropped: wait and try again.
        }
        await wait(2500 * (i + 1));
      }
      e.failed.push({ seq, blob });
    } finally {
      setWaiting((n) => n - 1);
    }
  }

  function segment(e: Engine) {
    const r = new MediaRecorder(e.stream, { mimeType: e.mime, audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    const seq = e.seq++;
    r.ondataavailable = (ev) => {
      if (ev.data.size) chunks.push(ev.data);
    };
    r.onstop = () => {
      const blob = new Blob(chunks, { type: e.mime });
      if (blob.size > 2000) e.chain = e.chain.then(() => send(e, seq, blob));
    };
    r.start();
    e.rec = r;
  }

  function finishSegment(e: Engine) {
    const r = e.rec;
    e.rec = null;
    if (!r || r.state === "inactive") return Promise.resolve();
    return new Promise<void>((done) => {
      r.addEventListener("stop", () => setTimeout(done, 0), { once: true });
      r.stop();
    });
  }

  const seconds = (e: Engine) => e.ran + (e.since ? (performance.now() - e.since) / 1000 : 0);

  async function begin(session: string | null, fromSeq: number) {
    setSaid(null);
    setStranded(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      setSaid({ error: "The microphone isn't available. Allow it for this site in the browser, then try again." });
      return;
    }
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
    if (!mime) {
      stream.getTracks().forEach((t) => t.stop());
      setSaid({ error: "This browser can't record audio. Use a current Chrome, Edge or Safari." });
      return;
    }
    let id = session;
    if (!id) {
      const r = await scribeStart(slug, encounterId, consent);
      if (!r.id) {
        stream.getTracks().forEach((t) => t.stop());
        setSaid({ error: r.error ?? "The recording couldn't start." });
        return;
      }
      id = r.id;
    }
    const e: Engine = { stream, mime, session: id, seq: fromSeq, rec: null, rotate: null, tick: null, chain: Promise.resolve(), failed: [], ctx: null, raf: 0, wake: null, ran: 0, since: performance.now(), limit: maxMinutes * 60 };
    engine.current = e;
    segment(e);
    e.rotate = setInterval(() => {
      if (!e.rec) return;
      void finishSegment(e).then(() => {
        if (engine.current === e && e.since) segment(e);
      });
    }, PART_SECONDS * 1000);
    e.tick = setInterval(() => {
      const s = seconds(e);
      setElapsed(s);
      if (s >= e.limit) void stop();
    }, 500);
    // A level meter, so it's plain the microphone is hearing the room.
    try {
      e.ctx = new AudioContext();
      const an = e.ctx.createAnalyser();
      an.fftSize = 512;
      e.ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const draw = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
        meter.current?.style.setProperty("--level", e.since ? level.toFixed(2) : "0");
        e.raf = requestAnimationFrame(draw);
      };
      draw();
    } catch {
      // No meter; the recording still works.
    }
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
      e.wake = (await wl?.request("screen")) ?? null;
    } catch {
      e.wake = null;
    }
    setHeard(0);
    setElapsed(0);
    setPaused(false);
    setPhase("recording");
  }

  async function pause() {
    const e = engine.current;
    if (!e || !e.since) return;
    e.ran = seconds(e);
    e.since = 0;
    setPaused(true);
    await finishSegment(e);
  }

  function resume() {
    const e = engine.current;
    if (!e || e.since) return;
    e.since = performance.now();
    segment(e);
    setPaused(false);
  }

  async function draftFrom(id: string) {
    setPhase("drafting");
    const r = await scribeDraft(slug, id);
    setSaid(r ? { ok: r.ok, error: r.error } : null);
    setPhase("idle");
    router.refresh();
  }

  async function stop() {
    const e = engine.current;
    if (!e) return;
    if (e.rotate) clearInterval(e.rotate);
    if (e.tick) clearInterval(e.tick);
    e.rotate = e.tick = null;
    if (e.since) e.ran = seconds(e);
    e.since = 0;
    setPhase("sending");
    await finishSegment(e);
    cancelAnimationFrame(e.raf);
    e.stream.getTracks().forEach((t) => t.stop());
    void e.ctx?.close();
    void e.wake?.release();
    await e.chain;
    // One more try for any part the connection lost.
    const again = e.failed.splice(0);
    for (const f of again) await send(e, f.seq, f.blob);
    engine.current = null;
    if (e.failed.length) {
      setPhase("idle");
      setStranded(e.session);
      setSaid({ error: `${e.failed.length === 1 ? "One part" : `${e.failed.length} parts`} of the recording didn't send. You can draft from what was heard, or record again.` });
      router.refresh();
      return;
    }
    await draftFrom(e.session);
  }

  function discard(id: string) {
    if (!confirm("Delete this recording's transcript and draft?")) return;
    start(async () => {
      const r = await scribeDiscard(slug, id);
      setSaid(r ? { ok: r.ok, error: r.error } : null);
      router.refresh();
    });
  }

  const status = said ? (
    <p className={`status ${said.error ? "error" : "ok"}`} role={said.error ? "alert" : "status"}>
      {said.error ?? said.ok}
    </p>
  ) : null;

  const transcript = view?.transcript ? (
    <details className="fold scribe-heard">
      <summary className="small">What was heard{view.seconds ? `, ${length(view.seconds)}` : ""}</summary>
      <pre>{view.transcript}</pre>
    </details>
  ) : null;

  if (live) {
    return (
      <div className="scribe live" ref={box} aria-live="polite">
        <div className="scribe-row">
          <span className={`scribe-dot${paused ? " paused" : ""}`} aria-hidden />
          <strong>{phase === "sending" ? "Sending the last part" : paused ? "Paused" : "Recording"}</strong>
          <span className="scribe-clock">{clock(elapsed)}</span>
          <span className="scribe-meter" ref={meter} aria-hidden />
          <span className="small quiet">{waiting ? "Sending…" : heard ? `${length(heard)} heard` : ""}</span>
        </div>
        {phase === "recording" ? (
          <div className="scribe-row">
            <button type="button" className="btn small" onClick={() => void stop()}>
              Stop and draft the note
            </button>
            <button type="button" className="btn ghost small" onClick={() => (paused ? resume() : void pause())}>
              {paused ? "Keep recording" : "Pause"}
            </button>
            <span className="small quiet">Up to {maxMinutes} minutes. The audio isn&rsquo;t kept, only the words.</span>
          </div>
        ) : null}
        {status}
      </div>
    );
  }

  if (phase === "drafting" || busy) {
    return (
      <div className="scribe" aria-live="polite">
        <p className="scribe-row">
          <span className="scribe-dot thinking" aria-hidden />
          <strong>AIDE is drafting the note</strong>
          <span className="small quiet">About half a minute.</span>
        </p>
      </div>
    );
  }

  if (view?.status === "ready" && view.draft) {
    return (
      <div className="scribe" ref={box}>
        <DraftPicker key={view.drafted_at ?? view.id} view={view} boxRef={box} onAgain={() => void draftFrom(view.id)} onDiscard={() => discard(view.id)} />
        {transcript}
        {status}
      </div>
    );
  }

  if (view?.status === "recording" && view.parts > 0) {
    return (
      <div className="scribe">
        <p className="scribe-row">
          <strong>A recording stopped early</strong>
          <span className="small quiet">{length(view.seconds)} heard.</span>
        </p>
        <div className="scribe-row">
          <button type="button" className="btn small" onClick={() => void draftFrom(view.id)}>
            Draft the note from it
          </button>
          {record === true ? (
            <button type="button" className="btn ghost small" onClick={() => void begin(view.id, view.parts)}>
              Record more
            </button>
          ) : null}
          <button type="button" className="linkish small" onClick={() => discard(view.id)}>
            Delete it
          </button>
        </div>
        {transcript}
        {status}
      </div>
    );
  }

  if (phase === "consent") {
    return (
      <div className="scribe">
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>The patient agreed to this visit being recorded</span>
        </label>
        <p className="small quiet">AIDE turns the recording into text as it goes and drafts the note when you stop. The audio isn&rsquo;t kept, and the transcript is deleted when the note is signed.</p>
        <div className="scribe-row">
          <button type="button" className="btn small" disabled={!consent} onClick={() => void begin(null, 0)}>
            Start recording
          </button>
          <button type="button" className="btn ghost small" onClick={() => setPhase("idle")}>
            Not now
          </button>
        </div>
        {status}
      </div>
    );
  }

  return (
    <div className="scribe">
      <div className="scribe-row">
        {record === true ? (
          <button type="button" className="btn small scribe-go" onClick={() => setPhase("consent")}>
            <span className="scribe-dot" aria-hidden /> {view?.status === "used" ? "Record again" : "Record the visit"}
          </button>
        ) : null}
        {sample ? (
          <button
            type="button"
            className="btn ghost small"
            onClick={() =>
              start(async () => {
                setSaid(null);
                const r = await scribeSample(slug, encounterId, reason);
                setSaid(r ? { ok: r.ok, error: r.error } : null);
                router.refresh();
              })
            }
          >
            Try it with a sample visit
          </button>
        ) : null}
        <span className="small quiet">
          {view?.status === "used"
            ? "The draft from the recording is in the note."
            : record === true || sample
              ? "AIDE listens to the visit and drafts this note for you to check and sign."
              : record}
        </span>
      </div>
      {stranded ? (
        <div className="scribe-row">
          <button type="button" className="btn small" onClick={() => void draftFrom(stranded)}>
            Draft from what was heard
          </button>
        </div>
      ) : null}
      {view?.status === "used" ? transcript : null}
      {status}
    </div>
  );
}

function DraftPicker({ view, boxRef, onAgain, onDiscard }: { view: NonNullable<ScribeView>; boxRef: React.RefObject<HTMLDivElement | null>; onAgain: () => void; onDiscard: () => void }) {
  const w = useWriting();
  const d = view.draft!;
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [applied, setApplied] = useState<Record<string, string> | null>(null);
  const parts = NOTE_PARTS.filter((k) => d[k]);
  const code = codeText(d.codes[0]);
  const has = (k: string) => Boolean((w?.values[k] ?? "").trim());
  const on = (k: string) => toggled[k] ?? !has(k);
  const ticked = [...parts.filter(on), ...(code && on("code") ? ["code"] : [])];

  function apply() {
    const form = boxRef.current?.closest("form");
    const before: Record<string, string> = {};
    const fill: Record<string, string> = {};
    for (const k of parts) {
      if (!on(k)) continue;
      before[k] = w?.values[k] ?? "";
      fill[k] = d[k];
    }
    w?.fill(fill);
    if (code && on("code")) {
      const el = form?.elements.namedItem("code");
      before.code = el instanceof HTMLInputElement ? el.value : "";
      setInput(form, "code", code);
    }
    setApplied(before);
  }

  function undo() {
    if (!applied) return;
    const { code: was, ...rest } = applied;
    w?.fill(rest);
    if (was !== undefined) setInput(boxRef.current?.closest("form"), "code", was);
    setApplied(null);
  }

  if (applied) {
    return (
      <>
        <input type="hidden" name="scribe_session" value={view.id} />
        <p className="scribe-row">
          <strong>It&rsquo;s in the note below</strong>
          <span className="small quiet">Read it over and change what you need. It reaches the chart when you save or sign.</span>
          <button type="button" className="linkish small" onClick={undo}>
            Take it back out
          </button>
        </p>
        {d.check.length ? (
          <ul className="scribe-check">
            {d.check.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        ) : null}
      </>
    );
  }

  return (
    <>
      <p className="scribe-row">
        <strong>AIDE&rsquo;s draft</strong>
        <span className="small quiet">
          {view.sample ? "From the sample visit." : `From ${length(view.seconds)} of recording.`} Tick what goes in the note.
        </span>
      </p>
      <ul className="scribe-parts">
        {parts.map((k) => (
          <li key={k}>
            <label className="check">
              <input type="checkbox" checked={on(k)} onChange={(e) => setToggled((t) => ({ ...t, [k]: e.target.checked }))} />
              <span>
                {LABEL[k]}
                {has(k) ? <span className="small quiet"> (replaces what&rsquo;s there)</span> : null}
              </span>
            </label>
            <p>{d[k]}</p>
          </li>
        ))}
        {code ? (
          <li>
            <label className="check">
              <input type="checkbox" checked={on("code")} onChange={(e) => setToggled((t) => ({ ...t, code: e.target.checked }))} />
              <span>
                Diagnosis code
                {has("code") ? <span className="small quiet"> (replaces what&rsquo;s there)</span> : null}
              </span>
            </label>
            <p>
              {code}
              {d.codes.length > 1 ? <span className="small quiet"> Also fits: {d.codes.slice(1).map(codeText).join("; ")}</span> : null}
            </p>
          </li>
        ) : null}
      </ul>
      {d.check.length ? (
        <>
          <p className="small" style={{ marginBottom: 4 }}>
            <strong>Check before you sign</strong>
          </p>
          <ul className="scribe-check">
            {d.check.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="scribe-row">
        <button type="button" className="btn small" disabled={!ticked.length} onClick={apply}>
          Put {ticked.length === parts.length + (code ? 1 : 0) ? "it" : "the ticked parts"} in the note
        </button>
        <button type="button" className="btn ghost small" onClick={onAgain}>
          Draft again
        </button>
        <button type="button" className="linkish small" onClick={onDiscard}>
          Throw it away
        </button>
      </div>
    </>
  );
}
