"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { reconcileFinish } from "@/lib/act/books";
import type { Result } from "@/lib/actions";

type Line = { id: string; date: string; number: number; memo: string; amount: number; cleared: boolean; from_bank: boolean };

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

/** Tick off what's on the statement until the difference is zero. */
export function ReconcileForm({
  slug,
  accountId,
  date,
  balance,
  start,
  lines,
  card,
}: {
  slug: string;
  accountId: string;
  date: string;
  balance: number;
  start: number;
  lines: Line[];
  card: boolean;
}) {
  const router = useRouter();
  const [ticked, setTicked] = useState(() => new Set(lines.filter((l) => l.cleared || l.from_bank).map((l) => l.id)));
  const [result, setResult] = useState<Result>(null);
  const [pending, go] = useTransition();
  const cleared = useMemo(() => Math.round((start + lines.filter((l) => ticked.has(l.id)).reduce((s, l) => s + l.amount, 0)) * 100) / 100, [start, lines, ticked]);
  const diff = Math.round((balance - cleared) * 100) / 100;
  const toggle = (id: string) =>
    setTicked((t) => {
      const n = new Set(t);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const ins = lines.filter((l) => l.amount > 0);
  const outs = lines.filter((l) => l.amount < 0);

  const list = (title: string, rows: Line[]) =>
    rows.length ? (
      <section className="section">
        <div className="section-head">
          <h2>{title}</h2>
          <button type="button" className="linkish small" onClick={() => setTicked((t) => new Set([...t, ...rows.map((r) => r.id)]))}>
            Tick them all
          </button>
        </div>
        <ul className="reconcile-lines">
          {rows.map((l) => (
            <li key={l.id}>
              <label className="check">
                <input type="checkbox" checked={ticked.has(l.id)} onChange={() => toggle(l.id)} />
                <span className="rec-when">{day(l.date)}</span>
                <span className="rec-what">
                  {l.memo || `Entry ${l.number}`}
                  {l.from_bank ? <span className="sub">From the bank feed</span> : null}
                </span>
                <span className="rec-amt">{usd(Math.abs(l.amount))}</span>
              </label>
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  return (
    <div className="reconcile">
      <dl className="figures reconcile-sum">
        <div>
          <dt>{card ? "Owed on the statement" : "Statement ending balance"}</dt>
          <dd>{usd(balance)}</dd>
        </div>
        <div>
          <dt>What&apos;s ticked</dt>
          <dd>{usd(cleared)}</dd>
        </div>
        <div>
          <dt>Difference</dt>
          <dd className={diff ? "bad" : "good"}>{usd(diff)}</dd>
        </div>
      </dl>
      {list(card ? "Payments and credits" : "Deposits and money in", card ? outs : ins)}
      {list(card ? "Charges" : "Checks, payments and money out", card ? ins : outs)}
      <div className="form-foot reconcile-foot">
        <button
          type="button"
          className="btn"
          disabled={pending || diff !== 0}
          onClick={() =>
            go(async () => {
              const r = await reconcileFinish(slug, accountId, date, balance, [...ticked]);
              setResult(r);
              if (r?.go) router.push(r.go);
            })
          }
        >
          {diff ? `Off by ${usd(Math.abs(diff))}` : "Finish reconciling"}
        </button>
        {result?.error ? <p className="status error">{result.error}</p> : null}
      </div>
    </div>
  );
}
