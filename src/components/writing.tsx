"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { addWord, cleanUp } from "@/lib/act/writing";
import type { Issue } from "@/lib/writing/rules";
import { expand } from "@/lib/writing/rules";
import { readiness } from "@/lib/writing/readiness";

export type WritingSetup = {
  slug: string;
  vocabulary: string[];
  snippets: { trigger: string; title: string; body: string }[];
  clinical: boolean;
  /** AIDE may read what's written here: its key is set, and a signed agreement covers it where patient data is real. */
  ai: boolean;
};

type Field = { name: string; label: string; get: () => string; set: (v: string) => void };

type Shared = {
  setup: WritingSetup;
  register: (f: Field) => () => void;
  report: (name: string, value: string) => void;
  values: Record<string, string>;
  issues: Record<string, Issue[]>;
  suggestions: Record<string, string>;
  recheck: (name: string, value?: string) => void;
  accept: (name: string) => void;
  dismiss: (name: string) => void;
  learn: (word: string) => void;
  ignore: (name: string, i: Issue) => void;
  /** Puts text in the named boxes, as if it had been typed there (the scribe's draft going into the note). */
  fill: (values: Record<string, string>) => void;
};

const Shared = createContext<Shared | null>(null);

/** The writing tools around this component, for a helper inside the form (null outside one). */
export const useWriting = () => useContext(Shared);

const without = <T,>(o: Record<string, T>, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));

/**
 * Writing tools around a form's text boxes: a spelling and grammar check that
 * runs in the browser (nothing typed leaves the page for it), the business's
 * own words, note shortcuts, and AIDE's clean copy where AI is allowed.
 */
