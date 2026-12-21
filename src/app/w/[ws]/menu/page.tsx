import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { addMenuItem, addRecipeLine, removeRecipeLine, saveMenuItem } from "@/lib/act/restaurant";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { money, qty } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Menu" };

export default async function Menu({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  if (ws.industry !== "restaurant") redirect(base);

  const [{ data: menu }, { data: recipes }, { data: items }] = await Promise.all([
    supabase.from("menu_items").select("*").eq("workspace_id", ws.id).order("category").order("name"),
    supabase.from("recipe_lines").select("id, menu_item_id, qty, item:items(id, name, unit, cost)").eq("workspace_id", ws.id),
    supabase.from("items").select("id, name, unit, cost").eq("workspace_id", ws.id).eq("active", true).order("name"),
  ]);
  const costOf = (id: string) => (recipes ?? []).filter((r) => r.menu_item_id === id).reduce((s, r) => s + Number(r.qty) * Number(r.item?.cost ?? 0), 0);
  const cats = [...new Set((menu ?? []).map((m) => m.category || "Menu"))];

  return (
    <>
      <div className="head">
        <div>
          <h1>Menu</h1>
          <p className="lede">What each item costs to make, from its recipe and today&apos;s ingredient costs. Selling it takes the recipe off the shelf.</p>
        </div>
      </div>

      <div className="table-wrap">
        <table className="ledger">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Price</th>
              <th className="num">Costs to make</th>
              <th className="num">Margin</th>
              <th>Recipe</th>
            </tr>
          </thead>
          <tbody>
            {cats.map((c) => (
              <Group key={c} label={c}>
                {(menu ?? [])
                  .filter((m) => (m.category || "Menu") === c)
                  .map((m) => {
                    const cost = costOf(m.id);
                    const margin = Number(m.price) > 0 ? 1 - cost / Number(m.price) : 0;
                    const lines = (recipes ?? []).filter((r) => r.menu_item_id === m.id);
                    return (
                      <tr key={m.id} style={m.active ? undefined : { opacity: 0.55 }}>
                        <td>
                          {m.name}
                          <div className="small quiet">{m.station === "bar" ? "Bar" : m.station === "counter" ? "Counter" : "Kitchen"}</div>
                        </td>
                        <td className="num">{money(m.price)}</td>
                        <td className="num">{lines.length ? money(cost) : <span className="quiet">no recipe</span>}</td>
                        <td className="num">{lines.length ? margin < 0.6 ? <span className="mark">{Math.round(margin * 100)}%</span> : `${Math.round(margin * 100)}%` : ""}</td>
                        <td style={{ minWidth: 260 }}>
                          <ul className="small">
                            {lines.map((r) => (
                              <li key={r.id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                <span>
                                  {qty(r.qty)} {r.item?.unit} {r.item?.name}
                                </span>
                                <ActionButton action={removeRecipeLine.bind(null, slug, r.id)} className="linkish small">
                                  Remove
                                </ActionButton>
                              </li>
                            ))}
                          </ul>
                          <details className="drawer" style={{ marginTop: 6 }}>
                            <summary>Edit</summary>
                            <div className="drawer-body form">
                              <ActionForm action={addRecipeLine.bind(null, slug, m.id)} className="inline">
                                <label className="field">
                                  Ingredient
                                  <select name="item_id" required>
                                    {(items ?? []).map((it) => (
                                      <option key={it.id} value={it.id}>
                                        {it.name} ({it.unit})
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="field" style={{ flex: "0 1 90px" }}>
                                  Per one
                                  <input name="qty" type="number" step="any" min="0.001" required />
                                </label>
                                <Submit className="btn ghost small">Add</Submit>
                              </ActionForm>
                              <ActionForm action={saveMenuItem.bind(null, slug, m.id)} className="inline" reset={false}>
                                <label className="field" style={{ flex: "0 1 110px" }}>
                                  Price
                                  <input name="price" type="number" step="0.01" min="0" defaultValue={m.price} />
                                </label>
                                <label className="check" style={{ paddingBottom: 9 }}>
                                  <input type="checkbox" name="active" defaultChecked={m.active} /> On the menu
                                </label>
                                <Submit className="btn ghost small">Save</Submit>
                              </ActionForm>
                            </div>
                          </details>
                        </td>
                      </tr>
                    );
                  })}
              </Group>
            ))}
          </tbody>
        </table>
      </div>

      <section className="section" style={{ maxWidth: 640 }}>
        <details className="drawer">
          <summary>Add to the menu</summary>
          <ActionForm action={addMenuItem.bind(null, slug)}>
            <div className="grid-2">
              <label className="field">
                Name
                <input name="name" required />
              </label>
              <label className="field">
                Section
                <input name="category" list="menu-cats" defaultValue={cats[0] ?? ""} />
                <datalist id="menu-cats">
                  {cats.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </label>
            </div>
            <div className="grid-2">
              <label className="field">
                Price
                <input name="price" type="number" step="0.01" min="0" required />
              </label>
              <label className="field">
                Made at
                <select name="station" defaultValue="kitchen">
                  <option value="kitchen">Kitchen</option>
                  <option value="bar">Bar</option>
                  <option value="counter">Counter</option>
                </select>
              </label>
            </div>
            <div className="form-foot">
              <Submit>Add item</Submit>
            </div>
          </ActionForm>
        </details>
      </section>
    </>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <tr className="group">
        <td colSpan={5}>{label}</td>
      </tr>
      {children}
    </>
  );
}
