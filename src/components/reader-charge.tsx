"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { ReaderNow } from "@/lib/act/cards";

type Reader = { id: string; label: string; simulated: boolean };

/**
 * Charging a bill on a card reader: pick the reader, send the amount, and
 * watch for the answer while the person taps their card. A decline can go
 * back to the reader for another card without starting over.
 */
export function ReaderCharge({
  readers,
  owed,
  testMode,
  start,
  poll,
  cancel,
  retry,
  testCard,
}: {
  readers: Reader[];
  owed: number;
  testMode: boolean;
  start: (fd: FormData) => Promise<{ charge?: string; error?: string }>;
  poll: (charge: string) => Promise<ReaderNow>;
  cancel: (charge: string) => Promise<ReaderNow>;
  retry: (charge: string) => Promise<ReaderNow>;
  testCard: (charge: string) => Promise<ReaderNow>;
}) {
  const [charge, setCharge] = useState<string | null>(null);
  const [now, setNow] = useState<ReaderNow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readerId, setReaderId] = useState(readers[0]?.id ?? "");
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const busy = useRef(false);
  const reader = readers.find((r) => r.id === readerId);

  useEffect(() => {
    if (!charge || !now || (now.state !== "waiting" && now.state !== "approved")) return;
    const t = setInterval(async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const n = await poll(charge);
        setNow(n);
        setError(n.error ?? null);
        // Long enough to read "Paid", then the bill shows it.
        if (n.state === "paid") setTimeout(() => router.refresh(), 2500);
      } finally {
        busy.current = false;
      }
    }, 2000);
    return () => clearInterval(t);
  }, [charge, now, poll, router]);

  if (!charge || !now || now.state === "cancelled") {
    return (
      <form
        className="form tight reader-form"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          startTransition(async () => {
            setError(null);
            const r = await start(fd);
            if (r.error || !r.charge) return setError(r.error ?? "That didn't go through.");
            setCharge(r.charge);
            setNow({ state: "waiting" });
          });
        }}
      >
        {now?.state === "cancelled" ? <p className="status">Cancelled on the reader. Nothing was charged.</p> : null}
        <div className="inline">
          {readers.length > 1 ? (
            <label className="field">
              Reader
              <select name="reader_id" value={readerId} onChange={(e) => setReaderId(e.target.value)}>
                {readers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <input type="hidden" name="reader_id" value={readerId} />
          )}
          <label className="field">
            Amount
            <input name="amount" type="number" inputMode="decimal" step="0.01" min="0.50" max={owed.toFixed(2)} defaultValue={owed.toFixed(2)} required />
          </label>
          <button className="btn" type="submit" disabled={pending} aria-busy={pending}>
            {pending ? "Sending…" : readers.length > 1 ? "Send to the reader" : `Send to ${reader?.label ?? "the reader"}`}
          </button>
        </div>
        {error ? (
          <p className="status error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    );
  }

  const act = (fn: (c: string) => Promise<ReaderNow>) =>
    startTransition(async () => {
      const n = await fn(charge);
      if (n.error) setError(n.error);
      setNow(n);
    });

  return (
    <div className={`reader-live ${now.state}`} role="status" aria-live="polite">
      {now.state === "waiting" ? (
        <>
          <p className="reader-say">
            <span className="reader-dot" aria-hidden="true" />
            Waiting for the card on {reader?.label ?? "the reader"}
          </p>
          <p className="small quiet">They can tap, insert or swipe. It&apos;s safe to wait here.</p>
          <div className="actions">
            {reader?.simulated && testMode ? (
              <button type="button" className="btn small" onClick={() => act(testCard)} disabled={pending}>
                Tap a test card
              </button>
            ) : null}
            <button type="button" className="btn ghost small" onClick={() => act(cancel)} disabled={pending}>
              Cancel on the reader
            </button>
          </div>
        </>
      ) : now.state === "approved" ? (
        <p className="reader-say">Approved. Posting it to the bill…</p>
      ) : now.state === "paid" ? (
        <p className="reader-say ok">Paid. It&apos;s on the bill.</p>
      ) : (
        <>
          <p className="reader-say bad">Declined: {now.message}</p>
          <div className="actions">
            <button type="button" className="btn small" onClick={() => act(retry)} disabled={pending}>
              Try another card
            </button>
            <button type="button" className="btn ghost small" onClick={() => act(cancel)} disabled={pending}>
              Stop
            </button>
          </div>
        </>
      )}
      {error && now.state !== "paid" ? <p className="small quiet">{error}</p> : null}
    </div>
  );
}
