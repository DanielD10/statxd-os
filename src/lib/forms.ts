/**
 * Online forms and e-signatures: what a form is made of, and the checks
 * that keep a template sound. Shared by the editor, the signing page and
 * the server actions.
 */

export const FIELD_TYPES = {
  text: "Short answer",
  long: "Long answer",
  date: "Date",
  phone: "Phone number",
  email: "Email",
  yes_no: "Yes or no",
  choice: "Pick one",
  check: "Checkbox to agree",
} as const;

export type FieldType = keyof typeof FIELD_TYPES;

export type FormField = {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  help?: string;
};

export const FORM_KINDS = {
  intake: "Intake",
  consent: "Consent",
  waiver: "Waiver",
  agreement: "Agreement",
  custom: "Other",
} as const;

export type FormKind = keyof typeof FORM_KINDS;

/** A form as it was sent: kept with the request, so a later change to the template can't change it. */
export type Snapshot = {
  name: string;
  kind: string;
  intro?: string;
  body?: string;
  fields: FormField[];
  needs_signature: boolean;
  // Estimates and change orders.
  change_order?: boolean;
  job?: string | null;
  issued_on?: string;
  notes?: string;
  lines?: { description: string; qty: number; unit_price: number; amount: number }[];
  subtotal?: number;
  tax?: number;
  total?: number;
  // How an estimate is paid, and where a change order leaves the contract.
  schedule?: { title: string; due: string; percent: number; amount: number }[];
  retainage?: number;
  contract?: { before: number; after: number } | null;
};

export const REQUEST_STATUS: Record<string, string> = {
  sent: "Sent",
  viewed: "Opened",
  completed: "Signed",
  declined: "Declined",
  void: "Called off",
  expired: "Expired",
};

export const EVENT_LABEL: Record<string, string> = {
  created: "Sent",
  texted: "Texted the link",
  viewed: "Opened",
  signed: "Signed",
  declined: "Declined",
  voided: "Called off",
};

/** A label turned into a key that stays put when the label is reworded later. */
export function keyFor(label: string, taken: Set<string>): string {
  const base =
    label
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "question";
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

/** Cleans a template's questions as they come from the editor, or says what's wrong. */
export function cleanFields(raw: unknown): FormField[] {
  if (!Array.isArray(raw)) throw new Error("The questions didn't come through. Try again.");
  if (raw.length > 60) throw new Error("A form can have up to 60 questions.");
  const taken = new Set<string>();
  return raw.map((f: Record<string, unknown>, i) => {
    const label = String(f?.label ?? "").trim().slice(0, 200);
    if (!label) throw new Error(`Question ${i + 1} needs a label.`);
    const type = String(f?.type ?? "text") as FieldType;
    if (!(type in FIELD_TYPES)) throw new Error(`Pick what kind of answer "${label}" takes.`);
    const wanted = String(f?.key ?? "").trim();
    const key = /^[a-z0-9_]{1,40}$/.test(wanted) && !taken.has(wanted) ? wanted : keyFor(label, taken);
    taken.add(key);
    const field: FormField = { key, label, type };
    if (f?.required) field.required = true;
    const help = String(f?.help ?? "").trim().slice(0, 300);
    if (help) field.help = help;
    if (type === "choice") {
      const options = [...new Set((Array.isArray(f?.options) ? f.options : String(f?.options ?? "").split("\n")).map((o) => String(o).trim().slice(0, 100)).filter(Boolean))];
      if (options.length < 2) throw new Error(`Give "${label}" at least two choices, one per line.`);
      if (options.length > 20) throw new Error(`"${label}" can have up to 20 choices.`);
      field.options = options;
    }
    return field;
  });
}

/** Pen strokes on the 600 by 200 pad, as the database keeps them: M and L moves only. */
export const SIGN_PATH = /^M[0-9 .ML]*$/;
export const PAD = { width: 600, height: 200 } as const;

/** Whether a drawn signature has enough to it to count: a few strokes, not a dot. */
export function enoughInk(path: string): boolean {
  if (!SIGN_PATH.test(path) || path.length > 60000) return false;
  const pts = path.match(/[ML]\s*[\d.]+\s+[\d.]+/g) ?? [];
  if (pts.length < 6) return false;
  const xs = pts.map((p) => Number(p.slice(1).trim().split(/\s+/)[0]));
  return Math.max(...xs) - Math.min(...xs) >= 40;
}

/** How an answer reads back on the signed copy. */
export function answerText(f: FormField, v: string | undefined): string {
  if (!v) return "";
  if (f.type === "check") return v === "yes" ? "Checked" : "";
  if (f.type === "phone" && /^\d{10}$/.test(v)) return `(${v.slice(0, 3)}) ${v.slice(3, 6)}-${v.slice(6)}`;
  if (f.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v))
    return new Date(`${v}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  return v;
}
