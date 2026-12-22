"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveJournal } from "@/lib/act/books";
import type { Result } from "@/lib/actions";
import type { Account } from "@/lib/books";

type Line = { account: string; debit: string; credit: string; memo: string };

const blank = (): Line => ({ account: "", debit: "", credit: "", memo: "" });
const n = (s: string) => Math.round((Number(s.replace(/[$,]/g, "")) || 0) * 100) / 100;
const usd = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** A journal entry by hand: lines of debits and credits that have to come out even. */
export function JournalForm({
  slug,
  today,
  accounts,
  entry,
}: {
  slug: string;
  today: string;
  accounts: Pick<Account, "id" | "code" | "name">[];
  entry?: { id: string; date: string; memo: string; lines: { account: string; debit: number; credit: number; memo: string }[] };
}) {
  const router = useRouter();
  const [date, setDate] = useState(entry?.date ?? today);
  const [memo, setMemo] = useState(entry?.memo ?? "");
  const [lines, setLines] = useState<Line[]>(
    entry?.lines.map((l) => ({ account: l.account, debit: Number(l.debit) ? String(l.debit) : "", credit: Number(l.credit) ? String(l.credit) : "", memo: l.memo })) ?? [blank(), blank()],
  );
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const debits = lines.reduce((s, l) => s + n(l.debit), 0);
  const credits = lines.reduce((s, l) => s + n(l.credit), 0);
  const off = Math.round((debits - credits) * 100) / 100;
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <form
      className="form journal-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveJournal(slug, { date, memo, lines: lines.map((l) => ({ account: l.account, debit: n(l.debit), credit: n(l.credit), memo: l.memo })) }, entry?.id);
          setResult(r);
          if (r?.go) router.push(r.go);
        });
      }}
    >
      <div className="grid-2">
        <label className="field">
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label className="field">
          What it&apos;s for
          <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={300} placeholder="Truck depreciation, December" />
        </label>
      </div>
      <table className="ledger journal-lines">
        <thead>
          <tr>
            <th>Account</th>
            <th className="num">Debit</th>
            <th className="num">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>
                <select aria-label={`Line ${i + 1} account`} value={l.account} onChange={(e) => set(i, { account: e.target.value })}>
                  <option value="">Pick an account</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} {a.name}
                    </option>
                  ))}
                </select>
              </td>
              <td className="num">
                <input aria-label={`Line ${i + 1} debit`} inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} />
              </td>
              <td className="num">
                <input aria-label={`Line ${i + 1} credit`} inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>
              <button type="button" className="linkish" onClick={() => setLines((ls) => [...ls, blank()])}>
                Add a line
              </button>
            </td>
            <td className="num">{usd(debits)}</td>
            <td className="num">{usd(credits)}</td>
          </tr>
        </tfoot>
      </table>
      <p className={`small ${off ? "error-text" : "quiet"}`} aria-live="polite">
        {off ? `Off by ${usd(Math.abs(off))}: debits and credits have to be equal.` : debits ? "Debits and credits are equal." : "Debits on one side, credits on the other."}
      </p>
      <div className="form-foot">
        <button className="btn" disabled={pending || !!off || !debits}>
          {pending ? "Saving" : entry ? "Save the entry" : "Post the entry"}
        </button>
      </div>
      {result?.error ? <p className="error-text small">{result.error}</p> : null}
    </form>
  );
}
