import type { Metadata } from "next";
import Link from "next/link";
import { addItem, draftReorders } from "@/lib/act/inventory";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { addDays, daysBetween, money, moneyRound, qty, shortDate, units } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Inventory" };

export default async function Inventory({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ show?: string }> }) {
  const { ws: slug } = await params;
  const { show } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, words } = ctx;
  const title = ws.industry === "contractor" ? "Materials" : "Inventory";

  const [{ data: items }, { data: lots }, { data: suppliers }, { data: orders }] = await Promise.all([
    supabase.from("items").select("*").eq("workspace_id", ws.id).order("category").order("name"),
    supabase.from("stock_lots").select("id, item_id, lot, qty, expires_on").eq("workspace_id", ws.id).gt("qty", 0).order("expires_on", { nullsFirst: false }),
    supabase.from("suppliers").select("id, name").eq("workspace_id", ws.id).order("name"),
    supabase.from("purchase_orders").select("id, status").eq("workspace_id", ws.id).in("status", ["draft", "sent"]),
  ]);
  const all = (items ?? []).filter((i) => i.active || show === "all");
  const isLow = (i: (typeof all)[number]) => i.active && Number(i.on_hand) <= Number(i.reorder_point);
  const shown = show === "low" ? all.filter(isLow) : all;
  const low = all.filter(isLow);
  const soon = addDays(today, 60);
  const expiring = (lots ?? []).filter((l) => l.expires_on && l.expires_on <= soon);
  const value = all.reduce((s, i) => s + Number(i.on_hand) * Number(i.cost), 0);
  const supplierName = new Map((suppliers ?? []).map((s) => [s.id, s.name]));
  const nextLot = new Map<string, (typeof expiring)[number]>();
  for (const l of lots ?? []) if (l.expires_on && l.expires_on >= today && !nextLot.has(l.item_id)) nextLot.set(l.item_id, l);
  const expired = new Map<string, number>();
  for (const l of lots ?? []) if (l.expires_on && l.expires_on < today) expired.set(l.item_id, (expired.get(l.item_id) ?? 0) + Number(l.qty));
  const categories = [...new Set(shown.map((i) => i.category || "Other"))];
  const openOrders = orders ?? [];

  return (
    <>
      <div className="head">
        <div>
          <h1>{title}</h1>
          <p className="lede">
            {low.length ? `${low.length} running low` : "Nothing running low"}
            {expiring.length ? `, ${expiring.length} lots expiring within 60 days` : ""}. Stock moves on its own as you sell, use and receive.
          </p>
        </div>
        <div className="actions">
          <ActionButton action={draftReorders.bind(null, slug)} className="btn" busy="Drafting…">
            Draft reorders
          </ActionButton>
          <Link className="btn ghost" href={`${base}/inventory/orders`}>
            Purchase orders{openOrders.length ? ` (${openOrders.length} open)` : ""}
          </Link>
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Items</dt>
          <dd>{all.length}</dd>
        </div>
        <div>
          <dt>Running low</dt>
          <dd>{low.length}</dd>
        </div>
        <div>
          <dt>On the shelf, at cost</dt>
          <dd>{moneyRound(value)}</dd>
        </div>
        <div>
          <dt>Lots expiring in 60 days</dt>
          <dd>{expiring.length}</dd>
        </div>
      </dl>

      <nav className="actions" aria-label="Show" style={{ marginBottom: 12 }}>
        <Link href={`${base}/inventory`} className={`btn small ${!show ? "" : "ghost"}`} aria-current={!show ? "page" : undefined}>
          Everything
        </Link>
        <Link href={`${base}/inventory?show=low`} className={`btn small ${show === "low" ? "" : "ghost"}`} aria-current={show === "low" ? "page" : undefined}>
          Running low
        </Link>
        <Link href={`${base}/inventory?show=all`} className={`btn small ${show === "all" ? "" : "ghost"}`} aria-current={show === "all" ? "page" : undefined}>
          Include retired items
        </Link>
      </nav>

      <div className="table-wrap">
        <table className="ledger">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">On hand</th>
              <th className="num">Reorder at</th>
              <th>Next to expire</th>
              <th className="num">Cost</th>
              {ws.industry !== "clinic" ? <th className="num">Price</th> : null}
              <th>Supplier</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => (
              <CategoryRows key={c} category={c}>
                {shown
                  .filter((i) => (i.category || "Other") === c)
                  .map((i) => {
                    const lot = nextLot.get(i.id);
                    const days = lot?.expires_on ? daysBetween(today, lot.expires_on) : null;
                    return (
                      <tr key={i.id}>
                        <td>
                          <Link href={`${base}/inventory/${i.id}`}>{i.name}</Link>
                          {!i.active ? <span className="tag off" style={{ marginLeft: 6 }}>retired</span> : null}
                          {expired.get(i.id) ? (
                            <span className="tag bad" style={{ marginLeft: 6 }}>
                              {qty(expired.get(i.id))} expired on the shelf
                            </span>
                          ) : null}
                        </td>
                        <td className="num">
                          {isLow(i) ? (
                            <span className="mark">
                              {units(i.on_hand, i.unit)}
                            </span>
                          ) : (
                            units(i.on_hand, i.unit)
                          )}
                        </td>
                        <td className="num">{qty(i.reorder_point)}</td>
                        <td>
                          {lot ? (
                            days != null && days <= 60 ? (
                              <span className="mark">
                                {lot.lot}, {shortDate(lot.expires_on)}
                              </span>
                            ) : (
                              <span className="quiet">
                                {lot.lot}, {shortDate(lot.expires_on)}
                              </span>
                            )
                          ) : i.track_lots ? (
                            <span className="quiet">No good lots</span>
                          ) : null}
                        </td>
                        <td className="num">{money(i.cost)}</td>
                        {ws.industry !== "clinic" ? <td className="num">{i.price != null ? money(i.price) : ""}</td> : null}
                        <td className="quiet">{i.supplier_id ? supplierName.get(i.supplier_id) : ""}</td>
                      </tr>
                    );
                  })}
              </CategoryRows>
            ))}
            {!shown.length ? (
              <tr>
                <td colSpan={7} className="quiet">
                  {show === "low" ? "Nothing's running low." : "No items yet. Add the first one below."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <section className="section" style={{ maxWidth: 720 }}>
        <details className="drawer">
          <summary>Add an item</summary>
          <ActionForm action={addItem.bind(null, slug)}>
            <div className="grid-2">
              <label className="field">
                Name
                <input name="name" required />
              </label>
              <label className="field">
                Category
                <input name="category" list="categories" placeholder={categories[0] ?? "Supplies"} />
                <datalist id="categories">
                  {categories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </label>
            </div>
            <div className="grid-4">
              <label className="field">
                Unit
                <input name="unit" placeholder="each" />
              </label>
              <label className="field">
                SKU
                <input name="sku" />
              </label>
              <label className="field">
                Cost
                <input name="cost" type="number" step="0.01" min="0" />
              </label>
              <label className="field">
                Price
                <input name="price" type="number" step="0.01" min="0" placeholder={ws.industry === "clinic" ? "Not sold" : "If you sell it"} />
              </label>
            </div>
            <div className="grid-3">
              <label className="field">
                Reorder at
                <input name="reorder_point" type="number" step="any" min="0" />
              </label>
              <label className="field">
                Order this many
                <input name="reorder_qty" type="number" step="any" min="0" />
              </label>
              <label className="field">
                Supplier
                <select name="supplier_id" defaultValue="">
                  <option value="">None yet</option>
                  {(suppliers ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="track_lots" defaultChecked={false} />
              <span>
                Track by lot and expiry date <span className="quiet">(vaccines, medicines, food with a date)</span>
              </span>
            </label>
            <div className="form-foot">
              <Submit busy="Adding…">Add item</Submit>
            </div>
          </ActionForm>
        </details>
        <p className="quiet small" style={{ marginTop: 10 }}>
          {words.people === "Patients" ? "Vaccines given from a chart come out of the right lot here automatically." : "Selling, using and receiving all move the counts here, with a record of who and why."}
        </p>
      </section>
    </>
  );
}

function CategoryRows({ category, children }: { category: string; children: React.ReactNode }) {
  return (
    <>
      <tr className="group">
        <td colSpan={7}>{category}</td>
      </tr>
      {children}
    </>
  );
}
