"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { Result } from "@/lib/actions";
import { enoughInk, PAD, type FormField } from "@/lib/forms";
import { signFont } from "@/lib/sign-font";

type Action = (fd: FormData) => Promise<Result>;

/**
 * The signing page's form: the questions, the terms, and a signature drawn
 * with a finger or mouse (or typed, for anyone who can't draw one), with
 * the electronic-signature consent the law asks for.
 */
export function SignForm({
  fields,
  needsSignature,
  fullName,
  business,
  estimate,
  sign,
  decline,
}: {
  fields: FormField[];
  needsSignature: boolean;
  fullName: string;
  business: string;
  estimate: boolean;
  sign: Action;
  decline?: Action;
}) {
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const [method, setMethod] = useState<"drawn" | "typed">("drawn");
  const [path, setPath] = useState("");
  const [name, setName] = useState(fullName);
  const router = useRouter();
  const note = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (result?.error) note.current?.focus();
  }, [result]);

  return (
    <>
      <form
        className="sign-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (needsSignature && method === "drawn" && !enoughInk(path)) {
            setResult({ error: "Sign in the box with your finger or mouse, or choose to type your signature.", at: Date.now() });
            return;
          }
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await sign(fd);
            setResult(r);
            if (r?.go) router.push(r.go);
          });
        }}
      >
        {fields.length ? (
          <div className="sign-fields">
            {fields.map((f) => (
              <Question key={f.key} f={f} />
            ))}
          </div>
        ) : null}

        <fieldset className="sign-block">
          <legend>{needsSignature ? "Sign" : "Your name"}</legend>
          <label className="field">
            <span>Your full name</span>
            <input className="input" name="name" autoComplete="name" required minLength={2} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {needsSignature ? (
            <>
              <input type="hidden" name="method" value={method} />
              <input type="hidden" name="path" value={path} />
              <div className="sign-how" role="radiogroup" aria-label="How to sign">
                <label>
                  <input type="radio" name="how" checked={method === "drawn"} onChange={() => (setMethod("drawn"), setResult(null))} /> Draw it
                </label>
                <label>
                  <input type="radio" name="how" checked={method === "typed"} onChange={() => (setMethod("typed"), setResult(null))} /> Type it
                </label>
              </div>
              {method === "drawn" ? (
                <Pad
                  onChange={(p) => {
                    setPath(p);
                    if (p) setResult((r) => (r?.error ? null : r));
                  }}
                />
              ) : (
                <div className="sign-pad typed-preview" aria-live="polite">
                  <span className={signFont.className}>{name.trim() || "Your name"}</span>
                </div>
              )}
              <label className="check sign-agree">
                <input type="checkbox" name="agree" value="yes" required />
                <span>
                  I agree to sign electronically. My electronic signature counts the same as signing on paper, and I can ask {business} for a paper copy instead.
                </span>
              </label>
            </>
          ) : null}
        </fieldset>

        <p ref={note} tabIndex={-1} className={`status ${result?.error ? "error" : "ok"}`} role={result?.error ? "alert" : "status"} aria-live="polite">
          {result?.error ?? (result?.ok && !result.go ? result.ok : "")}
        </p>
        <button className="btn big" type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Sending…" : estimate ? "Accept and sign" : needsSignature ? "Sign and send" : "Send"}
        </button>
      </form>
      {decline ? <Decline action={decline} estimate={estimate} /> : null}
    </>
  );
}

