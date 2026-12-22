"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { ActionButton } from "@/components/forms";
import { importChunk, importFinished, undoImport, type ChunkResult } from "@/lib/act/import";
import { readSheet, sheetFrom, toCsv, type Sheet } from "@/lib/import/csv";
import { ENTITY, type Entity } from "@/lib/import/fields";
import { autoMap, detectSource, missing, type Mapping } from "@/lib/import/map";
import { goesIn, prepare } from "@/lib/import/prepare";
import { readXlsx } from "@/lib/import/xlsx";

export type ImportChoice = { entity: Entity; title: string; blurb: string; href: string; noun: string };

type Loaded = { name: string; sheet: Sheet; source: string | null };
type Outcome = { batch?: string; imported: number; skipped: number; errors: NonNullable<ChunkResult["errors"]>; failed?: string };

const CHUNK = 250;
const MAX_ROWS = 50000;

function save(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Text files from older Excel on Windows aren't UTF-8; read them the way Excel wrote them. */
async function textOf(f: File): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  return utf8.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const MONEY_KEYS = new Set(["amount", "price", "cost"]);
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** A prepared value the way the rest of the app shows it. */
function show(key: string, v: string): string {
  if (!v) return "";
  if (key === "phone" && /^\d{10}$/.test(v)) return `(${v.slice(0, 3)}) ${v.slice(3, 6)}-${v.slice(6)}`;
  if (["dob", "date", "issued_on", "due_on"].includes(key)) return new Date(`${v}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  if (key === "time") {
    const [h, m] = v.split(":").map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  }
  if (MONEY_KEYS.has(key)) return usd.format(Number(v));
  if (key === "minutes") return `${v} min`;
  if (key === "tags") return v.split(",").join(", ");
  if (key === "lang") return v === "es" ? "Spanish" : "English";
  return v;
}

export function ImportWizard({ slug, tz, choices, hasTeam }: { slug: string; tz: string; choices: ImportChoice[]; hasTeam: boolean }) {
  const router = useRouter();
  const [entity, setEntity] = useState<Entity>(choices[0].entity);
  const [file, setFile] = useState<Loaded | null>(null);
  const [map, setMap] = useState<Mapping>([]);
  const [readError, setReadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const choice = choices.find((c) => c.entity === entity) ?? choices[0];
  const info = ENTITY[entity];
  const prepared = useMemo(() => (file ? prepare(entity, file.sheet.headers, file.sheet.rows, map, tz) : []), [entity, file, map, tz]);
  const ready = prepared.filter(goesIn);
  const warned = ready.filter((p) => p.problems.length);
  const errored = prepared.filter((p) => p.problems.some((x) => x.level === "error"));
  const skipped = prepared.filter((p) => !p.problems.some((x) => x.level === "error") && p.problems.some((x) => x.level === "skip"));
  const needs = file ? missing(entity, map) : [];
  const running = progress != null && outcome == null;

  function pick(e: Entity) {
    setEntity(e);
    setOutcome(null);
    setProgress(null);
    if (file) setMap(autoMap(e, file.sheet.headers, file.sheet.rows));
  }

  async function load(f: File | undefined) {
    if (!f) return;
    setReadError(null);
    setOutcome(null);
    setProgress(null);
    try {
      if (f.size > 25 * 1024 * 1024) throw new Error("That file is over 25 MB. Split it into smaller files and bring them in one at a time.");
      let sheet: Sheet;
      if (/\.xlsx$/i.test(f.name)) sheet = sheetFrom(readXlsx(new Uint8Array(await f.arrayBuffer())));
      else if (/\.xls$/i.test(f.name)) throw new Error("That's an older Excel file (.xls). Open it in Excel and save it as .xlsx or CSV, then bring that in.");
      else if (/\.(numbers|pdf|docx?|pages|zip)$/i.test(f.name)) throw new Error("Save it as a CSV or Excel file first, then bring that in.");
      else sheet = readSheet(await textOf(f));
      if (!sheet.headers.length || !sheet.rows.length) throw new Error("No rows were found under the column names. Check it's the right file.");
      if (sheet.rows.length > MAX_ROWS) throw new Error(`That's ${sheet.rows.length.toLocaleString()} rows. Split it into files of ${MAX_ROWS.toLocaleString()} or fewer.`);
      setFile({ name: f.name, sheet, source: detectSource(sheet.headers) });
      setMap(autoMap(entity, sheet.headers, sheet.rows));
    } catch (e) {
      setFile(null);
      setReadError(e instanceof Error ? e.message : "That file couldn't be read.");
    }
  }

  async function bringIn() {
    if (!file || !ready.length) return;
    setOutcome(null);
    const done: Outcome = { imported: 0, skipped: 0, errors: [] };
    setProgress({ sent: 0, total: ready.length });
    for (let i = 0; i < ready.length; i += CHUNK) {
      const rows = ready.slice(i, i + CHUNK).map((p) => ({ ...p.values, _row: String(p.row) }));
      const r = await importChunk(slug, { entity, rows, batch: done.batch, file: file.name, source: file.source ?? "", offset: i });
      if (!r.ok) {
        done.failed = r.error ?? "The import stopped.";
        break;
      }
      done.batch = r.batch;
      done.imported += r.imported ?? 0;
      done.skipped += r.skipped ?? 0;
      done.errors.push(...(r.errors ?? []));
      setProgress({ sent: Math.min(i + CHUNK, ready.length), total: ready.length });
    }
    await importFinished(slug);
    setOutcome(done);
    router.refresh();
  }

  function leftOut() {
    if (!file) return;
    const out = [[...file.sheet.headers, "Row", "Why it was left out"]];
    for (const p of prepared)
      if (!goesIn(p))
        out.push([
          ...file.sheet.rows[p.row - 1],
          String(p.row),
          p.problems
            .filter((x) => x.level !== "warn")
            .map((x) => x.message)
            .join("; "),
        ]);
    save(`${file.name.replace(/\.[^.]+$/, "")} - left out.csv`, toCsv(out));
  }

  const personish = entity === "people" || entity === "balances" || entity === "appointments";
  const hide = new Set(["first_name", "last_name", "city", "state", "zip", ...(entity === "items" ? [] : ["name"])]);
  const previewCols = [
    ...(personish ? [{ key: "who", label: "Name" }] : entity === "staff" ? [{ key: "name", label: "Name" }] : []),
    ...info.fields
      .filter((f) => (map.includes(f.key) || (f.key === "time" && map.includes("date"))) && !hide.has(f.key))
      .map((f) => ({ key: f.key, label: f.label })),
  ];
  const cell = (values: Record<string, string>, key: string) => {
    if (key === "who") return [values.first_name, values.last_name].filter(Boolean).join(" ") || show("phone", values.phone ?? "") || values.email || "";
    return show(key, values[key] ?? "");
  };
  const cols = previewCols.filter((c) => ready.slice(0, 6).some((p) => cell(p.values, c.key)));

  return (
    <div className="front-flow import">
      <fieldset className="step" disabled={running}>
        <legend>
          <span className="n">1</span> What are you bringing in?
        </legend>
        <div className="choices" role="radiogroup" aria-label="What you're bringing in">
          {choices.map((c) => (
            <button key={c.entity} type="button" role="radio" aria-checked={c.entity === entity} className={`choice${c.entity === entity ? " on" : ""}`} onClick={() => pick(c.entity)}>
              {c.title}
              <span>{c.blurb}</span>
            </button>
          ))}
        </div>
        {entity === "appointments" && !hasTeam ? (
          <p className="notice">
            <strong>Add your team first.</strong> Every booking goes to someone, so bring your team in (or add them on the Team page) before bookings.
          </p>
        ) : null}
        <p className="small quiet" style={{ margin: 0 }}>
          Needs: {info.needs}{" "}
          <button type="button" className="linkish" onClick={() => save(`${choice.noun} template.csv`, toCsv(info.sample))}>
            Download a template
          </button>
        </p>
      </fieldset>

      <fieldset className="step" disabled={running}>
        <legend>
          <span className="n">2</span> Choose the file
        </legend>
        <label
          className={`import-drop${dragging ? " on" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void load(e.dataTransfer.files[0]);
          }}
        >
          <input ref={input} type="file" accept=".csv,.tsv,.txt,.xlsx,text/csv" className="sr-only" onChange={(e) => void load(e.target.files?.[0])} />
          {file ? (
            <>
              <strong>{file.name}</strong>
              <span>
                {plural(file.sheet.rows.length, "row")}, {plural(file.sheet.headers.length, "column")}
                {file.source ? `. Looks like a ${file.source} export.` : "."}
              </span>
              <span className="linkish">Choose a different file</span>
            </>
          ) : (
            <>
              <strong>Drop a CSV or Excel file here</strong>
              <span>or click to choose one. Exports from QuickBooks, Jobber, Tebra, Square, Mindbody and most other systems work as they are.</span>
            </>
          )}
        </label>
        {readError ? <p className="error-text">{readError}</p> : null}
      </fieldset>

      <fieldset className="step" disabled={!file || running}>
        <legend>
          <span className="n">3</span> Match the columns
        </legend>
        {file ? (
          <>
            <p className="small quiet" style={{ margin: 0 }}>
              Columns were matched by their names. Change any that are wrong, and leave out the ones you don&apos;t need.
            </p>
            <div className="table-wrap">
              <table className="ledger middle import-map">
                <thead>
                  <tr>
                    <th>In your file</th>
                    <th>For example</th>
                    <th>Goes into</th>
                  </tr>
                </thead>
                <tbody>
                  {file.sheet.headers.map((h, i) => {
                    const samples = file.sheet.rows
                      .map((r) => r[i])
                      .filter(Boolean)
                      .slice(0, 3);
                    return (
                      <tr key={i} className={map[i] ? "" : "off"}>
                        <td>{h}</td>
                        <td className="import-sample">{samples.length ? samples.join(", ") : <span className="quiet">Empty</span>}</td>
                        <td>
                          <select
                            aria-label={`Where ${h} goes`}
                            value={map[i] ?? ""}
                            onChange={(e) => setMap((m) => m.map((k, j) => (j === i ? e.target.value || null : k)))}
                          >
                            <option value="">Leave out</option>
                            {info.fields.map((f) => (
                              <option key={f.key} value={f.key}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {needs.length ? (
              <p className="notice">
                <strong>Still needed:</strong> a column for {needs.join(", and one for ")}.
              </p>
            ) : null}
          </>
        ) : (
          <p className="small quiet" style={{ margin: 0 }}>
            Once a file is chosen, its columns show here.
          </p>
        )}
      </fieldset>

      <fieldset className="step" disabled={!file || !!needs.length || running}>
        <legend>
          <span className="n">4</span> Check and bring it in
        </legend>
        {file && !needs.length ? (
          <>
            <dl className="figures import-counts">
              <div>
                <dt>Ready</dt>
                <dd>{ready.length.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Coming in with a value left off</dt>
                <dd>{warned.length.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Need fixing first</dt>
                <dd className={errored.length ? "bad" : ""}>{errored.length.toLocaleString()}</dd>
              </div>
              {skipped.length ? (
                <div>
                  <dt>Skipped</dt>
                  <dd>{skipped.length.toLocaleString()}</dd>
                </div>
              ) : null}
            </dl>

            {ready.length ? (
              <div className="table-wrap">
                <table className="ledger import-preview">
                  <caption className="small quiet">The first rows, as they&apos;ll come in</caption>
                  <thead>
                    <tr>
                      <th>Row</th>
                      {cols.map((c) => (
                        <th key={c.key} className={MONEY_KEYS.has(c.key) ? "num" : undefined}>
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {ready.slice(0, 6).map((p) => (
                      <tr key={p.row}>
                        <td className="quiet">{p.row}</td>
                        {cols.map((c) => (
                          <td key={c.key} className={MONEY_KEYS.has(c.key) ? "num" : undefined}>
                            {cell(p.values, c.key)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {errored.length || warned.length || skipped.length ? (
              <details className="import-problems" open={errored.length > 0 && errored.length <= 20}>
                <summary>What needs a look</summary>
                <ul className="plain-list small">
                  {[...errored, ...skipped, ...warned].slice(0, 80).map((p) => (
                    <li key={p.row} className={p.problems.some((x) => x.level === "error") ? "bad" : ""}>
                      Row {p.row}: {p.problems.map((x) => x.message).join("; ")}
                    </li>
                  ))}
                </ul>
                {errored.length + skipped.length + warned.length > 80 ? <p className="small quiet">And {plural(errored.length + skipped.length + warned.length - 80, "more row")}.</p> : null}
                {errored.length || skipped.length ? (
                  <button type="button" className="btn ghost small" onClick={leftOut}>
                    Download the rows left out
                  </button>
                ) : null}
              </details>
            ) : null}

            {outcome == null ? (
              <div className="form-foot">
                <button type="button" className="btn" disabled={!ready.length || running} onClick={() => void bringIn()}>
                  {running ? `Bringing in ${progress!.sent.toLocaleString()} of ${progress!.total.toLocaleString()}` : `Bring in ${plural(ready.length, choice.noun.toLowerCase().replace(/s$/, ""), choice.noun.toLowerCase())}`}
                </button>
              </div>
            ) : null}
            {progress ? (
              <div className="meter import-meter" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.sent} aria-label="Import progress">
                <span style={{ width: `${progress.total ? (progress.sent / progress.total) * 100 : 0}%` }} />
              </div>
            ) : null}
          </>
        ) : (
          <p className="small quiet" style={{ margin: 0 }}>
            You&apos;ll see what&apos;s ready, what needs fixing, and the first rows before anything is saved.
          </p>
        )}
      </fieldset>

      {outcome ? (
        <section className="import-done" aria-live="polite">
          <h2>{outcome.failed ? "The import stopped partway" : outcome.imported ? "Brought in" : "Nothing new to bring in"}</h2>
          <p>
            {plural(outcome.imported, choice.noun.toLowerCase().replace(/s$/, ""), choice.noun.toLowerCase())} added
            {outcome.skipped ? `, ${outcome.skipped.toLocaleString()} left as they were (already here or couldn't be saved)` : ""}.
            {outcome.failed ? ` ${outcome.failed}` : ""}
          </p>
          {outcome.errors.filter((e) => !e.warn).length ? (
            <ul className="plain-list small">
              {outcome.errors
                .filter((e) => !e.warn)
                .slice(0, 30)
                .map((e, i) => (
                  <li key={i}>
                    Row {e.row}: {e.message}
                  </li>
                ))}
            </ul>
          ) : null}
          <div className="form-foot">
            <Link className="btn" href={choice.href}>
              See them
            </Link>
            {outcome.batch && outcome.imported ? (
              <ActionButton
                className="btn ghost"
                action={() => undoImport(slug, outcome.batch!)}
                confirm="Undo this import? Everything it brought in is removed, except anything that's been used since."
                busy="Undoing"
              >
                Undo this import
              </ActionButton>
            ) : null}
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setFile(null);
                setOutcome(null);
                setProgress(null);
                if (input.current) input.current.value = "";
              }}
            >
              Bring in another file
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
