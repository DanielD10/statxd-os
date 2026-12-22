"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DOWN } from "@/lib/oil";

export type FieldWell = {
  id: string;
  name: string;
  lease: string;
  kind: string;
  shutIn: boolean;
  last: { day: string; oil: number; gas: number; water: number } | null;
  today: { oil: number; gas: number; water: number; tubing: number | null; casing: number | null; hours: number; reason: string } | null;
};

type Reading = {
  client_id: string;
  slug: string;
  well_id: string;
  day: string;
  oil: string;
  gas: string;
  water: string;
  tubing: string;
  casing: string;
  hours: string;
  reason: string;
  note: string;
  captured_at: string;
};

type SyncResult = { client_id: string; status: "saved" | "duplicate" | "kept_newer" | "error"; message?: string };

/* ─────────── the phone's queue (IndexedDB), the same one the service worker sends from ─────────── */

const DB = "statxd-field";
const openDb = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("queue", { keyPath: "client_id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const queued = async (): Promise<Reading[]> => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db.transaction("queue").objectStore("queue").getAll();
    r.onsuccess = () => resolve(r.result as Reading[]);
    r.onerror = () => reject(r.error);
  });
};
const put = async (row: Reading) => {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("queue", "readwrite");
    tx.objectStore("queue").put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};
const drop = async (ids: string[]) => {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("queue", "readwrite");
    for (const id of ids) tx.objectStore("queue").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
};

const long = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
const short = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** Whether a number is far off from last time: worth a second look, never a stop. */
function offBy(now: string, before: number | undefined) {
  const v = Number(now);
  if (now === "" || !Number.isFinite(v) || !before || before < 1) return false;
  return v > before * 2.5 || v < before / 2.5;
}

