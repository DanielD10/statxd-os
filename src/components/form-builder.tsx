"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/forms";
import type { Result } from "@/lib/actions";
import { FIELD_TYPES, FORM_KINDS, type FieldType, type FormField } from "@/lib/forms";

type Draft = FormField & { id: number; optionsText: string };

let next = 1;
const draft = (f: FormField): Draft => ({ ...f, id: next++, optionsText: (f.options ?? []).join("\n") });

/**
 * Builds a form: its name, the questions it asks, and the terms people sign.
 * Questions keep their keys when reworded, so answers already given still
 * line up with their questions.
 */
export function FormBuilder({
  action,
  start,
  canAutoSend,
}: {
  action: (fd: FormData) => Promise<Result>;
  start: { name: string; kind: string; intro: string; body: string; fields: FormField[]; needs_signature: boolean; auto_send: boolean; active: boolean } | null;
  canAutoSend: boolean;
}) {
  const [fields, setFields] = useState<Draft[]>(() => (start?.fields ?? []).map(draft));
  const [sign, setSign] = useState(start?.needs_signature ?? true);

  const change = (id: number, patch: Partial<Draft>) => setFields((fs) => fs.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) =>
    setFields((fs) => {
      const j = i + by;
      if (j < 0 || j >= fs.length) return fs;
      const copy = fs.slice();
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });

  const out = fields.map(({ key, label, type, required, help, optionsText }) => ({
    key,
    label,
    type,
    required: !!required,
    help: help ?? "",
    options: type === "choice" ? optionsText.split("\n") : undefined,
  }));

  return (
    <ActionForm action={action} reset={false} className="form builder">
      <input type="hidden" name="fields" value={JSON.stringify(out)} />
      <div className="grid-2">
        <label className="field">
          Name
          <input name="name" defaultValue={start?.name} required maxLength={80} placeholder="New client intake" />
        </label>
        <label className="field">
          Kind
          <select name="kind" defaultValue={start?.kind ?? "intake"}>
            {Object.entries(FORM_KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        What it says at the top
        <textarea name="intro" defaultValue={start?.intro} maxLength={2000} rows={2} placeholder="Fill this out before your first visit so we have what we need." />
      </label>

      <fieldset className="builder-questions">
        <legend>Questions</legend>
        {fields.length ? null : <p className="small quiet">No questions yet. A form can also be just terms to read and sign.</p>}
        <ol>
          {fields.map((f, i) => (
            <li key={f.id} className="builder-q">
              <div className="builder-q-main">
                <label className="field">
                  Question
                  <input value={f.label} onChange={(e) => change(f.id, { label: e.target.value })} maxLength={200} required />
                </label>
                <label className="field">
                  Answer
                  <select value={f.type} onChange={(e) => change(f.id, { type: e.target.value as FieldType })}>
                    {Object.entries(FIELD_TYPES).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {f.type === "choice" ? (
                <label className="field">
                  Choices, one per line
                  <textarea value={f.optionsText} onChange={(e) => change(f.id, { optionsText: e.target.value })} rows={3} />
                </label>
              ) : null}
              <label className="field">
                <span>
                  Help under the question <span className="optional">(optional)</span>
                </span>
                <input value={f.help ?? ""} onChange={(e) => change(f.id, { help: e.target.value })} maxLength={300} />
              </label>
              <div className="builder-q-foot">
                <label className="check">
                  <input type="checkbox" checked={!!f.required} onChange={(e) => change(f.id, { required: e.target.checked })} />
                  <span>{f.type === "check" ? "Must be checked" : "Required"}</span>
                </label>
                <span className="actions">
                  <button type="button" className="btn ghost small" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move "${f.label || "question"}" up`}>
                    Up
                  </button>
                  <button type="button" className="btn ghost small" onClick={() => move(i, 1)} disabled={i === fields.length - 1} aria-label={`Move "${f.label || "question"}" down`}>
                    Down
                  </button>
                  <button type="button" className="btn danger small" onClick={() => setFields((fs) => fs.filter((x) => x.id !== f.id))} aria-label={`Remove "${f.label || "question"}"`}>
                    Remove
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ol>
        <button type="button" className="btn ghost" onClick={() => setFields((fs) => [...fs, draft({ key: "", label: "", type: "text" })])}>
          Add a question
        </button>
      </fieldset>

      <label className="field">
        Terms they agree to
        <textarea name="body" defaultValue={start?.body} maxLength={20000} rows={6} placeholder="What signing this means. Leave it empty for a form with questions only." />
        <span className="hint">Blank lines start new paragraphs.</span>
      </label>

      <div className="builder-switches">
        <label className="check">
          <input type="checkbox" name="needs_signature" value="yes" checked={sign} onChange={(e) => setSign(e.target.checked)} />
          <span>They sign it, drawn or typed, with consent to sign electronically</span>
        </label>
        {canAutoSend ? (
          <label className="check">
            <input type="checkbox" name="auto_send" value="yes" defaultChecked={start?.auto_send} />
            <span>Text it on its own a few minutes after someone books for the first time</span>
          </label>
        ) : null}
        {start ? (
          <label className="check">
            <input type="checkbox" name="active" value="no" defaultChecked={!start.active} />
            <span>Put it away: it can&apos;t be sent, but signed copies stay</span>
          </label>
        ) : null}
      </div>

      <div className="form-foot">
        <Submit>{start ? "Save the form" : "Make the form"}</Submit>
      </div>
    </ActionForm>
  );
}
