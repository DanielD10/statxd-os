import type { Metadata } from "next";
import Link from "next/link";
import { BooksNav } from "@/components/books-nav";
import { JournalForm } from "@/components/journal-form";
import { SOURCE_LABEL, type Account } from "@/lib/books";
import { money, shortDate } from "@/lib/format";
import { period } from "@/lib/period";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Journal" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function Journal({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ from?: string; to?: string; source?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const def = period("month", today);
  const from = sp.from && ISO.test(sp.from) ? sp.from : def.from;
  const to = sp.to && ISO.test(sp.to) ? sp.to : today;
  const source = sp.source && SOURCE_LABEL[sp.source] ? sp.source : "";
  let q = supabase
    .from("journal_entries")
    .select("id, number, entry_date, memo, source, adjusts, lines:journal_lines(debit)")
    .eq("workspace_id", ws.id)
    .gte("entry_date", from)
    .lte("entry_date", to)
    .order("entry_date", { ascending: false })
    .order("number", { ascending: false })
    .limit(500);
  if (source) q = q.eq("source", source);
  const [{ data: entries, error }, { data: accounts }] = await Promise.all([
    q,
    supabase.from("ledger_accounts").select("id, code, name, type, detail, active").eq("workspace_id", ws.id).eq("active", true).order("code"),
  ]);
  if (error) throw new Error(error.message);
  const list = (entries ?? []) as unknown as { id: string; number: number; entry_date: string; memo: string; source: string; adjusts: boolean; lines: { debit: number }[] }[];

  return (
    <>
      <div className="head">
        <div>
          <h1>Journal</h1>
          <p className="lede">Every entry in the books, newest first. Most post themselves; add an entry by hand for anything they don&apos;t cover, like depreciation or a loan payment&apos;s interest.</p>
        </div>
        <div className="actions">
          <a className="btn ghost small" href={`${base}/books/csv/journal?from=${from}&to=${to}`}>
            Download the general ledger
          </a>
        </div>
      </div>
      <BooksNav base={base} here="/journal" />
      <form className="inline" action={`${base}/books/journal`} style={{ marginBottom: 18 }}>
        <label className="small quiet" htmlFor="j-from">
          From
        </label>
        <input id="j-from" type="date" name="from" defaultValue={from} />
        <label className="small quiet" htmlFor="j-to">
          to
        </label>
        <input id="j-to" type="date" name="to" defaultValue={to} />
        <label className="sr-only" htmlFor="j-source">
          Kind
        </label>
        <select id="j-source" name="source" defaultValue={source}>
          <option value="">Everything</option>
          {Object.entries(SOURCE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="btn small ghost">Show</button>
      </form>
      <div className="cols">
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Date</th>
                <th>No.</th>
                <th>Entry</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{shortDate(e.entry_date)}</td>
                  <td className="quiet">{e.number}</td>
                  <td>
                    <Link href={`${base}/books/entries/${e.id}`}>{e.memo || SOURCE_LABEL[e.source]}</Link>
                    <span className="small quiet" style={{ display: "block" }}>
                      {SOURCE_LABEL[e.source] ?? e.source}
                      {e.adjusts ? ", a change to a closed or reconciled entry" : ""}
                    </span>
                  </td>
                  <td className="num">{money(e.lines.reduce((s, l) => s + Number(l.debit), 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.length ? <p className="empty">No entries in these dates.</p> : null}
          {list.length >= 500 ? <p className="small quiet">Showing the latest 500. Narrow the dates to see the rest.</p> : null}
        </div>
        <section className="section panel">
          <div className="section-head">
            <h2>Entry by hand</h2>
          </div>
          <JournalForm slug={ws.slug} today={today} accounts={(accounts ?? []) as unknown as Account[]} />
        </section>
      </div>
    </>
  );
}