export function FieldApp({ slug, business, day, wells, mineOnly, back }: { slug: string; business: string; day: string; wells: FieldWell[]; mineOnly: boolean; back: string }) {
  const [waiting, setWaiting] = useState<Reading[]>([]);
  const [sent, setSent] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [online, setOnline] = useState(true);
  const [sending, setSending] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [install, setInstall] = useState<(Event & { prompt: () => Promise<void> }) | null>(null);
  const flushing = useRef(false);

  const refresh = useCallback(async () => {
    const all = await queued().catch(() => [] as Reading[]);
    setWaiting(all.filter((r) => r.slug === slug));
  }, [slug]);

  const settle = useCallback(
    async (results: SyncResult[], rows: Reading[]) => {
      const byId = new Map(rows.map((r) => [r.client_id, r]));
      const done: Record<string, string> = {};
      const bad: Record<string, string> = {};
      for (const r of results) {
        const row = byId.get(r.client_id);
        if (!row) continue;
        if (r.status === "saved" || r.status === "duplicate") done[row.well_id] = "Sent";
        else if (r.status === "kept_newer") done[row.well_id] = "Someone saved a newer reading for this well; theirs was kept";
        else bad[row.well_id] = r.message ?? "It didn't save.";
      }
      await drop(results.map((r) => r.client_id));
      setSent((s) => ({ ...s, ...done }));
      setProblems((p) => {
        const next = { ...p, ...bad };
        for (const id of Object.keys(done)) delete next[id];
        return next;
      });
      await refresh();
    },
    [refresh],
  );

  const flush = useCallback(async () => {
    if (flushing.current) return;
    const rows = (await queued().catch(() => [] as Reading[])).filter((r) => r.slug === slug);
    if (!rows.length || !navigator.onLine) return;
    flushing.current = true;
    setSending(true);
    try {
      const res = await fetch("/api/field/sync", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, rows }) });
      if (res.status === 401) setSignIn(true);
      else if (res.ok) {
        setSignIn(false);
        const { results } = (await res.json()) as { results: SyncResult[] };
        await settle(results, rows);
      }
    } catch {
      // No signal after all: they wait on the phone.
    } finally {
      flushing.current = false;
      setSending(false);
    }
  }, [slug, settle]);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/field-sw.js", { scope: `/field/${slug}` }).catch(() => {});
      const onMsg = (e: MessageEvent) => {
        if (e.data?.type === "field-synced") void refresh();
      };
      navigator.serviceWorker.addEventListener("message", onMsg);
      return () => navigator.serviceWorker.removeEventListener("message", onMsg);
    }
  }, [slug, refresh]);

  useEffect(() => {
    const up = () => {
      setOnline(true);
      void flush();
    };
    const down = () => setOnline(false);
    const offer = (e: Event) => {
      e.preventDefault();
      setInstall(e as Event & { prompt: () => Promise<void> });
    };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    window.addEventListener("beforeinstallprompt", offer);
    queueMicrotask(() => {
      setOnline(navigator.onLine);
      void refresh().then(flush);
    });
    // Phones that can't send in the background send while the page is open.
    const t = setInterval(() => void flush(), 45_000);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      window.removeEventListener("beforeinstallprompt", offer);
      clearInterval(t);
    };
  }, [flush, refresh]);

  const pendingFor = useMemo(() => new Map(waiting.filter((r) => r.day === day).map((r) => [r.well_id, r])), [waiting, day]);
  const gauged = wells.filter((w) => w.today || sent[w.id] || pendingFor.has(w.id)).length;

  async function save(w: FieldWell, form: HTMLFormElement) {
    const fd = new FormData(form);
    const g = (k: string) => String(fd.get(k) ?? "").replace(/,/g, "").trim();
    for (const k of ["oil", "gas", "water", "tubing", "casing", "hours"]) {
      if (g(k) !== "" && !(Number(g(k)) >= 0)) {
        setProblems((p) => ({ ...p, [w.id]: "Readings are numbers, zero or more." }));
        return;
      }
    }
    if (g("hours") !== "" && Number(g("hours")) > 24) {
      setProblems((p) => ({ ...p, [w.id]: "A day has 24 hours." }));
      return;
    }
    const row: Reading = {
      client_id: crypto.randomUUID(),
      slug,
      well_id: w.id,
      day,
      oil: g("oil"),
      gas: g("gas"),
      water: g("water"),
      tubing: g("tubing"),
      casing: g("casing"),
      hours: g("hours") || "24",
      reason: g("reason"),
      note: g("note"),
      captured_at: new Date().toISOString(),
    };
    // Saving a well again replaces what was still waiting for it.
    const earlier = waiting.filter((r) => r.well_id === w.id && r.day === day).map((r) => r.client_id);
    if (earlier.length) await drop(earlier);
    await put(row);
    setProblems((p) => {
      const next = { ...p };
      delete next[w.id];
      return next;
    });
    setSent((s) => {
      const next = { ...s };
      delete next[w.id];
      return next;
    });
    setOpen(null);
    await refresh();
    try {
      const reg = (await navigator.serviceWorker?.ready) as ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } };
      await reg?.sync?.register("field-readings");
    } catch {
      // Background sync isn't on every phone; the page sends instead.
    }
    void flush();
  }

  const statusLine = signIn
    ? "Sign in again to send what's waiting. It stays on this phone until then."
    : waiting.length
      ? online
        ? sending
          ? `Sending ${waiting.length}…`
          : `${waiting.length} waiting to send`
        : `No signal: ${waiting.length} saved on this phone, sending when there's signal`
      : online
        ? "Everything's sent"
        : "No signal. You can keep gauging; it all waits on this phone.";

  return (
    <main className="field-app">
      <header className="field-head">
        <p className="field-biz">{business}</p>
        <h1>Gauge</h1>
        <p className="field-day">The 24 hours ending this morning, {long(day)}</p>
        <p className={`field-status ${waiting.length || signIn ? "wait" : "ok"}`} role="status">
          {statusLine}
        </p>
        {signIn ? (
          <p>
            <Link className="btn small" href={`/login?next=/field/${slug}`}>
              Sign in
            </Link>
          </p>
        ) : null}
        <p className="field-count">
          {gauged} of {wells.length} wells gauged{mineOnly ? " on your route" : ""}
        </p>
      </header>

      <ul className="field-wells">
        {wells.map((w) => {
          const pend = pendingFor.get(w.id);
          const done = w.today && !pend;
          const state = problems[w.id] ? "problem" : pend ? "waiting" : sent[w.id] || done ? "done" : "todo";
          const shown = pend ?? (w.today ? { oil: String(w.today.oil), gas: String(w.today.gas), water: String(w.today.water), tubing: String(w.today.tubing ?? ""), casing: String(w.today.casing ?? ""), hours: String(w.today.hours), reason: w.today.reason, note: "" } : null);
          return (
            <li key={w.id} className={`field-well ${state}`}>
              <button type="button" className="field-well-head" aria-expanded={open === w.id} onClick={() => setOpen(open === w.id ? null : w.id)}>
                <span>
                  <b>{w.name}</b>
                  <span className="sub">
                    {w.lease}
                    {w.shutIn ? ", shut in" : ""}
                  </span>
                </span>
                <span className="field-tag">{state === "problem" ? "Fix this" : state === "waiting" ? "Waiting to send" : state === "done" ? (sent[w.id] === "Sent" || !sent[w.id] ? "Done" : "Kept theirs") : "To gauge"}</span>
              </button>
              {shown && open !== w.id ? (
                <p className="field-summary small">
                  {fmt(Number(shown.oil || 0))} bbl oil, {fmt(Number(shown.gas || 0))} mcf, {fmt(Number(shown.water || 0))} bbl water
                  {shown.reason ? `, down for ${DOWN[shown.reason]?.toLowerCase() ?? shown.reason}` : ""}
                </p>
              ) : null}
              {sent[w.id] && sent[w.id] !== "Sent" ? <p className="field-note small">{sent[w.id]}</p> : null}
              {problems[w.id] ? (
                <p className="field-note small error" role="alert">
                  {problems[w.id]}
                </p>
              ) : null}
              {open === w.id ? (
                <form
                  className="field-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(w, e.currentTarget);
                  }}
                >
                  <Num name="oil" label="Oil, bbl" last={w.last?.oil} value={shown?.oil} first={w.kind === "oil"} />
                  <Num name="gas" label="Gas, mcf" last={w.last?.gas} value={shown?.gas} first={w.kind === "gas"} />
                  <Num name="water" label="Water, bbl" last={w.last?.water} value={shown?.water} />
                  <div className="field-pair">
                    <Num name="tubing" label="Tubing, psi" value={shown?.tubing} whole />
                    <Num name="casing" label="Casing, psi" value={shown?.casing} whole />
                  </div>
                  <div className="field-pair">
                    <Num name="hours" label="Hours on" value={shown?.hours ?? "24"} />
                    <label className="field-in">
                      <span>Down for</span>
                      <select name="reason" defaultValue={shown?.reason ?? ""}>
                        {Object.entries(DOWN).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="field-in">
                    <span>Note</span>
                    <input name="note" maxLength={300} defaultValue={pend?.note ?? ""} placeholder="Stuffing box leaking" />
                  </label>
                  {w.last ? <p className="small quiet">Last time, {short(w.last.day)}, is under each box.</p> : null}
                  <button type="submit" className="btn big">
                    Save {w.name}
                  </button>
                </form>
              ) : null}
            </li>
          );
        })}
        {!wells.length ? <li className="empty">No producing wells yet. Add them in the office under Wells.</li> : null}
      </ul>

      <footer className="field-foot small">
        {install ? (
          <button type="button" className="btn ghost small" onClick={() => void install.prompt().then(() => setInstall(null))}>
            Put Gauge on the home screen
          </button>
        ) : (
          <span className="quiet">On an iPhone, add it from Share, then Add to Home Screen, to use it without signal.</span>
        )}
        <Link href={back}>Back to the office view</Link>
      </footer>
    </main>
  );
}

function Num({ name, label, last, value, first, whole }: { name: string; label: string; last?: number; value?: string; first?: boolean; whole?: boolean }) {
  const [v, setV] = useState(value && value !== "null" ? value : "");
  return (
    <label className="field-in">
      <span>{label}</span>
      <input name={name} inputMode={whole ? "numeric" : "decimal"} value={v} onChange={(e) => setV(e.target.value)} autoFocus={first} autoComplete="off" enterKeyHint="next" />
      {last !== undefined ? <span className={`field-last ${offBy(v, last) ? "off" : ""}`}>{offBy(v, last) ? `Check this: last was ${fmt(last)}` : `Last ${fmt(last)}`}</span> : null}
    </label>
  );
}
