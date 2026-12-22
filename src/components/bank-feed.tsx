"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { bankAccept, bankAction, bankImport } from "@/lib/act/books";
import type { Result } from "@/lib/actions";
import type { BankLine } from "@/lib/books";
import { parseBankFile, type BankRow } from "@/lib/import/bank";

type Opt = { id: string; name: string; group: string };

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

async function textOf(f: File): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  return utf8.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
}

/** Bring in a bank or card download: read here, checked, then sent. */
export function BankUpload({ slug, accountId, card }: { slug: string; accountId: string; card: boolean }) {
  const router = useRouter();
  const [rows, setRows] = useState<BankRow[] | null>(null);
  const [name, setName] = useState("");
  const [flip, setFlip] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const [dragging, setDragging] = useState(false);
  const shown = rows?.map((r) => ({ ...r, amount: flip ? -r.amount : r.amount })) ?? [];

  async function read(f: File | undefined) {
    setResult(null);
    setNote(null);
    if (!f) return;
    try {
      const parsed = parseBankFile(await textOf(f), f.name);
      if (!parsed.rows.length) throw new Error("No transactions were found in that file.");
      setRows(parsed.rows);
      setName(f.name);
      // Card downloads often show charges as positive; a card's lines are mostly charges, so flip if most are positive.
      setFlip(card && parsed.rows.filter((r) => r.amount > 0).length > parsed.rows.length / 2);
      setNote(parsed.skipped ? `${parsed.skipped} row${parsed.skipped === 1 ? " wasn't a transaction" : "s weren't transactions"} and will be left out.` : null);
    } catch (err) {
      setRows(null);
      setNote(err instanceof Error ? err.message : "That file couldn't be read.");
    }
  }
  const inn = shown.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0);
  const out = shown.filter((r) => r.amount < 0).reduce((s, r) => s - r.amount, 0);

  return (
    <div className="bank-upload">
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
          void read(e.dataTransfer.files[0]);
        }}
      >
        <input type="file" className="sr-only" accept=".csv,.ofx,.qfx,.qbo,.txt" onChange={(e) => void read(e.target.files?.[0])} />
        <strong>{rows ? name : "Drop a CSV, OFX or QFX file here"}</strong>
        <span>{rows ? `${rows.length} lines, ${day(shown.map((r) => r.date).sort()[0])} to ${day(shown.map((r) => r.date).sort().at(-1)!)}` : "Or click to choose one. Lines already brought in are skipped."}</span>
      </label>
      {note ? <p className="small quiet">{note}</p> : null}
      {rows ? (
        <>
          <p className="small">
            {usd(inn)} in, {usd(out)} out.{" "}
            <label className="check" style={{ display: "inline-flex" }}>
              <input type="checkbox" checked={flip} onChange={(e) => setFlip(e.target.checked)} /> Money in and out are backwards
            </label>
          </p>
          <ul className="lines small">
            {shown.slice(0, 4).map((r, i) => (
              <li key={i}>
                <span>
                  {day(r.date)} {r.description}
                </span>
                <span className={`end${r.amount < 0 ? "" : " ok-text"}`}>{usd(r.amount)}</span>
              </li>
            ))}
          </ul>
          <div className="form-foot">
            <button
              type="button"
              className="btn"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await bankImport(slug, accountId, shown);
                  setResult(r);
                  if (r?.ok) {
                    setRows(null);
                    router.refresh();
                  }
                })
              }
            >
              {pending ? "Bringing them in" : `Bring in ${rows.length} lines`}
            </button>
          </div>
        </>
      ) : null}
      {result?.ok ? <p className="status ok">{result.ok}</p> : null}
      {result?.error ? <p className="status error">{result.error}</p> : null}
    </div>
  );
}