function Question({ f }: { f: FormField }) {
  const name = `a:${f.key}`;
  const help = f.help ? <span className="hint">{f.help}</span> : null;
  const label = (
    <span>
      {f.label}
      {f.required ? null : <span className="optional"> (optional)</span>}
    </span>
  );
  if (f.type === "check")
    return (
      <label className="check">
        <input type="checkbox" name={name} value="yes" required={f.required} />
        {label}
        {help}
      </label>
    );
  if (f.type === "yes_no" || f.type === "choice") {
    const opts = f.type === "yes_no" ? ["Yes", "No"] : (f.options ?? []);
    return (
      <fieldset className="field choices">
        <legend>{label}</legend>
        {help}
        <div className={opts.length <= 3 ? "row" : ""}>
          {opts.map((o) => (
            <label key={o} className="check">
              <input type="radio" name={name} value={o} required={f.required} /> <span>{o}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <label className="field">
      {label}
      {help}
      {f.type === "long" ? (
        <textarea className="input" name={name} rows={3} maxLength={4000} required={f.required} />
      ) : (
        <input
          className="input"
          name={name}
          required={f.required}
          maxLength={f.type === "text" ? 400 : 120}
          type={f.type === "date" ? "date" : f.type === "phone" ? "tel" : f.type === "email" ? "email" : "text"}
          inputMode={f.type === "phone" ? "tel" : undefined}
          autoComplete={f.type === "phone" ? "tel" : f.type === "email" ? "email" : undefined}
        />
      )}
    </label>
  );
}

/** The pad: strokes are kept on a 600 by 200 grid whatever the screen size, as M and L moves. */
function Pad({ onChange }: { onChange: (path: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<string[]>([]);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [inked, setInked] = useState(false);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const fit = () => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      redraw();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function ctx() {
    const c = canvas.current!;
    const g = c.getContext("2d")!;
    g.setTransform(c.width / PAD.width, 0, 0, c.height / PAD.height, 0, 0);
    g.lineWidth = 3.2;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = "#1c2633";
    return g;
  }

  function redraw() {
    const c = canvas.current;
    if (!c) return;
    const g = ctx();
    g.clearRect(0, 0, PAD.width, PAD.height);
    const p = new Path2D(strokes.current.join(" "));
    g.stroke(p);
  }

  function at(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.min(PAD.width, Math.max(0, ((e.clientX - r.left) / r.width) * PAD.width));
    const y = Math.min(PAD.height, Math.max(0, ((e.clientY - r.top) / r.height) * PAD.height));
    return { x: Math.round(x), y: Math.round(y) };
  }

  return (
    <div className="sign-pad">
      <canvas
        ref={canvas}
        aria-label="Signature pad. Draw your signature with a finger or mouse, or choose Type it."
        role="img"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = at(e);
          last.current = p;
          strokes.current.push(`M${p.x} ${p.y}`);
        }}
        onPointerMove={(e) => {
          if (!last.current) return;
          const p = at(e);
          const prev = last.current;
          if (Math.hypot(p.x - prev.x, p.y - prev.y) < 2) return;
          const g = ctx();
          g.beginPath();
          g.moveTo(prev.x, prev.y);
          g.lineTo(p.x, p.y);
          g.stroke();
          strokes.current[strokes.current.length - 1] += ` L${p.x} ${p.y}`;
          last.current = p;
        }}
        onPointerUp={() => {
          last.current = null;
          // A tap with no movement leaves nothing worth keeping.
          strokes.current = strokes.current.filter((s) => s.includes("L"));
          const path = strokes.current.join(" ");
          setInked(path.length > 0);
          onChange(path);
        }}
        onPointerCancel={() => {
          last.current = null;
        }}
      />
      <span className="sign-line" aria-hidden="true">
        ×
      </span>
      {inked ? (
        <button
          type="button"
          className="sign-clear"
          onClick={() => {
            strokes.current = [];
            setInked(false);
            onChange("");
            redraw();
          }}
        >
          Clear
        </button>
      ) : (
        <span className="sign-hint" aria-hidden="true">
          Sign here
        </span>
      )}
    </div>
  );
}

function Decline({ action, estimate }: { action: Action; estimate: boolean }) {
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <details className="sign-decline">
      <summary>{estimate ? "Decline this estimate" : "Decline"}</summary>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await action(fd);
            setResult(r);
            if (r?.go) router.push(r.go);
          });
        }}
      >
        <label className="field">
          <span>
            Anything you want them to know? <span className="optional">(optional)</span>
          </span>
          <textarea className="input" name="reason" rows={2} maxLength={500} />
        </label>
        {result?.error ? (
          <p className="status error" role="alert">
            {result.error}
          </p>
        ) : null}
        <button className="btn ghost" type="submit" disabled={pending}>
          {pending ? "Sending…" : "Decline"}
        </button>
      </form>
    </details>
  );
}
