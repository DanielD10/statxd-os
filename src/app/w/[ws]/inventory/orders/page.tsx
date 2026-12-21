import type { Metadata } from "next";
import Link from "next/link";
import { addSupplier, newOrder } from "@/lib/act/inventory";
import { PoTag } from "@/components/bits";
import { ActionForm, Submit } from "@/components/forms";
import { money, phone, shortDate } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Purchase orders" };

export default async function Orders({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  const [{ data: pos }, { data: suppliers }] = await Promise.all([
    supabase.from("purchase_orders").select("id, number, status, total, created_at, ordered_at, received_at, supplier:suppliers(name)").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(100),
    supabase.from("suppliers").select("*").eq("workspace_id", ws.id).order("name"),
  ]);
  const list = pos ?? [];
  const open = list.filter((p) => p.status === "draft" || p.status === "sent");

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/inventory`}>
            {ws.industry === "contractor" ? "Materials" : "Inventory"}
          </Link>
          <h1>Purchase orders</h1>
          <p className="lede">{open.length ? `${open.length} open, ${money(open.reduce((s, p) => s + Number(p.total), 0))} in all.` : "Nothing on order."}</p>
        </div>
      </div>
      <div className="cols">
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Order</th>
                <th>Supplier</th>
                <th>Started</th>
                <th className="num">Total</th>
                <th className="num" />
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`${base}/inventory/orders/${p.id}`}>PO {p.number}</Link>
                  </td>
                  <td>{p.supplier?.name ?? <span className="quiet">No supplier</span>}</td>
                  <td>{shortDate(p.created_at, ws.timezone)}</td>
                  <td className="num">{money(p.total)}</td>
                  <td className="num">
                    <PoTag status={p.status} />
                  </td>
                </tr>
              ))}
              {!list.length ? (
                <tr>
                  <td colSpan={5} className="quiet">
                    No purchase orders yet. Draft reorders from Inventory, or start one here.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Start an order</h2>
            </div>
            <ActionForm action={newOrder.bind(null, slug)}>
              <label className="field">
                Supplier
                <select name="supplier_id" defaultValue="">
                  <option value="">None</option>
                  {(suppliers ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="form-foot">
                <Submit busy="Starting…">Start order</Submit>
              </div>
            </ActionForm>
          </section>
          <section className="section">
            <div className="section-head">
              <h2>Suppliers</h2>
            </div>
            <ul className="lines">
              {(suppliers ?? []).map((s) => (
                <li key={s.id}>
                  <span>
                    {s.name}
                    <span className="sub">
                      {[s.contact, phone(s.phone), s.email].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  <span className="end small quiet">{s.lead_days}-day lead</span>
                </li>
              ))}
            </ul>
            <details className="drawer" style={{ marginTop: 12 }}>
              <summary>Add a supplier</summary>
              <ActionForm action={addSupplier.bind(null, slug)}>
                <label className="field">
                  Name
                  <input name="name" required />
                </label>
                <div className="grid-2">
                  <label className="field">
                    Contact
                    <input name="contact" />
                  </label>
                  <label className="field">
                    Phone
                    <input name="phone" type="tel" />
                  </label>
                </div>
                <div className="grid-2">
                  <label className="field">
                    Email
                    <input name="email" type="email" />
                  </label>
                  <label className="field">
                    Days to deliver
                    <input name="lead_days" type="number" min="0" defaultValue={2} />
                  </label>
                </div>
                <div className="form-foot">
                  <Submit>Add supplier</Submit>
                </div>
              </ActionForm>
            </details>
          </section>
        </aside>
      </div>
    </>
  );
}