function Row({ slug, line, accounts }: { slug: string; line: BankLine; accounts: Opt[] }) {
  const router = useRouter();
  const s = line.suggestion;
  const [account, setAccount] = useState(s && s.kind !== "match" ? s.account : "");
  const [payee, setPayee] = useState(s && s.kind !== "match" ? (s.payee ?? "") : "");
  const [fee, setFee] = useState("");
  const [open, setOpen] = useState(!s);
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const chosen = accounts.find((a) => a.id === account);
  const payout = line.amount > 0 && chosen?.group === "Money on its way";
  const act = (kind: "match" | "add" | "exclude" | "undo", data: Record<string, unknown> = {}) =>
    start(async () => {
      const r = await bankAction(slug, line.id, kind, data);
      setResult(r);
      if (r?.ok) router.refresh();
    });
  const groups = [...new Set(accounts.map((a) => a.group))];

  if (line.status !== "new") {
    return (
      <li className="bank-line done">
        <span className="bank-when">{day(line.posted_on)}</span>
        <span className="bank-what">
          {line.description}
          <span className="sub">
            {line.status === "excluded" ? "Excluded" : line.status === "matched" ? `Matched: ${line.done_as ?? ""}` : `Added: ${line.done_as ?? ""}`}
          </span>
        </span>
        <span className={`bank-amt${line.amount > 0 ? " in" : ""}`}>{usd(line.amount)}</span>
        <span className="bank-do">
          <button type="button" className="btn ghost small" disabled={pending} onClick={() => act("undo")}>
            Undo
          </button>
        </span>
        {result?.error ? <p className="status error">{result.error}</p> : null}
      </li>
    );
  }

  return (
    <li className="bank-line">
      <span className="bank-when">{day(line.posted_on)}</span>
      <span className="bank-what">
        {line.description}
        {s?.kind === "match" ? (
          <span className="sub">
            Already in the books: {s.memo}, {day(s.date)}
          </span>
        ) : s ? (
          <span className="sub">
            {s.why === "rule" ? "Filed like this before" : "Looks like"}: {s.kind === "transfer" ? `money from ${s.name}` : s.name}
          </span>
        ) : (
          <span className="sub">Not in the books yet</span>
        )}
      </span>
      <span className={`bank-amt${line.amount > 0 ? " in" : ""}`}>{usd(line.amount)}</span>
      <span className="bank-do">
        {s?.kind === "match" ? (
          <button type="button" className="btn small" disabled={pending} onClick={() => act("match", { lines: s.lines })}>
            Match
          </button>
        ) : s && !open ? (
          <button type="button" className="btn small" disabled={pending} onClick={() => act("add", { account: s.account, payee: s.payee ?? "" })}>
            {s.kind === "transfer" ? "Transfer" : "Add"}
          </button>
        ) : null}
        <button type="button" className="btn ghost small" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Close" : "Something else"}
        </button>
      </span>
      {open ? (
        <form
          className="bank-file"
          onSubmit={(e) => {
            e.preventDefault();
            act("add", { account, payee, fee: payout ? fee : "" });
          }}
        >
          <label className="field">
            {line.amount < 0 ? "What it was for" : "Where it came from"}
            <select value={account} onChange={(e) => setAccount(e.target.value)} required>
              <option value="">Pick one</option>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {accounts
                    .filter((a) => a.group === g)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="field">
            {line.amount < 0 ? "Paid to" : "From"}
            <input value={payee} onChange={(e) => setPayee(e.target.value)} maxLength={120} placeholder={line.description.slice(0, 40)} />
          </label>
          {payout ? (
            <label className="field">
              Fees the processor kept
              <input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="decimal" placeholder="0.00" />
            </label>
          ) : null}
          <div className="form-foot">
            <button className="btn small" disabled={pending || !account}>
              Add to the books
            </button>
            <button type="button" className="btn ghost small" disabled={pending} onClick={() => act("exclude")}>
              Exclude it
            </button>
          </div>
        </form>
      ) : null}
      {result?.error ? <p className="status error">{result.error}</p> : null}
    </li>
  );
}

export function BankReview({ slug, accountId, lines, accounts }: { slug: string; accountId: string; lines: BankLine[]; accounts: Opt[] }) {
  const router = useRouter();
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const matches = lines.filter((l) => l.status === "new" && l.suggestion?.kind === "match").length;
  const rules = lines.filter((l) => l.status === "new" && l.suggestion && l.suggestion.kind !== "match" && l.suggestion.why === "rule").length;
  return (
    <>
      {matches || rules ? (
        <div className="actions" style={{ marginBottom: 12 }}>
          {matches ? (
            <button
              type="button"
              className="btn small"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await bankAccept(slug, accountId, false);
                  setResult(r);
                  router.refresh();
                })
              }
            >
              Match the {matches} already in the books
            </button>
          ) : null}
          {rules ? (
            <button
              type="button"
              className="btn ghost small"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await bankAccept(slug, accountId, true);
                  setResult(r);
                  router.refresh();
                })
              }
            >
              Also add the {rules} filed like this before
            </button>
          ) : null}
          {result?.ok ? <span className="status ok">{result.ok}</span> : null}
        </div>
      ) : null}
      <ul className="bank-lines">
        {lines.map((l) => (
          <Row key={`${l.id}:${l.status}`} slug={slug} line={l} accounts={accounts} />
        ))}
      </ul>
    </>
  );
}
