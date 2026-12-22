"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/forms";
import type { Result } from "@/lib/actions";

type Part = { title: string; due: string; percent: string };

const PRESETS: { label: string; parts: Part[] }[] = [
  {
    label: "Half now, half at the end",
    parts: [
      { title: "Deposit", due: "signing", percent: "50" },
      { title: "Final walk-through", due: "completion", percent: "50" },
    ],
  },
  {
    label: "30, 40, 30",
    parts: [
      { title: "Deposit, to order materials", due: "signing", percent: "30" },
      { title: "Rough work done", due: "milestone", percent: "40" },
      { title: "Final walk-through", due: "completion", percent: "30" },
    ],
  },
  {
    label: "Deposit and draws",
    parts: [
      { title: "Deposit", due: "signing", percent: "10" },
      { title: "Work starts", due: "start", percent: "30" },
      { title: "Inspection passed", due: "milestone", percent: "30" },
      { title: "Final walk-through", due: "completion", percent: "30" },
    ],
  },
];

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The payment schedule on an estimate, edited while it's open: what's due when, as shares of the total. */
export function ScheduleEditor({ save, total, initial, retainage }: { save: (fd: FormData) => Promise<Result>; total: number; initial: Part[]; retainage: number }) {
  const [parts, setParts] = useState<Part[]>(initial);
  const pct = parts.map((p) => Number(p.percent) || 0);
  const sum = Math.round(pct.reduce((s, n) => s + n, 0) * 100) / 100;
  const shares = pct.map((n) => Math.round(total * n) / 100);
  const amounts = shares.map((a, i) => (i === shares.length - 1 && sum === 100 ? Math.round((total - shares.slice(0, -1).reduce((s, n) => s + n, 0)) * 100) / 100 : a));
  const set = (i: number, k: keyof Part, v: string) => setParts((ps) => ps.map((p, j) => (j === i ? { ...p, [k]: v } : p)));

  return (
    <ActionForm action={save} reset={false} className="form tight schedule-editor">
      <div className="preset-row">
        <span className="small quiet">Start from</span>
        {PRESETS.map((p) => (
          <button key={p.label} type="button" className="linkish small" onClick={() => setParts(p.parts)}>
            {p.label}
          </button>
        ))}
        {parts.length ? (
          <button type="button" className="linkish small" onClick={() => setParts([])}>
            All at once
          </button>
        ) : null}
      </div>
      {parts.length ? (
        <div className="schedule-rows">
          <span className="small quiet">Part</span>
          <span className="small quiet">When</span>
          <span className="small quiet">Share</span>
          <span className="small quiet num">Amount</span>
          <span />
          {parts.map((p, i) => (
            <div className="schedule-row" key={i}>
              <input name="title" value={p.title} onChange={(e) => set(i, "title", e.target.value)} maxLength={120} aria-label={`Part ${i + 1}`} required />
              <select name="due" value={p.due} onChange={(e) => set(i, "due", e.target.value)} aria-label={`When part ${i + 1} is due`}>
                <option value="signing">At signing</option>
                <option value="start">When work starts</option>
                <option value="milestone">At a milestone</option>
                <option value="completion">At completion</option>
              </select>
              <span className="pct">
                <input name="percent" value={p.percent} onChange={(e) => set(i, "percent", e.target.value)} inputMode="decimal" aria-label={`Part ${i + 1} percent`} required />%
              </span>
              <span className="num small">{money(amounts[i] ?? 0)}</span>
              <button type="button" className="linkish small" onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))} aria-label={`Remove part ${i + 1}`}>
                Remove
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="small" style={{ margin: 0 }}>
          Billed all at once: accepting it makes one invoice for the whole {money(total)}.
        </p>
      )}
      <div className="schedule-foot">
        {parts.length < 8 ? (
          <button type="button" className="linkish small" onClick={() => setParts((ps) => [...ps, { title: "", due: "milestone", percent: "" }])}>
            Add a part
          </button>
        ) : null}
        {parts.length ? <span className={`small ${sum === 100 ? "quiet" : "status error"}`}>{sum === 100 ? "Adds up to 100%." : `Adds up to ${sum}%; it needs to be 100%.`}</span> : null}
      </div>
      {parts.length ? (
        <label className="field">
          Retainage held back from each part until the end, %
          <input name="retainage" inputMode="decimal" defaultValue={retainage ? String(retainage) : ""} placeholder="0" style={{ maxWidth: 120 }} />
          <span className="hint">Common on commercial work, often 5 or 10. Leave it blank for none.</span>
        </label>
      ) : null}
      <div className="form-foot">
        <Submit>Save the schedule</Submit>
      </div>
    </ActionForm>
  );
}
