import type { Metadata } from "next";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { BooksNav } from "@/components/books-nav";
import { QboSync } from "@/components/qbo-sync";
import { disconnectQbo, setQboFrom } from "@/lib/act/qbo";
import { longDate, when } from "@/lib/format";
import { qboEnv } from "@/lib/qbo";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "QuickBooks" };

const SAID: Record<string, [boolean, string]> = {
  connected: [true, "QuickBooks is connected. Send the books whenever you're ready."],
  declined: [false, "QuickBooks wasn't connected: the approval was cancelled."],
  state: [false, "That sign-in didn't come back to this browser. Start again from here."],
  error: [false, "QuickBooks didn't finish connecting. Try again in a minute."],
  role: [false, "Only an owner or manager can connect QuickBooks."],
  demo: [false, "The demo doesn't connect to a real QuickBooks company."],
  off: [false, "QuickBooks isn't switched on for StatXD yet."],
};

export default async function QuickBooks({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ qbo?: string }> }) {
  const { ws: slug } = await params;
  const { qbo } = await searchParams;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, ["owner", "manager"]);
  const { supabase, ws, base } = ctx;
  const env = qboEnv();
  const [{ data: conn }, { count: sentDays }, { data: mapped }] = await Promise.all([
    supabase.from("qbo_connections").select("realm_id, company_name, sandbox, sync_from, connected_at, last_sync_at, last_error").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("qbo_days").select("day", { count: "exact", head: true }).eq("workspace_id", ws.id),
    supabase.from("qbo_accounts").select("qbo_name, account:ledger_accounts(code, name)").eq("workspace_id", ws.id),
  ]);
  const said = qbo ? SAID[qbo] : null;
  const pairs = ((mapped ?? []) as unknown as { qbo_name: string; account: { code: string; name: string } }[]).sort((a, b) => a.account.code.localeCompare(b.account.code));

  return (
    <>
      <div className="head">
        <div>
          <h1>QuickBooks</h1>
          <p className="lede">
            For an accountant who works in QuickBooks Online: each day of these books goes over as one journal entry of totals by account. Customers&apos; and patients&apos; names never
            leave StatXD; QuickBooks gets the totals, to the cent.
          </p>
        </div>
      </div>
      <BooksNav base={base} here="" />
      {said ? <p className={`notice${said[0] ? "" : " bad"}`}>{said[1]}</p> : null}

      {!conn ? (
        <section className="section" style={{ maxWidth: 640 }}>
          <div className="section-head">
            <h2>Connect a QuickBooks company</h2>
          </div>
          {ws.is_demo ? (
            <p className="empty">The demo doesn&apos;t connect to a real QuickBooks company.</p>
          ) : env ? (
            <>
              <p className="small quiet" style={{ marginTop: 0 }}>
                You&apos;ll sign in to Intuit and pick the company. StatXD matches its accounts to yours by name and adds any that are missing, then sends each day.
              </p>
              <a className="btn" href={`${base}/books/quickbooks/connect`}>
                Connect QuickBooks
              </a>
            </>
          ) : (
            <p className="empty">QuickBooks isn&apos;t switched on for StatXD yet. Ask StatXD support to turn it on, and in the meantime download the general ledger from the journal.</p>
          )}
        </section>
      ) : (
        <div className="cols">
          <div>
            <section className="section">
              <div className="section-head">
                <h2>{conn.company_name || "Your QuickBooks company"}</h2>
                <span className="aside">{conn.sandbox ? "Sandbox company" : `Company ${conn.realm_id}`}</span>
              </div>
              <p>
                Connected {when(conn.connected_at, ws.timezone)}. {conn.last_sync_at ? `Last sent ${when(conn.last_sync_at, ws.timezone)}, ${sentDays ?? 0} days in QuickBooks.` : "Nothing sent yet."}
              </p>
              {conn.last_error ? <p className="notice bad">{conn.last_error}</p> : null}
              <QboSync slug={ws.slug} />
              <p className="small quiet">
                Each day becomes one entry numbered SXD and the date. Change something in StatXD and the next send updates that day&apos;s entry; don&apos;t edit those entries in
                QuickBooks, or the next send can&apos;t update them.
              </p>
            </section>
            {pairs.length ? (
              <section className="section">
                <div className="section-head">
                  <h2>Accounts matched</h2>
                </div>
                <div className="table-wrap">
                  <table className="ledger">
                    <thead>
                      <tr>
                        <th>In StatXD</th>
                        <th>In QuickBooks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pairs.map((p) => (
                        <tr key={p.account.code}>
                          <td>
                            {p.account.code} {p.account.name}
                          </td>
                          <td>{p.qbo_name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </div>
          <div>
            <section className="section">
              <div className="section-head">
                <h2>Send from</h2>
              </div>
              <p className="small quiet" style={{ marginTop: 0 }}>
                If QuickBooks already has your books up to a date, start the day after so nothing is counted twice.
              </p>
              <ActionForm action={setQboFrom.bind(null, ws.slug)} reset={false}>
                <label className="field">
                  First day to send
                  <input type="date" name="from" defaultValue={conn.sync_from ?? ""} />
                </label>
                <div className="form-foot">
                  <Submit className="btn ghost">Save</Submit>
                </div>
              </ActionForm>
              {conn.sync_from ? <p className="small quiet">Sending from {longDate(conn.sync_from)}.</p> : null}
            </section>
            <section className="section">
              <div className="section-head">
                <h2>Disconnect</h2>
              </div>
              <ActionButton className="btn danger small" action={disconnectQbo.bind(null, ws.slug)} confirm="Disconnect QuickBooks? Entries already sent stay there." busy="Disconnecting">
                Disconnect QuickBooks
              </ActionButton>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