export function Writing({
  setup,
  children,
  kind = "note",
  after,
}: {
  setup: WritingSetup;
  children: React.ReactNode;
  kind?: "note" | "message";
  /** Shown under the tools, inside them (a note's sign-off checklist). */
  after?: React.ReactNode;
}) {
  const fields = useRef(new Map<string, Field>());
  const learned = useRef<string[]>([]);
  const ignored = useRef(new Set<string>());
  const [values, setValues] = useState<Record<string, string>>({});
  const [issues, setIssues] = useState<Record<string, Issue[]>>({});
  const [suggestions, setSuggestions] = useState<Record<string, string>>({});
  const [state, setState] = useState<{ busy?: "check" | "ai"; note?: string; error?: string }>({});

  const register = useCallback((f: Field) => {
    fields.current.set(f.name, f);
    return () => void fields.current.delete(f.name);
  }, []);
  const report = useCallback((name: string, value: string) => setValues((v) => (v[name] === value ? v : { ...v, [name]: value })), []);

  const find = useCallback(
    async (name: string, value: string) => {
      const { checkText } = await import("@/lib/writing/speller");
      const found = await checkText(value, { vocabulary: [...setup.vocabulary, ...learned.current], clinical: setup.clinical });
      return found.filter((i) => !ignored.current.has(`${name}:${value.slice(i.start, i.end)}:${i.kind}`));
    },
    [setup.vocabulary, setup.clinical],
  );

  const recheck = useCallback(
    async (name: string, value?: string) => {
      const f = fields.current.get(name);
      if (!f) return;
      const found = await find(name, value ?? f.get());
      setIssues((all) => ({ ...all, [name]: found }));
    },
    [find],
  );

  async function checkAll() {
    setState({ busy: "check" });
    try {
      const next: Record<string, Issue[]> = {};
      let n = 0;
      for (const f of fields.current.values()) {
        next[f.name] = await find(f.name, f.get());
        n += next[f.name].length;
      }
      setIssues(next);
      setState({ note: n ? `${n} thing${n === 1 ? "" : "s"} to look at.` : "No spelling or grammar problems found." });
    } catch {
      setState({ error: "The check didn't load. Try again." });
    }
  }

  async function clean() {
    const list = [...fields.current.values()].map((f) => ({ name: f.name, label: f.label, text: f.get() })).filter((f) => f.text.trim());
    if (!list.length) {
      setState({ note: "Nothing written yet." });
      return;
    }
    setState({ busy: "ai" });
    const r = await cleanUp(setup.slug, list, setup.clinical ? "clinical" : kind);
    if (r.error) {
      setState({ error: r.error });
      return;
    }
    const changed = Object.fromEntries(Object.entries(r.fixed ?? {}).filter(([k, v]) => v.trim() !== (fields.current.get(k)?.get() ?? "").trim()));
    setSuggestions(changed);
    setState({ note: Object.keys(changed).length ? "AIDE's clean copy is under each box it changed. Read it before you use it." : "AIDE found nothing to change." });
  }

  const shared = useMemo<Shared>(
    () => ({
      setup,
      register,
      report,
      values,
      issues,
      suggestions,
      recheck,
      accept: (name) => {
        const f = fields.current.get(name);
        if (f && suggestions[name] != null) f.set(suggestions[name]);
        setSuggestions((s) => without(s, name));
        setIssues((all) => ({ ...all, [name]: [] }));
      },
      dismiss: (name) => setSuggestions((s) => without(s, name)),
      learn: (word) => {
        learned.current.push(word);
        void addWord(setup.slug, word);
        for (const f of fields.current.values()) void recheck(f.name);
      },
      ignore: (name, i) => {
        const f = fields.current.get(name);
        if (f) ignored.current.add(`${name}:${f.get().slice(i.start, i.end)}:${i.kind}`);
        setIssues((all) => ({ ...all, [name]: (all[name] ?? []).filter((x) => x !== i) }));
      },
      fill: (values) => {
        for (const [name, v] of Object.entries(values)) {
          const f = fields.current.get(name);
          if (!f) continue;
          f.set(v);
          setSuggestions((s) => without(s, name));
          void recheck(name, v);
        }
      },
    }),
    [setup, register, report, values, issues, suggestions, recheck],
  );

  return (
    <Shared.Provider value={shared}>
      {children}
      <div className="writing-bar">
        <button type="button" className="btn ghost small" onClick={checkAll} disabled={!!state.busy}>
          {state.busy === "check" ? "Checking…" : "Check spelling and grammar"}
        </button>
        {setup.ai ? (
          <button type="button" className="btn ghost small" onClick={clean} disabled={!!state.busy}>
            {state.busy === "ai" ? "Cleaning up…" : "Clean up with AIDE"}
          </button>
        ) : null}
        {setup.snippets.length ? (
          <details className="shortcuts">
            <summary className="small">Shortcuts</summary>
            <ul>
              {setup.snippets.map((s) => (
                <li key={s.trigger}>
                  <code>.{s.trigger}</code> {s.title || s.body.slice(0, 40)}
                </li>
              ))}
            </ul>
            <p className="small quiet">Type the shortcut and a space.</p>
          </details>
        ) : null}
        {state.note ? (
          <span className="small" role="status">
            {state.note}
          </span>
        ) : null}
        {state.error ? (
          <span className="small error-text" role="alert">
            {state.error}
          </span>
        ) : null}
      </div>
      {after}
    </Shared.Provider>
  );
}

const KIND: Record<Issue["kind"], string> = { safety: "Safety", spelling: "Spelling", grammar: "Grammar", style: "Spacing" };

