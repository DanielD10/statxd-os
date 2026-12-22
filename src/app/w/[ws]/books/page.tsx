import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, Submit } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { closeBooks, setupBooks } from "@/lib/act/books";
import { SOURCE_LABEL } from "@/lib/books";
import { longDate, money, shortDate } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Books" };

type Home =
  | { set_up: false }
  | {
      set_up: true;
      today: string;
      start_date: string;
      closed_through: string | null;
      money: { id: string; name: string; detail: string; last4: string | null; balance: number; new_lines: number; reconciled: string | null }[];
      month: { from: string; income: number; costs: number; last_income: number; last_costs: number };
      owed: { ar: number; ap: number; sales_tax: number; payroll: number };
      todo: { bank_new: number; unbilled: number; bills_due: { count: number; total: number }; never_reconciled: number };
      recent: { id: string; number: number; date: string; memo: string; source: string; adjusts: boolean; amount: number }[];
    };

const firstOfLastMonth = (today: string) => {
  const [y, m] = today.split("-").map(Number);
  return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
};
const lastMonthEnd = (today: string) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);

export default async function Books({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager", "billing"]);
  const { supabase, ws, base, today, role } = ctx;
  const { data, error } = await supabase.rpc("books_home", { p_ws: ws.id });
  if (error || !data) throw new Error(error?.message ?? "The books didn't load.");
  const h = data as unknown as Home;
  const lead = role === "owner" || role === "manager";

  if (!h.set_up) {
    return (
      <>
        <div className="head">
          <div>
            <h1>Books</h1>
            <p className="lede">
              Double-entry books that keep themselves: every bill, payment, payroll and stock count posts as it happens. Add expenses and your bank feed, and the profit and loss and balance
              sheet are ready whenever you or your accountant need them.
            </p>
          </div>
        </div>
        {lead ? (
          <section className="section books-setup">
            <div className="section-head">
              <h2>Set up the books</h2>
            </div>
            <p className="small quiet" style={{ marginTop: 0 }}>
              Pick the day the books start (the first of a month or a year is easiest) and what the business had that day. What customers owed and your stock are worked out from StatXD; the
              rest comes from your statements. Leave anything you don&apos;t have at zero and add it later with a journal entry.
            </p>
            <ActionForm action={setupBooks.bind(null, ws.slug)} reset={false}>
              <label className="field">
                The books start on
                <input type="date" name="start" required defaultValue={firstOfLastMonth(today)} max={today} />
              </label>
              <div className="grid-2">
                <label className="field">
                  In the bank that morning
                  <input name="checking" inputMode="decimal" placeholder="0.00" />
                </label>
                <label className="field">
                  In the cash drawer
                  <input name="cash" inputMode="decimal" placeholder="0.00" />
                </label>
                <label className="field">
                  Owed on the business credit card
                  <input name="credit_card" inputMode="decimal" placeholder="0.00" />
                </label>
                <label className="field">
                  Owed on loans
                  <input name="loans" inputMode="decimal" placeholder="0.00" />
                </label>
                <label className="field">
                  Sales tax collected, not yet paid
                  <input name="sales_tax" inputMode="decimal" placeholder="0.00" />
                </label>
              </div>
              <div className="form-foot">
                <Submit>Set up the books</Submit>
              </div>
            </ActionForm>
          </section>
        ) : (
          <p className="empty">An owner or manager sets up the books.</p>
        )}
      </>
    );
  }

  const net = h.month.income - h.month.costs;
  const lastNet = h.month.last_income - h.month.last_costs;
  const todos = [
    h.todo.bank_new > 0 && { href: `${base}/books/bank`, text: `${h.todo.bank_new} bank line${h.todo.bank_new === 1 ? "" : "s"} to look at` },
    h.todo.bills_due.count > 0 && { href: `${base}/books/bills`, text: `${h.todo.bills_due.count} bill${h.todo.bills_due.count === 1 ? "" : "s"} due this week, ${money(h.todo.bills_due.total)}` },
    h.todo.unbilled > 0.005 && { href: `${base}/books/bills`, text: `${money(h.todo.unbilled)} of stock came in without a bill entered` },
    h.todo.never_reconciled > 0 && { href: `${base}/books/reconcile`, text: `${h.todo.never_reconciled} account${h.todo.never_reconciled === 1 ? " hasn't" : "s haven't"} been reconciled yet` },
  ].filter(Boolean) as { href: string; text: string }[];

  return (
    <>
      <div className="head">
        <div>
          <h1>Books</h1>
          <p className="lede">
            Since {longDate(h.start_date)}.{" "}
            {h.closed_through ? `Closed through ${longDate(h.closed_through)}.` : "No month is closed yet."} Everything StatXD does posts here as it happens.
          </p>
        </div>
      </div>
      <BooksNav base={base} here="" />

      <dl className="figures">
        <div>
          <dt>Income this month</dt>
          <dd>{money(h.month.income)}</dd>
        </div>
        <div>
          <dt>Costs this month</dt>
          <dd>{money(h.month.costs)}</dd>
        </div>
        <div>
          <dt>{net >= 0 ? "Profit this month" : "Loss this month"}</dt>
          <dd className={net < 0 ? "bad" : ""}>{money(Math.abs(net))}</dd>
        </div>
        <div>
          <dt>{lastNet >= 0 ? "Profit last month" : "Loss last month"}</dt>
          <dd className={lastNet < 0 ? "bad" : ""}>{money(Math.abs(lastNet))}</dd>
        </div>
      </dl>

      <div className="cols">
        <div>
          <section className="section">
            <div className="section-head">
              <h2>Where the money is</h2>
              <Link className="aside" href={`${base}/books/balance`}>
                Balance sheet
              </Link>
            </div>
            <ul className="lines">
              {h.money.map((a) => (
                <li key={a.id}>
                  <span>
                    <Link href={`${base}/books/accounts/${a.id}`}>
                      {a.name}
                      {a.last4 ? `, ending ${a.last4}` : ""}
                    </Link>
                    <span className="sub">
                      {a.detail === "bank" || a.detail === "credit_card" ? (
                        <>
                          {a.new_lines ? (
                            <Link href={`${base}/books/bank?account=${a.id}`}>
                              {a.new_lines} to look at in the feed
                            </Link>
                          ) : (
                            <Link href={`${base}/books/bank?account=${a.id}`}>Bank feed</Link>
                          )}
                          {", "}
                          {a.reconciled ? `reconciled through ${shortDate(a.reconciled)}` : "never reconciled"}.{" "}
                          <Link href={`${base}/books/reconcile?account=${a.id}`}>Reconcile</Link>
                        </>
                      ) : a.detail === "clearing" ? (
                        "On its way to the bank"
                      ) : (
                        "In the drawer"
                      )}
                    </span>
                  </span>
                  <span className={`end${a.balance < 0 ? " error-text" : ""}`}>{money(a.balance)}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Latest entries</h2>
              <Link className="aside" href={`${base}/books/journal`}>
                The whole journal
              </Link>
            </div>
            <ul className="lines">
              {h.recent.map((e) => (
                <li key={e.id}>
                  <span>
                    <Link href={`${base}/books/entries/${e.id}`}>{e.memo || SOURCE_LABEL[e.source]}</Link>
                    <span className="sub">
                      {SOURCE_LABEL[e.source] ?? e.source}
                      {e.adjusts ? ", a change after closing" : ""}, {shortDate(e.date)}
                    </span>
                  </span>
                  <span className="end">{money(e.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div>
          <section className="section">
            <div className="section-head">
              <h2>To do</h2>
            </div>
            {todos.length ? (
              <ul className="plain-list">
                {todos.map((t) => (
                  <li key={t.text}>
                    <Link href={t.href}>{t.text}</Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Nothing waiting. The books are up to date.</p>
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Owed</h2>
            </div>
            <ul className="lines">
              <li>
                <span>
                  To you
                  <span className="sub">
                    <Link href={`${base}/collections`}>Collections</Link>
                  </span>
                </span>
                <span className="end">{money(h.owed.ar)}</span>
              </li>
              <li>
                <span>
                  To vendors
                  <span className="sub">
                    <Link href={`${base}/books/bills`}>Bills</Link>
                  </span>
                </span>
                <span className="end">{money(h.owed.ap)}</span>
              </li>
              <li>
                <span>Sales tax to the state</span>
                <span className="end">{money(h.owed.sales_tax)}</span>
              </li>
              <li>
                <span>Payroll taxes and deductions</span>
                <span className="end">{money(h.owed.payroll)}</span>
              </li>
            </ul>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Reports</h2>
            </div>
            <ul className="plain-list">
              <li>
                <Link href={`${base}/books/pnl`}>Profit and loss</Link>
              </li>
              <li>
                <Link href={`${base}/books/balance`}>Balance sheet</Link>
              </li>
              <li>
                <Link href={`${base}/books/trial`}>Trial balance</Link>
              </li>
              <li>
                <Link href={`${base}/books/journal`}>Journal and general ledger</Link>
              </li>
              <li>
                <Link href={`${base}/books/quickbooks`}>QuickBooks</Link>
              </li>
            </ul>
          </section>

          {lead ? (
            <section className="section">
              <div className="section-head">
                <h2>Close a month</h2>
              </div>
              <p className="small quiet" style={{ marginTop: 0 }}>
                Once your accountant is done with a month, close it. Nothing on or before that day changes after; a late change posts on the first open day instead.
              </p>
              <ActionForm action={closeBooks.bind(null, ws.slug)} reset={false}>
                <label className="field">
                  Closed through
                  <input type="date" name="through" defaultValue={h.closed_through ?? lastMonthEnd(h.today)} max={h.today} min={h.start_date} />
                </label>
                <div className="form-foot">
                  <Submit className="btn ghost">Close through this day</Submit>
                </div>
              </ActionForm>
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
