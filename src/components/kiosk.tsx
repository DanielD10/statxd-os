"use client";

import { useEffect, useRef, useState } from "react";
import { kioskCheckIn, type KioskAnswer } from "@/lib/act/desk";

type Detector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> };

const shown = (d: string) => (d.length <= 3 ? d : d.length <= 6 ? `(${d.slice(0, 3)}) ${d.slice(3)}` : `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`);

/** Check in by phone number, or by holding up the code on your own page. */
export function Kiosk({ k, business, sample }: { k: string; business: string; sample: string | null }) {
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<KioskAnswer | null>(null);
  const [scanning, setScanning] = useState(false);
  const [canScan, setCanScan] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);

  useEffect(() => {
    queueMicrotask(() => setCanScan("BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia));
  }, []);

  // The answer stays a few seconds, then the screen is ready for the next person.
  useEffect(() => {
    if (!answer || answer.pick) return;
    const t = setTimeout(() => {
      setAnswer(null);
      setDigits("");
    }, answer.ok ? 5000 : 8000);
    return () => clearTimeout(t);
  }, [answer]);

  async function go(code = "", pick: string | null = null) {
    if (busy) return;
    if (!code && digits.length !== 10 && !pick) return;
    setBusy(true);
    try {
      setAnswer(await kioskCheckIn(k, digits, code, pick));
    } catch {
      setAnswer({ ok: false, reason: "No connection. The front desk can check you in." });
    } finally {
      setBusy(false);
    }
  }

  function stopScan() {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setScanning(false);
  }

  async function scan() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
      stream.current = s;
      setScanning(true);
      await new Promise((r) => setTimeout(r, 50));
      if (!video.current) return;
      video.current.srcObject = s;
      await video.current.play();
      const D = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
      const det = new D({ formats: ["qr_code"] });
      const started = Date.now();
      while (stream.current && Date.now() - started < 30_000) {
        const found = await det.detect(video.current).catch(() => []);
        const raw = found[0]?.rawValue ?? "";
        const m = raw.match(/^SXDCI:([A-Z2-9]{10})$/);
        if (m) {
          stopScan();
          await go(m[1]);
          return;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      stopScan();
    } catch {
      stopScan();
      setAnswer({ ok: false, reason: "The camera didn't open. Type your phone number instead." });
    }
  }

  const press = (d: string) => setDigits((x) => (x.length < 10 ? x + d : x));

  return (
    <main className="kiosk">
      <header>
        <p className="kiosk-biz">{business}</p>
        {sample ? <p className="kiosk-demo">The demo: try {shown(sample)}, a member&rsquo;s number.</p> : null}
      </header>
      {answer ? (
        <section className={`kiosk-answer ${answer.ok ? "ok" : answer.pick ? "pick" : "no"}`} role="status" aria-live="polite">
          {answer.pick ? (
            <>
              <h1>Who&rsquo;s checking in?</h1>
              <div className="kiosk-picks">
                {answer.pick.map((p) => (
                  <button key={p.id} type="button" className="kiosk-pick" onClick={() => void go("", p.id)} disabled={busy}>
                    {p.name}
                  </button>
                ))}
              </div>
              <button type="button" className="kiosk-back" onClick={() => setAnswer(null)}>
                Back
              </button>
            </>
          ) : answer.ok ? (
            <>
              <h1>You&rsquo;re in{answer.first_name ? `, ${answer.first_name}` : ""}.</h1>
              <p>
                {answer.plan}
                {answer.visits_left != null ? `: ${answer.visits_left} ${answer.visits_left === 1 ? "visit" : "visits"} left` : ""}. Have a good one.
              </p>
            </>
          ) : (
            <>
              <h1>{answer.first_name ? `Hi ${answer.first_name}.` : "Not quite."}</h1>
              <p>{answer.reason}</p>
            </>
          )}
        </section>
      ) : scanning ? (
        <section className="kiosk-scan">
          <h1>Hold up your code</h1>
          <video ref={video} playsInline muted className="kiosk-video" />
          <button type="button" className="kiosk-back" onClick={stopScan}>
            Type my number instead
          </button>
        </section>
      ) : (
        <section className="kiosk-pad">
          <h1>Check in</h1>
          <p className="kiosk-number" aria-live="polite">
            {digits ? shown(digits) : "Your phone number"}
          </p>
          <div className="kiosk-keys">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <button key={d} type="button" onClick={() => press(d)}>
                {d}
              </button>
            ))}
            <button type="button" onClick={() => setDigits((x) => x.slice(0, -1))} aria-label="Delete">
              ⌫
            </button>
            <button type="button" onClick={() => press("0")}>
              0
            </button>
            <button type="button" className="go" onClick={() => void go()} disabled={digits.length !== 10 || busy}>
              {busy ? "…" : "Go"}
            </button>
          </div>
          {canScan ? (
            <button type="button" className="kiosk-scan-btn" onClick={() => void scan()}>
              Or scan the code on your page
            </button>
          ) : null}
        </section>
      )}
    </main>
  );
}
