"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addBill } from "@/lib/act/books";
import type { Result } from "@/lib/actions";

type Opt = { id: string; name: string; group?: string };
type Line = { account_id: string; description: string; amount: string };

const n = (s: string) => Math.round((Number(s.replace(/[$,]/g, "")) || 0) * 100) / 100;

/** A vendor's bill: who it's from, when it's due, and what it was for, line by line. */
export function BillForm({ slug, today, suppliers, accounts, defaultAccount }: { slug: string; today: string; suppliers: Opt[]; accounts: Opt[]; defaultAccount?: string }) {
  const router = useRouter();
  const [supplier, setSupplier] = useState("");
  const [vendor, setVendor] = useState("");
  const [date, setDate] = useState(today);
  const [due, setDue] = useState("");
  const [ref, setRef] = useState("");
  const [lines, setLines] = useState<Line[]>([{ account_id: defaultAccount ?? "", description: "", amount: "" }]);
  const [result, setResult] = useState<Result>(null);
  const [pending, start] = useTransition();
  const total = lines.reduce((s, l) => s + n(l.amount), 0);
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const groups = [...new Set(accounts.map((a) => a.group ?? ""))];

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await addBill(slug, {
            supplier_id: supplier || null,
            vendor,
            bill_date: date,
            due_on: due || null,
            ref,
            memo: "",
            lines: lines.map((l) => ({ account_id: l.account_id, description: l.description, amount: n(l.amount) })),
          });
          setResult(r);
          if (r?.ok) {
            setVendor("");
            setSupplier("");
            setRef("");
            setDue("");
            setLines([{ account_id: defaultAccount ?? "", description: "", amount: "" }]);
            router.refresh();
          }
        });
      }}
    >
      <label className="field">
        From
        <select value={supplier} onChange={(e) => setSupplier(e.target.value)}>
          <option value="">Someone else (type the name)</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {!supplier ? (
        <label className="field">
          Vendor name
          <input value={vendor} onChange={(e) => setVendor(e.target.value)} maxLength={120} required placeholder="Who sent the bill" />
        </label>
      ) : null}
      <div className="grid-2">
        <label className="field">
          Bill date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label className="field">
          Due
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} min={date} />
        </label>
      </div>
      <label className="field">
        Their invoice number
        <input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={60} placeholder="Optional" />
      </label>
      {lines.map((l, i) => (
        <fieldset key={i} className="bill-line">
          <legend className="sr-only">Line {i + 1}</legend>
          <label className="field">
            For
            <select value={l.account_id} onChange={(e) => set(i, { account_id: e.target.value })} required>
              <option value="">Pick an account</option>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {accounts
                    .filter((a) => (a.group ?? "") === g)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="grid-2">
            <label className="field">
              Description
              <input value={l.description} onChange={(e) => set(i, { description: e.target.value })} maxLength={200} />
            </label>
            <label className="field">
              Amount
              <input value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} inputMode="decimal" required placeholder="0.00" />
            </label>
          </div>
        </fieldset>
      ))}
      <p className="small">
        <button type="button" className="linkish" onClick={() => setLines((ls) => [...ls, { account_id: "", description: "", amount: "" }])}>
          Add a line
        </button>
        <span className="quiet"> Total {total.toLocaleString("en-US", { style: "currency", currency: "USD" })}</span>
      </p>
      <div className="form-foot">
        <button className="btn" disabled={pending || !total}>
          {pending ? "Saving" : "Enter the bill"}
        </button>
      </div>
      {result?.ok ? <p className="status ok">{result.ok}</p> : null}
      {result?.error ? <p className="status error">{result.error}</p> : null}
    </form>
  );
}
