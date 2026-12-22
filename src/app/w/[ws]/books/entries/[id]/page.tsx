import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { JournalForm } from "@/components/journal-form";
import { deleteJournal } from "@/lib/act/books";
import { SOURCE_LABEL, sourceHref, type Account } from "@/lib/books";
import { longDate, money } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Journal entry" };

type Entry = {
  id: string;
  number: number;
  entry_date: string;
  memo: string;
  source: string;
  source_id: string | null;
  adjusts: boolean;
  created_at: string;
  lines: { id: string; account: string; code: string; name: string; debit: number; credit: number; memo: string; contact: string | null; cleared_on: string | null; reconciled: boolean }[];
};

export default async function EntryPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today } = ctx;
  const [{ data, error }, { data: settings }, { data: accounts }] = await Promise.all([
    supabase.rpc("books_entry", { p_entry: id }),
    supabase.from("books_settings").select("closed_through").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("ledger_accounts").select("id, code, name").eq("workspace_id", ws.id).eq("active", true).order("code"),
  ]);
  if (error) throw new Error(error.message);
  const e = data as unknown as Entry;
  const closed = !!settings?.closed_through && e.entry_date <= settings.closed_through;
  const cleared = e.lines.some((l) => l.cleared_on);
  const editable = e.source === "manual" && !closed && !cleared;
  const from = sourceHref(base, e.source, e.source_id);
  const total = e.lines.reduce((s, l) => s + Number(l.debit), 0);

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/books/journal`}>
            Journal
          </Link>
          <h1>
            Entry {e.number}
            {e.adjusts ? <span className="tag wait">A later change</span> : null}
          </h1>
          <p className="lede">
            {e.memo || SOURCE_LABEL[e.source]}. {longDate(e.entry_date)}, {money(total)}.{" "}
            {e.source === "manual" ? "Made by hand." : `Posted by itself from ${(SOURCE_LABEL[e.source] ?? e.source).toLowerCase()}.`}
            {from ? (
              <>
                {" "}
                <Link href={from}>Open it</Link>
              </>
            ) : null}
          </p>
        </div>
      </div>
      <BooksNav base={base} here="/journal" />
      <div className="table-wrap">
        <table className="ledger">
          <thead>
            <tr>
              <th>Account</th>
              <th>Note</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
            </tr>
          </thead>
          <tbody>
            {e.lines.map((l) => (
              <tr key={l.id}>
                <td>
                  <Link href={`${base}/books/accounts/${l.account}`}>
                    {l.code} {l.name}
                  </Link>
                </td>
                <td className="quiet">
                  {[l.memo, l.contact, l.reconciled ? "reconciled" : l.cleared_on ? "cleared the bank" : ""].filter(Boolean).join(", ")}
                </td>
                <td className="num">{Number(l.debit) ? money(l.debit) : ""}</td>
                <td className="num">{Number(l.credit) ? money(l.credit) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {e.source !== "manual" ? (
        <p className="small quiet">
          This entry follows what it came from. Change the {(SOURCE_LABEL[e.source] ?? "original").toLowerCase()} and the books change with it
          {closed ? "; it's in a closed month, so a change posts as a new entry on the first open day" : ""}.
        </p>
      ) : editable ? (
        <section className="section" style={{ maxWidth: 720 }}>
          <div className="section-head">
            <h2>Change it</h2>
            <ActionButton className="btn danger small" action={deleteJournal.bind(null, ws.slug, e.id)} confirm="Delete this entry? It comes out of the books entirely." busy="Deleting">
              Delete the entry
            </ActionButton>
          </div>
          <JournalForm
            slug={ws.slug}
            today={today}
            accounts={(accounts ?? []) as unknown as Account[]}
            entry={{ id: e.id, date: e.entry_date, memo: e.memo, lines: e.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit, memo: l.memo })) }}
          />
        </section>
      ) : (
        <p className="small quiet">{closed ? "It's in a closed month, so it can't change." : "It's been matched to the bank, so it can't change until the match is undone."}</p>
      )}
    </>
  );
}
