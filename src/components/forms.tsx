"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import type { Result } from "@/lib/actions";

type Action = (fd: FormData) => Promise<Result>;

const Pending = createContext(false);

/**
 * A form that posts to a server action and shows its answer underneath.
 * It keeps what was typed when the answer is an error, and clears itself
 * when the answer is a success (unless told not to).
 */
export function ActionForm({
  action,
  children,
  className = "form",
  reset = true,
  confirm,
}: {
  action: Action;
  children: React.ReactNode;
  className?: string;
  reset?: boolean;
  confirm?: string;
}) {
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        if (confirm && !window.confirm(confirm)) return;
        const form = e.currentTarget;
        const submitter = (e.nativeEvent as SubmitEvent).submitter;
        const fd = new FormData(form, submitter instanceof HTMLButtonElement && submitter.form === form ? submitter : undefined);
        start(async () => {
          const r = await action(fd);
          setResult(r);
          if (r?.ok && reset) form.reset();
          if (r?.go) router.push(r.go);
        });
      }}
    >
      <Pending.Provider value={pending}>{children}</Pending.Provider>
      <Status result={result} />
    </form>
  );
}

export function Submit({
  children,
  className = "btn",
  busy = "Saving…",
  name,
  value,
}: {
  children: React.ReactNode;
  className?: string;
  busy?: string;
  name?: string;
  value?: string;
}) {
  const pending = useContext(Pending);
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending} name={name} value={value}>
      {pending ? busy : children}
    </button>
  );
}

function Status({ result }: { result: Result }) {
  const [shown, setShown] = useState<Result>(result);
  const last = useRef(0);
  useEffect(() => {
    if (!result || result.at === last.current) return;
    last.current = result.at;
    setShown(result);
    if (result.ok && !result.link && !result.links?.length) {
      const t = setTimeout(() => setShown(null), 6000);
      return () => clearTimeout(t);
    }
  }, [result]);
  if (!shown) return <p className="status sr-only" role="status" aria-live="polite" />;
  return (
    <>
      <p className={`status ${shown.error ? "error" : "ok"}`} role={shown.error ? "alert" : "status"} aria-live="polite">
        {shown.error ?? shown.ok}
      </p>
      {shown.link ? <CopyLink url={shown.link} /> : null}
      <Links links={shown.links} />
    </>
  );
}

/** Links an action hands back: one to open now, or one to copy and send. */
function Links({ links }: { links?: { label: string; url: string; open?: boolean }[] }) {
  if (!links?.length) return null;
  return (
    <>
      {links.map((l) =>
        l.open ? (
          <p key={l.url} className="open-link">
            <a className="btn" href={l.url} target="_blank" rel="noopener noreferrer">
              {l.label}
            </a>
          </p>
        ) : (
          <div key={l.url} className="copy-labeled">
            <span className="small quiet">{l.label}</span>
            <CopyLink url={l.url} label={l.label} />
          </div>
        ),
      )}
    </>
  );
}

/** One button, one action: approve, mark ready, check in. */
export function ActionButton({
  action,
  children,
  className = "btn small",
  busy,
  confirm,
}: {
  action: () => Promise<Result>;
  children: React.ReactNode;
  className?: string;
  busy?: string;
  confirm?: string;
}) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<Result>(null);
  const router = useRouter();
  return (
    <span className="action-button">
      <button
        type="button"
        className={className}
        disabled={pending}
        aria-busy={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          start(async () => {
            const r = await action();
            setResult(r);
            // A success says so for a few seconds, then gets out of the way; an error, or a link to use, stays.
            if (r?.ok && !r.links?.length) setTimeout(() => setResult((now) => (now === r ? null : now)), 4000);
            if (r?.go) router.push(r.go);
          });
        }}
      >
        {pending ? (busy ?? children) : children}
      </button>
      <ButtonNote result={result} />
    </span>
  );
}

/** What a one-button action says back, with any link it handed over. */
function ButtonNote({ result }: { result: Result }) {
  if (!result) return null;
  return (
    <>
      <span className={`status ${result.error ? "error" : "ok"}`} role={result.error ? "alert" : "status"}>
        {" "}
        {result.error ?? result.ok}
      </span>
      {result.links?.length ? (
        <span className="button-links">
          <Links links={result.links} />
        </span>
      ) : null}
    </>
  );
}

/** Pages that change while you watch them (the order rail, the door) re-read themselves. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

/** Shown once: a link to copy (invite links aren't stored anywhere readable). */
export function CopyLink({ url, label = "Link" }: { url: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="inline">
      <input className="input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label={label} />
      <button
        type="button"
        className="btn ghost"
        onClick={async () => {
          await navigator.clipboard.writeText(url);
          setCopied(true);
        }}
      >
        {copied ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}
