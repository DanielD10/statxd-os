"use client";

import { useMemo, useState, useTransition } from "react";
import { placeOrder, type Placed } from "@/lib/act/front";
import { phone as formatPhone } from "@/lib/format";

type Item = { id: string; name: string; category: string; price: number };

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const fmtTime = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });

/** Pickup times left today, every 15 minutes, while they're open. */
function pickupTimes(hours: ([number, number] | null)[], tz: string, nowMs: number): { at: string; label: string }[] {
  const now = new Date(nowMs);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  const h = hours[dow];
  if (!h) return [];
  const nowMin = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  const out: { at: string; label: string }[] = [];
  for (let m = Math.ceil((nowMin + 30) / 15) * 15; m <= h[1] - 10; m += 15) {
    if (m < h[0]) continue;
    const at = new Date(nowMs + (m - nowMin) * 60000);
    at.setSeconds(0, 0);
    out.push({ at: at.toISOString(), label: fmtTime(at.toISOString(), tz) });
  }
  return out;
}

export function OrderAhead({
  slug,
  menu,
  taxRate,
  hours,
  tz,
  openNow,
  phone,
  nowMs,
}: {
  slug: string;
  menu: Item[];
  taxRate: number;
  hours: ([number, number] | null)[];
  tz: string;
  openNow: boolean;
  phone: string | null;
  nowMs: number;
}) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState<Placed | null>(null);
  const [saving, start] = useTransition();
  const later = useMemo(() => pickupTimes(hours, tz, nowMs), [hours, tz, nowMs]);
  const groups = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const it of menu) m.set(it.category || "Menu", [...(m.get(it.category || "Menu") ?? []), it]);
    return [...m.entries()];
  }, [menu]);
  const count = Object.values(qty).reduce((s, n) => s + n, 0);
  const subtotal = menu.reduce((s, it) => s + (qty[it.id] ?? 0) * Number(it.price), 0);
  const tax = Math.round(subtotal * taxRate * 100) / 100;
  const bump = (id: string, d: number) => setQty((q) => ({ ...q, [id]: Math.max(0, Math.min(20, (q[id] ?? 0) + d)) }));

  if (done) {
    return (
      <section className="front-done" aria-live="polite">
        <h2>Order {done.number} is in</h2>
        <p className="big">
          {done.pickup_at ? `Ready for pickup at ${fmtTime(done.pickup_at, done.timezone)}.` : `Ready in about 12 minutes, around ${fmtTime(done.ready_by, done.timezone)}.`}
        </p>
        <p>
          {usd(Number(done.total))} with tax. Pay when you pick it up. Give your name at the window.
          {done.phone ? (
            <>
              {" "}
              Questions? Call <a href={`tel:${done.phone}`}>{formatPhone(done.phone)}</a>.
            </>
          ) : null}
        </p>
      </section>
    );
  }

  if (!openNow && !later.length) {
    return <p className="front-closed">We&rsquo;re closed for online orders right now. Check our hours above, and order when we&rsquo;re open.</p>;
  }

  return (
    <form
      className="front-flow"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const data: { items: { id: string; qty: number }[]; [k: string]: unknown } = {
          items: Object.entries(qty)
            .filter(([, n]) => n > 0)
            .map(([id, n]) => ({ id, qty: n })),
        };
        for (const [k, v] of fd.entries()) if (typeof v === "string") data[k] = v.trim();
        setError("");
        start(async () => {
          const r = await placeOrder(slug, data);
          if (r.ok) setDone(r.ok);
          else setError(r.error ?? "That didn't go through.");
        });
      }}
    >
      {groups.map(([cat, items]) => (
        <section key={cat} className="menu-group">
          <h2>{cat}</h2>
          <ul>
            {items.map((it) => (
              <li key={it.id}>
                <span>
                  {it.name}
                  <span className="quiet"> {usd(Number(it.price))}</span>
                </span>
                <span className="stepper">
                  <button type="button" aria-label={`One less ${it.name}`} onClick={() => bump(it.id, -1)} disabled={!qty[it.id]}>
                    −
                  </button>
                  <output aria-label={`${it.name} in the order`}>{qty[it.id] ?? 0}</output>
                  <button type="button" aria-label={`One more ${it.name}`} onClick={() => bump(it.id, 1)}>
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <fieldset className="step" disabled={!count}>
        <legend>Pickup</legend>
        <div className="grid-2">
          <label className="field">
            When
            <select name="pickup_at" defaultValue="">
              {openNow ? <option value="">As soon as it&rsquo;s ready</option> : null}
              {later.map((t) => (
                <option key={t.at} value={t.at}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Name for the order
            <input name="first_name" required autoComplete="given-name" />
          </label>
        </div>
        <div className="grid-2">
          <label className="field">
            Mobile phone
            <input name="phone" type="tel" required autoComplete="tel" inputMode="tel" />
          </label>
          <label className="field">
            Note for the kitchen
            <input name="notes" maxLength={300} placeholder="Oat milk in both, please" />
          </label>
        </div>
        <label className="trap" aria-hidden="true">
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
        {error ? (
          <p className="status error" role="alert">
            {error}
          </p>
        ) : null}
      </fieldset>

      <div className="cart-bar">
        <span>
          {count ? `${count} ${count === 1 ? "item" : "items"}, ${usd(subtotal + tax)} with tax` : "Nothing in the order yet"}
          <span className="small quiet"> Pay at pickup</span>
        </span>
        <button className="btn" disabled={!count || saving} aria-busy={saving}>
          {saving ? "Sending…" : "Place the order"}
        </button>
      </div>
      {phone ? (
        <p className="small quiet">
          Big order? Call <a href={`tel:${phone}`}>{formatPhone(phone)}</a>.
        </p>
      ) : null}
    </form>
  );
}
