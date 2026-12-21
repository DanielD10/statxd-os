import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { changeStock, receive, saveItem } from "@/lib/act/inventory";
import { ActionForm, Submit } from "@/components/forms";
import { daysBetween, money, qty, shortDate, when, units } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Item" };

const REASON: Record<string, string> = { receive: "Received", sale: "Sold", use: "Used", adjust: "Adjusted", waste: "Wasted", count: "Counted", job: "Sent to a job", return: "Returned" };

export default async function ItemPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  const { data: item } = await supabase.from("items").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!item) notFound();
  const [{ data: lots }, { data: moves }, { data: suppliers }] = await Promise.all([
    supabase.from("stock_lots").select("*").eq("item_id", id).order("expires_on", { nullsFirst: false }),
    supabase.from("stock_moves").select("id, qty, reason, note, ref_type, created_at, lot:stock_lots(lot)").eq("item_id", id).order("created_at", { ascending: false }).limit(40),
    supabase.from("suppliers").select("id, name").eq("workspace_id", ws.id).order("name"),
  ]);
  const low = Number(item.on_hand) <= Number(item.reorder_point);
  const liveLots = (lots ?? []).filter((l) => Number(l.qty) > 0);

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/inventory`}>
            {ws.industry === "contractor" ? "Materials" : "Inventory"}
          </Link>
          <h1>{item.name}</h1>
          <p className="lede">
            {low ? (
              <span className="mark">
                {units(item.on_hand, item.unit)} on hand
              </span>
            ) : (
              `${units(item.on_hand, item.unit)} on hand`
            )}
            . Reorder at {qty(item.reorder_point)}, {qty(item.reorder_qty)} at a time. Costs {money(item.cost)}
            {item.price != null ? `, sells for ${money(item.price)}` : ""}.
          </p>
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          {item.track_lots ? (
            <section className="section">
              <div className="section-head">
                <h2>Lots</h2>
                <span className="aside">Used soonest-expiring first. Expired lots are never handed out.</span>
              </div>
              <div className="table-wrap">
                <table className="ledger">
                  <thead>
                    <tr>
                      <th>Lot</th>
                      <th>Expires</th>
                      <th className="num">Left</th>
                      <th>Received</th>
                    </tr>
                  </thead>
                  <tbody>
                    {liveLots.map((l) => {
                      const d = l.expires_on ? daysBetween(today, l.expires_on) : null;
                      return (
                        <tr key={l.id}>
                          <td>{l.lot}</td>
                          <td>
                            {d == null ? (
                              <span className="quiet">No date</span>
                            ) : d < 0 ? (
                              <span className="tag bad">expired {shortDate(l.expires_on)}, pull it</span>
                            ) : d <= 60 ? (
                              <span className="mark">
                                {shortDate(l.expires_on)}, {d} days
                              </span>
                            ) : (
                              shortDate(l.expires_on)
                            )}
                          </td>
                          <td className="num">{qty(l.qty)}</td>
                          <td className="quiet">{shortDate(l.received_at, ws.timezone)}</td>
                        </tr>
                      );
                    })}
                    {!liveLots.length ? (
                      <tr>
                        <td colSpan={4} className="quiet">
                          No lots on the shelf.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          <section className="section">
            <div className="section-head">
              <h2>Every move</h2>
              <span className="aside">Latest 40</span>
            </div>
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>What</th>
                    <th className="num">Change</th>
                    <th>Lot or note</th>
                  </tr>
                </thead>
                <tbody>
                  {(moves ?? []).map((m) => (
                    <tr key={m.id}>
                      <td className="quiet">{when(m.created_at, ws.timezone)}</td>
                      <td>
                        {REASON[m.reason] ?? m.reason}
                        {m.ref_type === "immunization" ? " (vaccine given)" : m.ref_type === "order" ? " (order)" : ""}
                      </td>
                      <td className="num">{Number(m.qty) > 0 ? `+${qty(m.qty)}` : qty(m.qty)}</td>
                      <td className="quiet">{m.lot?.lot ?? m.note}</td>
                    </tr>
                  ))}
                  {!moves?.length ? (
                    <tr>
                      <td colSpan={4} className="quiet">
                        No moves yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Receive</h2>
            </div>
            <ActionForm action={receive.bind(null, slug, id)}>
              <div className="grid-2">
                <label className="field">
                  How many
                  <input name="qty" type="number" step="any" min="0.001" required />
                </label>
                <label className="field">
                  Cost each
                  <input name="cost" type="number" step="0.01" min="0" placeholder={String(item.cost)} />
                </label>
              </div>
              {item.track_lots ? (
                <div className="grid-2">
                  <label className="field">
                    Lot number
                    <input name="lot" required />
                  </label>
                  <label className="field">
                    Expires
                    <input name="expires" type="date" />
                  </label>
                </div>
              ) : null}
              <div className="form-foot">
                <Submit busy="Receiving…">Receive</Submit>
              </div>
            </ActionForm>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Use, waste or count</h2>
            </div>
            <ActionForm action={changeStock.bind(null, slug, id)}>
              <div className="grid-2">
                <label className="field">
                  What happened
                  <select name="reason" defaultValue="use">
                    <option value="use">Used some</option>
                    <option value="waste">Threw some out</option>
                    {!item.track_lots ? <option value="count">Counted the shelf</option> : null}
                  </select>
                </label>
                <label className="field">
                  How many
                  <input name="qty" type="number" step="any" min="0" required />
                  <span className="hint">For a count, what&apos;s there now.</span>
                </label>
              </div>
              <label className="field">
                Note
                <input name="note" placeholder="Optional" />
              </label>
              <div className="form-foot">
                <Submit busy="Saving…">Save</Submit>
              </div>
            </ActionForm>
          </section>

          <section className="section">
            <details className="drawer">
              <summary>Edit item</summary>
              <ActionForm action={saveItem.bind(null, slug, id)} reset={false}>
                <label className="field">
                  Name
                  <input name="name" defaultValue={item.name} required />
                </label>
                <div className="grid-2">
                  <label className="field">
                    Category
                    <input name="category" defaultValue={item.category} />
                  </label>
                  <label className="field">
                    Unit
                    <input name="unit" defaultValue={item.unit} />
                  </label>
                </div>
                <div className="grid-2">
                  <label className="field">
                    Cost
                    <input name="cost" type="number" step="0.01" min="0" defaultValue={item.cost} />
                  </label>
                  <label className="field">
                    Price
                    <input name="price" type="number" step="0.01" min="0" defaultValue={item.price ?? ""} placeholder="Not sold" />
                  </label>
                </div>
                <div className="grid-2">
                  <label className="field">
                    Reorder at
                    <input name="reorder_point" type="number" step="any" min="0" defaultValue={item.reorder_point} />
                  </label>
                  <label className="field">
                    Order this many
                    <input name="reorder_qty" type="number" step="any" min="0" defaultValue={item.reorder_qty} />
                  </label>
                </div>
                <label className="field">
                  Supplier
                  <select name="supplier_id" defaultValue={item.supplier_id ?? ""}>
                    <option value="">None</option>
                    {(suppliers ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="check">
                  <input type="checkbox" name="active" defaultChecked={item.active} /> Still stocked
                </label>
                <div className="form-foot">
                  <Submit>Save</Submit>
                </div>
              </ActionForm>
            </details>
          </section>
        </aside>
      </div>
    </>
  );
}
