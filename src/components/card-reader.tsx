"use client";

import { useRef, useState } from "react";
import type { CardAnswer, ReceiptAnswer } from "@/lib/act/ai";
import { shrink } from "@/lib/shrink";

/** Sets a box in the surrounding form as if someone had typed or picked it. */
export function setField(form: HTMLFormElement | null | undefined, name: string, value: string) {
  const el = form?.elements.namedItem(name);
  if (el instanceof HTMLSelectElement) {
    if (![...el.options].some((o) => o.value === value)) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  if (el instanceof HTMLInputElement) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  return false;
}

function usePhotos(field: string, max: number) {
  const pick = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok?: string; error?: string; more?: string[] } | null>(null);
  async function collect(): Promise<FormData | null> {
    const files = Array.from(pick.current?.files ?? []).slice(0, max);
    if (pick.current) pick.current.value = "";
    if (!files.length) return null;
    const fd = new FormData();
    try {
      for (const f of files) fd.append(field, (await shrink(f, 1600, 0.85)).blob, `${field}.jpg`);
    } catch {
      setSaid({ error: "That photo couldn't be opened. Phone photos in HEIC format need to be saved as JPEG first." });
      return null;
    }
    return fd;
  }
  return { pick, busy, setBusy, said, setSaid, collect };
}

function Status({ said }: { said: { ok?: string; error?: string; more?: string[] } | null }) {
  if (!said) return null;
  return (
    <div className={`status ${said.error ? "error" : "ok"}`} role={said.error ? "alert" : "status"}>
      {said.error ?? said.ok}
      {said.more?.length ? (
        <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
          {said.more.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "Read the card from a photo": AIDE fills the insurance boxes, and the front desk checks them before saving. */
export function CardReader({ read }: { read: (fd: FormData) => Promise<CardAnswer> }) {
  const box = useRef<HTMLDivElement>(null);
  const { pick, busy, setBusy, said, setSaid, collect } = usePhotos("card", 2);

  async function go() {
    const fd = await collect();
    if (!fd) return;
    setBusy(true);
    setSaid(null);
    const r = await read(fd);
    setBusy(false);
    if (!r.card) {
      setSaid({ error: r.error ?? "The card couldn't be read." });
      return;
    }
    const form = box.current?.closest("form");
    const c = r.card;
    const more: string[] = [];
    if (form?.elements.namedItem("payer_id")) {
      if (!(r.payerId && setField(form, "payer_id", r.payerId)) && c.payer) more.push(`The card says ${c.payer}. Pick it from the list, or add it in Billing setup.`);
    } else if (c.payer) setField(form, "payer", c.payer);
    if (c.member_id) setField(form, "member_id", c.member_id);
    if (c.group_no) setField(form, "group_no", c.group_no);
    if (c.copay != null) setField(form, "copay", String(c.copay));
    if (r.otherName) {
      setField(form, "subscriber_name", c.subscriber_name);
      more.push(`The card is in ${c.subscriber_name}'s name. Set how the patient is related to them.`);
    }
    if (c.rx_bin || c.phone) more.push([c.rx_bin ? `Pharmacy BIN ${c.rx_bin}${c.rx_pcn ? `, PCN ${c.rx_pcn}` : ""}${c.rx_group ? `, group ${c.rx_group}` : ""}` : "", c.phone ? `insurer's phone ${c.phone}` : ""].filter(Boolean).join("; ") + ".");
    more.push(...c.unsure.map((u) => `Not sure: ${u}`));
    setSaid({ ok: r.ok, more });
  }

  return (
    <div className="photo-fill" ref={box}>
      <label className={`btn ghost small${busy ? " disabled" : ""}`}>
        {busy ? "Reading the card…" : "Read the card from a photo"}
        <input ref={pick} type="file" accept="image/*" capture="environment" multiple hidden disabled={busy} onChange={() => void go()} />
      </label>
      <span className="small quiet">Front, or front and back. The photo isn&rsquo;t kept.</span>
      <Status said={said} />
    </div>
  );
}

/** "Read a receipt": AIDE fills the expense boxes from a photo. */
export function ReceiptReader({ read }: { read: (fd: FormData) => Promise<ReceiptAnswer> }) {
  const box = useRef<HTMLDivElement>(null);
  const { pick, busy, setBusy, said, setSaid, collect } = usePhotos("receipt", 1);

  async function go() {
    const fd = await collect();
    if (!fd) return;
    setBusy(true);
    setSaid(null);
    const r = await read(fd);
    setBusy(false);
    if (!r.receipt) {
      setSaid({ error: r.error ?? "The receipt couldn't be read." });
      return;
    }
    const form = box.current?.closest("form");
    const x = r.receipt;
    const more: string[] = [];
    if (x.date) {
      const el = form?.elements.namedItem("spent_on");
      const max = el instanceof HTMLInputElement ? el.max : "";
      if (max && x.date > max) more.push(`The receipt is dated ${x.date}, after today. Check the date.`);
      else setField(form, "spent_on", x.date);
    }
    if (x.total) setField(form, "amount", x.total.toFixed(2));
    if (x.payee) setField(form, "payee", x.payee);
    if (r.accountId) setField(form, "account_id", r.accountId);
    if (x.note) setField(form, "memo", x.note);
    if (x.tax) more.push(`Sales tax on it: $${x.tax.toFixed(2)}.`);
    more.push(...x.unsure.map((u) => `Not sure: ${u}`));
    setSaid({ ok: r.ok, more });
  }

  return (
    <div className="photo-fill" ref={box}>
      <label className={`btn ghost small${busy ? " disabled" : ""}`}>
        {busy ? "Reading the receipt…" : "Read a receipt"}
        <input ref={pick} type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={() => void go()} />
      </label>
      <span className="small quiet">Take a photo and AIDE fills in the boxes.</span>
      <Status said={said} />
    </div>
  );
}
