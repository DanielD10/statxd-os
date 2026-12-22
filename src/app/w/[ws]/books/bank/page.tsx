import type { Metadata } from "next";
import Link from "next/link";
import { BankReview, BankUpload } from "@/components/bank-feed";
import { BooksNav } from "@/components/books-nav";
import type { BankLine } from "@/lib/books";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Bank feed" };

const GROUP: Record<string, string> = {
  expense: "Costs",
  cogs: "Costs",
  other_expense: "Costs",
  income: "Income",
  other_income: "Income",
  clearing: "Money on its way",
  cash: "Money on its way",
  bank: "Other accounts",
  credit_card: "Other accounts",
  loan: "Paying down what's owed",
  sales_tax: "Paying down what's owed",
  payroll: "Paying down what's owed",
  payable: "Paying down what's owed",
  other_liability: "Paying down what's owed",
  equity: "The owner",
  draws: "The owner",
  fixed_asset: "Equipment",
  other_asset: "Equipment",
};

export default async function BankFeed({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ account?: string; show?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base } = ctx;
  const { data: accounts, error } = await supabase.from("ledger_accounts").select("id, code, name, type, detail, system_key, last4, active").eq("workspace_id", ws.id).order("code");
  if (error) throw new Error(error.message);
  const banks = (accounts ?? []).filter((a) => (a.detail === "bank" || a.detail === "credit_card") && a.active);
  const current = banks.find((a) => a.id === sp.account) ?? banks[0];
  if (!current) return <p className="empty">Add a bank account in the chart of accounts first.</p>;
  const show = sp.show === "done" ? "done" : "new";
  const { data, error: e2 } = await supabase.rpc("bank_review", { p_ws: ws.id, p_account: current.id, p_status: show });
  if (e2) throw new Error(e2.message);
  const review = data as unknown as { counts: Record<string, number> | null; lines: BankLine[] };
  const counts = review.counts ?? {};
  const options = (accounts ?? [])
    .filter((a) => a.active && a.id !== current.id && GROUP[a.detail] && a.system_key !== "ar" && a.system_key !== "opening" && a.system_key !== "inventory")
    .map((a) => ({ id: a.id, name: a.name, group: GROUP[a.detail] }));

  return (
    <>
      <div className="head">
        <div>
          <h1>Bank feed</h1>
          <p className="lede">
            Statement lines, each matched to what&apos;s already in the books or filed as something new. What you file once is remembered for next time.
          </p>
        </div>
        <div className="actions">
          <Link className="btn ghost small" href={`${base}/books/reconcile?account=${current.id}`}>
            Reconcile {current.name}
          </Link>
        </div>
      </div>
      <BooksNav base={base} here="/bank" />
      <nav className="actions" aria-label="Account" style={{ marginBottom: 16 }}>
        {banks.map((a) => (
          <Link key={a.id} href={`${base}/books/bank?account=${a.id}`} className={`btn small ${a.id === current.id ? "" : "ghost"}`} aria-current={a.id === current.id ? "page" : undefined}>
            {a.name}
            {a.last4 ? `, ending ${a.last4}` : ""}
          </Link>
        ))}
      </nav>
      <div className="cols">
        <div>
          <nav className="tabs" aria-label="Lines">
            <Link href={`${base}/books/bank?account=${current.id}`} aria-current={show === "new" ? "page" : undefined}>
              To look at <span className="quiet">{counts.new ?? 0}</span>
            </Link>
            <Link href={`${base}/books/bank?account=${current.id}&show=done`} aria-current={show === "done" ? "page" : undefined}>
              Done <span className="quiet">{(counts.matched ?? 0) + (counts.added ?? 0) + (counts.excluded ?? 0)}</span>
            </Link>
          </nav>
          {review.lines.length ? (
            <BankReview slug={ws.slug} accountId={current.id} lines={review.lines} accounts={options} />
          ) : (
            <p className="empty">{show === "new" ? "Nothing to look at. Every line is in the books." : "Nothing done yet."}</p>
          )}
        </div>
        <section className="section">
          <div className="section-head">
            <h2>Bring in a statement</h2>
          </div>
          <BankUpload slug={ws.slug} accountId={current.id} card={current.detail === "credit_card"} />
          <p className="small quiet">
            On your bank&apos;s website, look for Download or Export on the account&apos;s activity page and pick CSV, Quicken (QFX) or QuickBooks (QBO). Live bank connections
            aren&apos;t switched on yet.
          </p>
        </section>
      </div>
    </>
  );
}
