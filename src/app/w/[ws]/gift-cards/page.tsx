import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { findGiftCard, sellGiftCard, voidGiftCard } from "@/lib/act/desk";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { fullName, money, shortDate } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Gift cards" };

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "not paid yet", cls: "tag wait" },
  active: { label: "can be spent", cls: "tag ok" },
  used: { label: "used up", cls: "tag" },
  void: { label: "called off", cls: "tag off" },
};

/** Gift cards sold at the desk or online: what's out there, what's left on each, and one to sell. */
export default async function GiftCards({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ all?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role } = ctx;
  if (!has(ws.industry, "gifts")) redirect(base);
  requireRole(ctx, ["owner", "manager", "front_desk", "billing"]);
  const [{ data: cards }, { data: people }] = await Promise.all([
    supabase
      .from("gift_cards")
      .select("id, code, amount, balance, status, invoice_id, to_name, online, created_at, buyer:contacts(id, first_name, last_name)")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false })
      .limit(sp.all ? 1000 : 60),
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("last_name").limit(2000),
  ]);
  const list = cards ?? [];
  const out = list.filter((c) => c.status === "active").reduce((s, c) => s + Number(c.balance), 0);
  const lead = role === "owner" || role === "manager";

  return (
    <>
      <div className="head">
        <div>
          <h1>Gift cards</h1>
          <p className="lede">
            {money(out)} is still on gift cards people hold. The books keep it as owed until it&rsquo;s spent.{" "}
            {["wellness", "salon", "restaurant"].includes(ws.industry) ? (
              <>
                People can also buy them on <Link href={`/p/${slug}/gift`}>your gift card page</Link>.
              </>
            ) : null}
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <div className="table-wrap">
            <table className="ledger middle">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Bought by</th>
                  <th className="num">Was</th>
                  <th className="num">Left</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <span className="mono-code">{c.code}</span>
                      <span className="sub">
                        {shortDate(c.created_at, ws.timezone)}
                        {c.online ? ", online" : ""}
                        {c.to_name ? `, for ${c.to_name}` : ""}
                      </span>
                    </td>
                    <td>{c.buyer ? <Link href={`${base}/people/${c.buyer.id}`}>{fullName(c.buyer)}</Link> : <span className="quiet">Walk-in</span>}</td>
                    <td className="num">{money(c.amount)}</td>
                    <td className="num">{c.status === "active" || c.status === "used" ? money(c.balance) : "—"}</td>
                    <td>
                      <span className={STATUS[c.status]?.cls ?? "tag"}>{STATUS[c.status]?.label ?? c.status}</span>
                    </td>
                    <td>
                      <div className="row-actions">
                        {c.invoice_id ? (
                          <Link className="btn small ghost" href={`${base}/billing/${c.invoice_id}`}>
                            The sale
                          </Link>
                        ) : null}
                        {lead && c.status === "pending" ? (
                          <ActionButton action={voidGiftCard.bind(null, slug, c.id)} className="btn small ghost" confirm={`Call off gift card ${c.code}? Its sale is voided too.`}>
                            Call off
                          </ActionButton>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
                {!list.length ? (
                  <tr>
                    <td colSpan={6} className="quiet">
                      No gift cards yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {!sp.all && list.length >= 60 ? (
            <p className="small">
              <Link href={`${base}/gift-cards?all=1`}>See every gift card</Link>
            </p>
          ) : null}
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Sell one</h2>
            </div>
            <ActionForm action={sellGiftCard.bind(null, slug)}>
              <label className="field">
                Amount
                <input name="amount" inputMode="decimal" required placeholder="50" />
              </label>
              <label className="field">
                Bought by
                <select name="buyer" defaultValue="">
                  <option value="">Someone walking in</option>
                  {(people ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {fullName(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                For
                <input name="to_name" maxLength={80} placeholder="Who it's a gift for" />
              </label>
              <label className="field">
                Note on the card
                <input name="message" maxLength={300} />
              </label>
              <label className="field">
                Paid
                <select name="paid" defaultValue="card">
                  <option value="card">By card, at the counter</option>
                  <option value="cash">In cash</option>
                  <option value="check">By check</option>
                  <option value="">Not yet: open the sale to take payment</option>
                </select>
              </label>
              <div className="form-foot">
                <Submit busy="Selling…">Sell it</Submit>
              </div>
            </ActionForm>
          </section>
          <section className="section">
            <div className="section-head">
              <h2>What&rsquo;s left on a card</h2>
            </div>
            <ActionForm action={findGiftCard.bind(null, slug)} reset={false} className="form tight">
              <label className="field">
                Code
                <input name="code" autoComplete="off" placeholder="ABCD-EFGH-JKMN" />
              </label>
              <div className="form-foot">
                <Submit className="btn small ghost" busy="Looking…">
                  Look it up
                </Submit>
              </div>
            </ActionForm>
            <p className="small quiet">To spend one, open the bill and use Pay with a gift card.</p>
          </section>
        </aside>
      </div>
    </>
  );
}
