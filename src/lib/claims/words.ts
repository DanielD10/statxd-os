/** How a claim's state reads to the people working it. */
export const STATUS: Record<string, { label: string; tone: "ok" | "wait" | "bad" | "off" | "" }> = {
  draft: { label: "Draft", tone: "off" },
  ready: { label: "Ready to send", tone: "wait" },
  submitted: { label: "Sent", tone: "" },
  accepted: { label: "With the insurer", tone: "" },
  rejected: { label: "Rejected", tone: "bad" },
  paid: { label: "Paid", tone: "ok" },
  partial: { label: "Partly paid", tone: "bad" },
  denied: { label: "Denied", tone: "bad" },
  appealed: { label: "Appealed", tone: "wait" },
  closed: { label: "Closed", tone: "off" },
  void: { label: "Void", tone: "off" },
};

/** Claim adjustment reason codes (CARC), in plain words with what to do next. */
const CARC: Record<string, string> = {
  "1": "Deductible: the patient pays this part",
  "2": "Coinsurance: the patient's share",
  "3": "Copay: the patient's share",
  "16": "Missing or wrong information on the claim. Fix it and send it again",
  "18": "Duplicate of a claim the insurer already has",
  "22": "Another insurer may be primary. Check coordination of benefits",
  "27": "Coverage had ended by the date of service",
  "29": "Sent after the filing deadline",
  "45": "Above the contracted rate: written off, not billed to the patient",
  "50": "Not medically necessary, per the insurer. Appeal with the note if you disagree",
  "96": "Not covered",
  "97": "Paid as part of another service on the claim",
  "109": "Not covered by this insurer. Bill the right one",
  "151": "More of this service than the insurer allows",
  "197": "Needed prior authorization",
  "204": "Not a covered benefit of the patient's plan",
  "242": "Not from an in-network provider",
  "253": "Sequestration: a federal cut to Medicare payments",
};

export function carc(code: string): string {
  const n = code.replace(/^[A-Z]{2}-?/, "");
  return CARC[n] ?? `Reason ${n}`;
}

/** The same, to follow a comma: first letter lower case, the rest as written. */
export const carcAfter = (code: string) => {
  const t = carc(code);
  return t[0].toLowerCase() + t.slice(1);
};

export const GROUP: Record<string, string> = { CO: "Write-off", PR: "Patient", OA: "Other", PI: "Payer" };

export const POS: Record<string, string> = { "11": "Office", "10": "Telehealth, patient at home", "02": "Telehealth, patient elsewhere", "12": "Patient's home", "20": "Urgent care" };
