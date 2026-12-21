import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addOrderLine, receiveOrder, removeOrderLine, setOrderStatus } from "@/lib/act/inventory";
import { PoTag } from "@/components/bits";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { money, phone, qty, shortDate, units } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Purchase order" };

export default async function OrderPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  const { data: po } = await supabase.from("purchase_orders").select("*, supplier:suppliers(*)").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!po) notFound();
  const [{ data: lines }, { data: items }] = await Promise.all([
    supabase.from("purchase_order_lines").select("id, qty, unit_cost, received_qty, item:items(id, name, unit, track_lots)").eq("po_id", id).order("id"),
    supabase.from("items").select("id, name, unit, cost, supplier_id").eq("workspace_id", ws.id).eq("active", true).order("name"),
  ]);
  const editable = po.status === "draft";
  const receivable = po.status === "draft" || po.status === "sent";
  const tracked = (lines ?? []).filter((l) => l.item?.track_lots);

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/inventory/orders`}>
            Purchase orders
          </Link>
          <h1>PO {po.number}</h1>
          <p className="lede">
            {po.supplier ? `${po.supplier.name}${po.supplier.phone ? `, ${phone(po.supplier.phone)}` : ""}` : "No supplier"}. Started {shortDate(po.created_at, ws.timezone)}
            {po.ordered_at ? `, sent ${shortDate(po.ordered_at, ws.timezone)}` : ""}
            {po.received_at ? `, received ${shortDate(po.received_at, ws.timezone)}` : ""}. <PoTag status={po.status} />
          </p>
        </div>
        <div className="actions">
          {po.status === "draft" && lines?.length ? (
            <ActionButton action={setOrderStatus.bind(null, slug, id, "sent")} className="btn">
              Mark as sent
            </ActionButton>
          ) : null}
          {receivable ? (
            <ActionButton action={setOrderStatus.bind(null, slug, id, "cancelled")} className="btn danger" confirm="Cancel this order?">
              Cancel order
            </ActionButton>
          ) : null}
        </div>
      </div>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Qty</th>
                  <th className="num">Cost each</th>
                  <th className="num">Amount</th>
                  {editable ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {(lines ?? []).map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.item ? <Link href={`${base}/inventory/${l.item.id}`}>{l.item.name}</Link> : "Removed item"}
                    </td>
                    <td className="num">
                      {units(l.qty, l.item?.unit)}
                    </td>
                    <td className="num">{money(l.unit_cost)}</td>
                    <td className="num">{money(Number(l.qty) * Number(l.unit_cost))}</td>
                    {editable ? (
                      <td className="num">
                        <ActionButton action={removeOrderLine.bind(null, slug, id, l.id)} className="linkish small">
                          Remove
                        </ActionButton>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {!lines?.length ? (
                  <tr>
                    <td colSpan={5} className="quiet">
                      Nothing on this order yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>Total</td>
                  <td className="num">{money(po.total)}</td>
                  {editable ? <td /> : null}
                </tr>
              </tfoot>
            </table>
          </div>

          {editable ? (
            <section className="section" style={{ maxWidth: 640 }}>
              <div className="section-head">
                <h2>Add to the order</h2>
              </div>
              <ActionForm action={addOrderLine.bind(null, slug, id)} className="form">
                <div className="grid-3" style={{ gridTemplateColumns: "minmax(0,2fr) 1fr 1fr" }}>
                  <label className="field">
                    Item
                    <select name="item_id" required>
                      {(items ?? [])
                        .sort((a, b) => Number(b.supplier_id === po.supplier_id) - Number(a.supplier_id === po.supplier_id))
                        .map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="field">
                    Qty
                    <input name="qty" type="number" step="any" min="0.001" required />
                  </label>
                  <label className="field">
                    Cost each
                    <input name="unit_cost" type="number" step="0.01" min="0" placeholder="Last cost" />
                  </label>
                </div>
                <div className="form-foot">
                  <Submit busy="Adding…">Add</Submit>
                </div>
              </ActionForm>
            </section>
          ) : null}
        </div>

        <aside>
          {receivable && lines?.length ? (
            <section className="section">
              <div className="section-head">
                <h2>It arrived</h2>
              </div>
              <ActionForm action={receiveOrder.bind(null, slug, id)} reset={false}>
                {tracked.length ? (
                  <p className="quiet small">Enter the lot number and expiry printed on each box.</p>
                ) : (
                  <p className="quiet small">Everything on the order goes on the shelf, at these costs.</p>
                )}
                {tracked.map((l) => (
                  <fieldset key={l.id} style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>
                      {l.item?.name}, {qty(l.qty)}
                    </legend>
                    <div className="grid-2">
                      <label className="field">
                        Lot
                        <input name={`lot:${l.id}`} required />
                      </label>
                      <label className="field">
                        Expires
                        <input name={`expires:${l.id}`} type="date" />
                      </label>
                    </div>
                  </fieldset>
                ))}
                <div className="form-foot">
                  <Submit busy="Receiving…">Put it all on the shelf</Submit>
                </div>
              </ActionForm>
            </section>
          ) : null}
          {po.supplier?.email || po.supplier?.phone ? (
            <section className="section">
              <div className="section-head">
                <h2>Ordering</h2>
              </div>
              <p className="small quiet">
                {po.supplier.contact ? `${po.supplier.contact}, ` : ""}
                {po.supplier.email ?? phone(po.supplier.phone)}. Usually {po.supplier.lead_days} days to deliver.
              </p>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
