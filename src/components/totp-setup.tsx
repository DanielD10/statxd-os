"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { confirmTotp, enrollTotp } from "@/lib/act/security";

/** Scan, type the code, done: an authenticator app becomes the second step. */
export function TotpSetup({ next }: { next: string }) {
  const router = useRouter();
  const [step, setStep] = useState<{ factorId: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (!step) {
    return (
      <div className="form-foot">
        <button
          type="button"
          className="btn"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await enrollTotp();
              if (!r.ok) setError(r.error ?? "That didn't start.");
              else setStep({ factorId: r.factorId!, qr: r.qr!, secret: r.secret! });
            })
          }
        >
          {pending ? "Starting" : "Set up an authenticator app"}
        </button>
        {error ? <p className="status error">{error}</p> : null}
      </div>
    );
  }
  return (
    <form
      className="form totp-setup"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const r = await confirmTotp(step.factorId, code, next);
          if (r?.error) setError(r.error);
          else {
            setOk(r?.ok ?? "On.");
            if (r?.go) router.push(r.go);
            else router.refresh();
          }
        });
      }}
    >
      <ol className="plain-list numbered">
        <li>Open Google Authenticator, Microsoft Authenticator, 1Password or any authenticator app, and add an account.</li>
        <li>
          Scan this code.
          {/* The QR code is an SVG Supabase Auth makes; shown as an image, never as markup. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="totp-qr" src={step.qr} alt="QR code for your authenticator app" width={180} height={180} />
          <span className="small quiet" style={{ display: "block" }}>
            Can&apos;t scan? Type this key instead: <code className="totp-secret">{step.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </span>
        </li>
        <li>
          <label className="field" style={{ maxWidth: 220 }}>
            The 6-digit code it shows
            <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} required autoFocus />
          </label>
        </li>
      </ol>
      <div className="form-foot">
        <button className="btn" disabled={pending}>
          {pending ? "Checking" : "Turn it on"}
        </button>
      </div>
      {error ? <p className="status error">{error}</p> : null}
      {ok ? <p className="status ok">{ok}</p> : null}
    </form>
  );
}
