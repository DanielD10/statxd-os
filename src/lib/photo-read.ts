/** Reading a photo into a form: an insurance card for the chart, a receipt for the books. AIDE reads; a person checks and saves. */

export type CardRead = {
  payer: string;
  member_id: string;
  group_no: string;
  subscriber_name: string;
  plan: string;
  copay: number | null;
  payer_id: string;
  rx_bin: string;
  rx_pcn: string;
  rx_group: string;
  phone: string;
  /** What AIDE couldn't make out or wasn't sure of. */
  unsure: string[];
};

export type ReceiptRead = {
  payee: string;
  date: string;
  total: number;
  tax: number | null;
  category: string;
  note: string;
  unsure: string[];
};

export const CARD_SYSTEM = `You read photos of US health insurance cards, front or back, so the front desk doesn't have to type them in. Read only what's printed. Never guess a member ID or group number: a wrong ID gets claims denied. If a part is blurry, cut off or missing, leave it empty and say so in "unsure".

- payer: the insurance company as printed (for a plan run by another company, the company that pays claims).
- member_id: the member or subscriber ID exactly as printed, prefix included.
- group_no: the group number.
- subscriber_name: the member's name as printed.
- plan: the plan name or type (like "PPO" or "Blue Advantage HMO").
- copay: the office or primary care copay in dollars, or null if none is printed.
- payer_id: the payer ID for electronic claims, only if it's printed as such.
- rx_bin, rx_pcn, rx_group: the pharmacy numbers, if printed.
- phone: the member services or provider phone number.

Reply with JSON only, nothing before or after it:
{"payer": "", "member_id": "", "group_no": "", "subscriber_name": "", "plan": "", "copay": null, "payer_id": "", "rx_bin": "", "rx_pcn": "", "rx_group": "", "phone": "", "unsure": []}`;

export function receiptSystem(categories: string[], today: string): string {
  return `You read photos of receipts and bills so they can be recorded as business expenses. Read only what's printed. If the total is unclear, leave it 0 and say so in "unsure". Today is ${today}.

- payee: the business that was paid, as a person would write it (like "Home Depot", not the store number).
- date: the purchase date as YYYY-MM-DD.
- total: the amount paid, tip included, in dollars.
- tax: the sales tax in dollars, or null.
- category: the one name from this list that fits best, copied exactly: ${categories.map((c) => JSON.stringify(c)).join(", ")}.
- note: a few words on what was bought (like "lumber and screws").

Reply with JSON only, nothing before or after it:
{"payee": "", "date": "", "total": 0, "tax": null, "category": "", "note": "", "unsure": []}`;
}

function json(raw: string): Record<string, unknown> | null {
  try {
    const p = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as unknown;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const id = (v: unknown, max: number) => {
  const s = str(v, max);
  return /^[A-Za-z0-9][A-Za-z0-9 .\-*/]*$/.test(s) ? s : "";
};
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? Math.round(n * 100) / 100 : null;
};
const unsure = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 160)).filter(Boolean).slice(0, 6) : []);

export function parseCard(raw: string): CardRead | null {
  const p = json(raw);
  if (!p) return null;
  const c: CardRead = {
    payer: str(p.payer, 120),
    member_id: id(p.member_id, 40),
    group_no: id(p.group_no, 40),
    subscriber_name: str(p.subscriber_name, 120),
    plan: str(p.plan, 120),
    copay: num(p.copay),
    payer_id: id(p.payer_id, 20),
    rx_bin: id(p.rx_bin, 12),
    rx_pcn: id(p.rx_pcn, 20),
    rx_group: id(p.rx_group, 20),
    phone: str(p.phone, 30),
    unsure: unsure(p.unsure),
  };
  return c.payer || c.member_id || c.group_no ? c : null;
}

export function parseReceipt(raw: string, categories: string[]): ReceiptRead | null {
  const p = json(raw);
  if (!p) return null;
  const date = str(p.date, 10);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T12:00:00Z`));
  const category = str(p.category, 120);
  const r: ReceiptRead = {
    payee: str(p.payee, 120),
    date: valid ? date : "",
    total: num(p.total) ?? 0,
    tax: num(p.tax),
    category: categories.find((c) => c.toLowerCase() === category.toLowerCase()) ?? "",
    note: str(p.note, 200),
    unsure: unsure(p.unsure),
  };
  return r.payee || r.total ? r : null;
}

/** The insurer on the card, matched to the practice's own list of insurers: same name, or one name inside the other. */
export function matchPayer(read: string, payers: { id: string; name: string }[]): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|llc|co|company|of|the|insurance|health|plan)\b/g, " ").replace(/\s+/g, " ").trim();
  const r = norm(read);
  if (!r) return null;
  const tight = (s: string) => s.replace(/ /g, "");
  const exact = payers.find((p) => norm(p.name) === r) ?? payers.find((p) => tight(norm(p.name)) === tight(r));
  if (exact) return exact.id;
  const inside = payers.filter((p) => {
    const n = norm(p.name);
    return n && (n.includes(r) || r.includes(n));
  });
  return inside.length === 1 ? inside[0].id : null;
}