/** A text box that joins the writing tools around it (and is a plain text box outside them). */
export function WritingArea({
  name,
  label,
  rows = 3,
  single = false,
  defaultValue = "",
  value: controlled,
  onChange,
  placeholder,
  required,
  maxLength,
  hint,
  hideLabel,
}: {
  name: string;
  label: string;
  rows?: number;
  /** One line (an input) instead of a box. */
  single?: boolean;
  defaultValue?: string;
  value?: string;
  onChange?: (v: string) => void;
  placeholder?: string;
  required?: boolean;
  maxLength?: number;
  hint?: string;
  hideLabel?: boolean;
}) {
  const ctx = useContext(Shared);
  const register = ctx?.register;
  const report = ctx?.report;
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;
  const box = useRef<HTMLTextAreaElement & HTMLInputElement>(null);

  const set = useCallback(
    (v: string) => {
      if (onChange) onChange(v);
      else setOwn(v);
      report?.(name, v);
    },
    [onChange, report, name],
  );
  const setLatest = useRef(set);
  useEffect(() => {
    setLatest.current = set;
  }, [set]);

  useEffect(() => {
    if (!register) return;
    report?.(name, box.current?.value ?? "");
    return register({ name, label, get: () => box.current?.value ?? "", set: (v) => setLatest.current(v) });
  }, [register, report, name, label]);

  // A form that clears itself after saving clears this box too.
  useEffect(() => {
    const form = box.current?.form;
    if (!form) return;
    const reset = () => setLatest.current(defaultValue);
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, [defaultValue]);

  const issues = ctx?.issues[name] ?? [];
  const suggestion = ctx?.suggestions[name];

  function fix(i: Issue, replacement: string) {
    const next = value.slice(0, i.start) + replacement + value.slice(i.end);
    set(next);
    void ctx?.recheck(name, next);
  }

  const common = {
    ref: box,
    name,
    value,
    placeholder,
    required,
    maxLength,
    spellCheck: true,
    // Tab jumps to the next blank (___) a shortcut left, and leaves the box when there are none.
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (e.key !== "Tab" || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
      const el = e.currentTarget;
      const next = el.value.indexOf("___", el.selectionEnd ?? 0);
      if (next < 0) return;
      e.preventDefault();
      el.setSelectionRange(next, next + 3);
    },
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      const el = e.currentTarget;
      const x = ctx ? expand(el.value, el.selectionStart ?? el.value.length, ctx.setup.snippets) : null;
      if (x) {
        set(x.value);
        requestAnimationFrame(() => el.setSelectionRange(x.cursor, x.selectEnd ?? x.cursor));
      } else set(el.value);
    },
  };

  return (
    <div className="writing-field">
      <label className="field">
        <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
        {single ? <input type="text" {...common} /> : <textarea rows={rows} {...common} />}
        {hint ? <span className="hint">{hint}</span> : null}
      </label>
      {issues.length ? (
        <ul className="writing-issues">
          {issues.map((i, k) => (
            <li key={`${i.start}-${i.kind}-${k}`} className={i.kind}>
              <span className="writing-where">
                <span className="small quiet">{KIND[i.kind]}: </span>
                {i.start > 24 ? "…" : ""}
                {value.slice(Math.max(0, i.start - 24), i.start)}
                <mark>{value.slice(i.start, i.end).trim() ? value.slice(i.start, i.end) : "\u00a0\u00a0"}</mark>
                {value.slice(i.end, i.end + 24)}
                {i.end + 24 < value.length ? "…" : ""}
              </span>
              <span className="small">{i.message}</span>
              <span className="writing-fixes">
                {i.fixes.slice(0, 4).map((f) => (
                  <button key={f || "remove"} type="button" className="chip" onClick={() => fix(i, f)}>
                    {f === "" ? "Remove it" : f === " " ? "One space" : f}
                  </button>
                ))}
                {i.kind === "spelling" ? (
                  <button type="button" className="linkish small" onClick={() => ctx?.learn(value.slice(i.start, i.end))}>
                    Add to dictionary
                  </button>
                ) : null}
                <button type="button" className="linkish small" onClick={() => ctx?.ignore(name, i)}>
                  Ignore
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {suggestion != null ? (
        <div className="writing-suggestion">
          <span className="small quiet">AIDE&rsquo;s clean copy</span>
          <p>{suggestion}</p>
          <span className="writing-fixes">
            <button type="button" className="btn small" onClick={() => ctx?.accept(name)}>
              Use this
            </button>
            <button type="button" className="btn ghost small" onClick={() => ctx?.dismiss(name)}>
              Keep mine
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** A plain field the sign-off checklist reads (a diagnosis code), without spelling checks. */
export function TrackedInput({ name, defaultValue = "", ...rest }: { name: string; defaultValue?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "name" | "defaultValue" | "onChange">) {
  const report = useContext(Shared)?.report;
  useEffect(() => {
    report?.(name, defaultValue);
  }, [report, name, defaultValue]);
  return <input name={name} defaultValue={defaultValue} onChange={(e) => report?.(name, e.currentTarget.value)} {...rest} />;
}

/** Before a visit note is signed: what a reviewer or a payer looks for, checked as it's written. */
export function NoteReadiness({ codeField }: { codeField?: string }) {
  const ctx = useContext(Shared);
  if (!ctx) return null;
  const todo = readiness(ctx.values, codeField);
  return (
    <div className={`readiness${todo.length ? "" : " ready"}`} aria-live="polite">
      {todo.length ? (
        <>
          <span className="small">Before you sign</span>
          <ul>
            {todo.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </>
      ) : (
        <span className="small">Ready to sign: the history, exam, assessment, plan{codeField ? ", follow-up and code are" : " and follow-up are"} all there.</span>
      )}
    </div>
  );
}
