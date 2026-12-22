import "server-only";

/**
 * Stedi, the clearinghouse: real-time eligibility (270/271), claims
 * (837P, sent as the X12 StatXD already builds), real-time claim status
 * (276/277), and the insurers' payment files (835) as they come in.
 */
export const stediReady = () => Boolean(process.env.STEDI_API_KEY);
const HEALTH = "https://healthcare.us.stedi.com/2024-04-01";
const CORE = "https://core.us.stedi.com/2023-08-01";

export class StediError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(url: string, body?: unknown, fetcher: typeof fetch = fetch, extra: Record<string, string> = {}): Promise<T> {
  const key = process.env.STEDI_API_KEY;
  if (!key) throw new Error("The clearinghouse isn't switched on: STEDI_API_KEY isn't set on the server.");
  const r = await fetcher(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: key, "content-type": "application/json", ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await r.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* an X12 document */
  }
  if (!r.ok) {
    const d = (data ?? {}) as { message?: string; errors?: { description?: string; followupAction?: string; code?: string }[] };
    throw new StediError(d.errors?.map((e) => e.description).filter(Boolean).join(" ") || d.message || `The clearinghouse said no (${r.status}).`, r.status);
  }
  return data as T;
}

const ymd = (iso: string | null | undefined) => (iso ?? "").slice(0, 10).replace(/-/g, "");

/** "Mendoza, Rosa" or "Rosa Mendoza" → first and last, for a subscriber. */
export function splitName(full: string) {
  const t = full.trim();
  if (t.includes(",")) {
    const [last, first] = t.split(",").map((s) => s.trim());
    return { firstName: first ?? "", lastName: last ?? "" };
  }
  const parts = t.split(/\s+/);
  return { firstName: parts.slice(0, -1).join(" ") || parts[0] || "", lastName: parts.length > 1 ? parts[parts.length - 1] : "" };
}

/* ─────────────── eligibility ─────────────── */

export type EligibilityAsk = {
  payerId: string;
  practice: { name: string; npi: string };
  subscriber: { memberId: string; firstName: string; lastName: string; dob: string | null };
};

type Benefit = {
  code?: string;
  name?: string;
  serviceTypeCodes?: string[];
  coverageLevelCode?: string;
  timeQualifierCode?: string;
  benefitAmount?: string;
  benefitPercent?: string;
  inPlanNetworkIndicatorCode?: string;
};
export type EligibilityReply = {
  planStatus?: { statusCode?: string; status?: string; planDetails?: string }[];
  benefitsInformation?: Benefit[];
  planInformation?: { groupDescription?: string; planDescription?: string };
  payer?: { name?: string };
  errors?: { code?: string; description?: string; followupAction?: string }[];
};

export const checkEligibility = (a: EligibilityAsk, fetcher?: typeof fetch) =>
  call<EligibilityReply>(
    `${HEALTH}/change/medicalnetwork/eligibility/v3`,
    {
      tradingPartnerServiceId: a.payerId,
      provider: { organizationName: a.practice.name, npi: a.practice.npi },
      subscriber: { memberId: a.subscriber.memberId, firstName: a.subscriber.firstName, lastName: a.subscriber.lastName, ...(a.subscriber.dob ? { dateOfBirth: ymd(a.subscriber.dob) } : {}) },
      encounter: { serviceTypeCodes: ["30"] },
    },
    fetcher,
  );

/**
 * What the front desk needs from a 271: covered or not, the office-visit copay,
 * coinsurance, and the individual in-network deductible and how much is met.
 */
export function readEligibility(r: EligibilityReply) {
  if (r.errors?.length) {
    return { status: "unknown" as const, note: r.errors.map((e) => [e.description, e.followupAction].filter(Boolean).join(". ")).join(" ") || "The insurer couldn't answer." };
  }
  const b = r.benefitsInformation ?? [];
  const inNet = (x: Benefit) => !x.inPlanNetworkIndicatorCode || x.inPlanNetworkIndicatorCode === "Y" || x.inPlanNetworkIndicatorCode === "W";
  const has = (x: Benefit, st: string) => (x.serviceTypeCodes ?? []).includes(st);
  const active = b.some((x) => x.code === "1") || (r.planStatus ?? []).some((p) => p.statusCode === "1");
  const inactive = !active && (b.some((x) => x.code === "6") || (r.planStatus ?? []).some((p) => p.statusCode === "6"));
  const money = (x?: Benefit) => (x?.benefitAmount != null && x.benefitAmount !== "" ? Number(x.benefitAmount) : null);
  const copay = money(b.find((x) => x.code === "B" && inNet(x) && has(x, "98")) ?? b.find((x) => x.code === "B" && inNet(x)));
  const coins = b.find((x) => x.code === "A" && inNet(x) && (has(x, "98") || has(x, "30"))) ?? b.find((x) => x.code === "A" && inNet(x));
  const ind = (x: Benefit) => !x.coverageLevelCode || x.coverageLevelCode === "IND";
  const deductible = money(b.find((x) => x.code === "C" && inNet(x) && ind(x) && (x.timeQualifierCode === "23" || x.timeQualifierCode === "22")));
  const left = money(b.find((x) => x.code === "C" && inNet(x) && ind(x) && x.timeQualifierCode === "29"));
  const plan = r.planInformation?.planDescription || r.planStatus?.[0]?.planDetails || r.planInformation?.groupDescription || "";
  return {
    status: active ? ("active" as const) : inactive ? ("inactive" as const) : ("unknown" as const),
    copay,
    coinsurance: coins?.benefitPercent != null ? Math.round(Number(coins.benefitPercent) * 10000) / 100 : null,
    deductible,
    deductible_met: deductible != null && left != null ? Math.max(0, Math.round((deductible - left) * 100) / 100) : null,
    note: [plan, r.payer?.name].filter(Boolean).join(", ").slice(0, 200),
  };
}

/* ─────────────── claims ─────────────── */

export type ClaimSent = {
  status?: string;
  controlNumber?: string;
  claimReference?: { correlationId?: string; patientControlNumber?: string; rhClaimNumber?: string };
  // The clearinghouse's first acknowledgment (a 277CA): whether the claim passed its edits.
  x12?: string;
};

/**
 * One claim, as the 837 StatXD builds. Stedi writes its own envelope and routes by the payer ID in
 * loop 2010BB. The key makes a retry after a timeout safe: the same claim isn't sent twice.
 */
export const submitClaimX12 = (x12: string, idempotencyKey: string, fetcher?: typeof fetch) =>
  call<ClaimSent>(`${HEALTH}/change/medicalnetwork/professionalclaims/v3/raw-x12-submission`, { x12 }, fetcher, { "idempotency-key": idempotencyKey });

/** Reads the 277CA that comes back with a sent claim: turned away (A3, A4, A6, A7, A8) or taken. */
export function readAck(x12: string | undefined) {
  const raw = (x12 ?? "").trim();
  if (!raw) return { ok: true, message: "" };
  const el = raw.startsWith("ISA") ? raw[3] : "*";
  const seg = raw.startsWith("ISA") && raw.length > 105 && !/[A-Za-z0-9 ]/.test(raw[105]) ? raw[105] : "~";
  const comp = raw.startsWith("ISA") ? raw.split(el)[16]?.[0] || ":" : ":";
  const bad: string[] = [];
  for (const line of raw.split(seg).map((x) => x.trim())) {
    if (!line.startsWith(`STC${el}`)) continue;
    const f = line.split(el);
    const cat = (f[1] ?? "").split(comp)[0].toUpperCase();
    if (["A3", "A4", "A6", "A7", "A8"].includes(cat)) bad.push([f[1], f[12]].filter(Boolean).join(" "));
  }
  return bad.length ? { ok: false, message: `Turned away: ${bad.join("; ")}`.slice(0, 400) } : { ok: true, message: "" };
}

export type StatusAsk = {
  payerId: string;
  practice: { name: string; npi: string };
  subscriber: { memberId: string; firstName: string; lastName: string; dob: string | null };
  serviceDate: string;
  payerClaimNumber?: string;
};

export type StatusReply = {
  claims?: {
    claimStatus?: {
      statusCategoryCode?: string;
      statusCategoryCodeValue?: string;
      statusCode?: string;
      statusCodeValue?: string;
      tradingPartnerClaimNumber?: string;
      claimPaymentAmount?: string;
      paidDate?: string;
    };
  }[];
  errors?: { description?: string }[];
};

export const claimStatus = (a: StatusAsk, fetcher?: typeof fetch) =>
  call<StatusReply>(
    `${HEALTH}/change/medicalnetwork/claimstatus/v2`,
    {
      tradingPartnerServiceId: a.payerId,
      providers: [{ organizationName: a.practice.name, npi: a.practice.npi, providerType: "BillingProvider" }],
      subscriber: { memberId: a.subscriber.memberId, firstName: a.subscriber.firstName, lastName: a.subscriber.lastName, ...(a.subscriber.dob ? { dateOfBirth: ymd(a.subscriber.dob) } : {}) },
      encounter: { beginningDateOfService: ymd(a.serviceDate), endDateOfService: ymd(a.serviceDate), ...(a.payerClaimNumber ? { tradingPartnerClaimNumber: a.payerClaimNumber } : {}) },
    },
    fetcher,
  );

/** The first answer about the claim, in the words the claim page shows. */
export function readStatus(r: StatusReply) {
  const s = r.claims?.[0]?.claimStatus;
  if (!s) return { category: "E0", code: "", text: r.errors?.map((e) => e.description).filter(Boolean).join(" ") || "The insurer had nothing on it.", payerClaimNumber: "" };
  return {
    category: s.statusCategoryCode ?? "",
    code: s.statusCode ?? "",
    text: [s.statusCategoryCodeValue, s.statusCodeValue].filter(Boolean).join(". ") + (s.claimPaymentAmount ? `. Paid $${s.claimPaymentAmount}${s.paidDate ? ` on ${s.paidDate}` : ""}` : ""),
    payerClaimNumber: s.tradingPartnerClaimNumber ?? "",
  };
}

/* ─────────────── what comes back: the insurers' payment files ─────────────── */

type Polled = { items?: { transactionId: string; direction?: string; x12?: { metadata?: { transaction?: { transactionSetIdentifier?: string } } }; processedAt?: string }[]; nextPageToken?: string };

export async function pollInbound(since: string, pageToken: string | null, fetcher?: typeof fetch) {
  const q = new URLSearchParams(pageToken ? { pageToken } : { startDateTime: since });
  const r = await call<Polled>(`${CORE}/polling/transactions?${q}`, undefined, fetcher);
  const eras = (r.items ?? []).filter((t) => (t.direction ?? "INBOUND") === "INBOUND" && t.x12?.metadata?.transaction?.transactionSetIdentifier === "835");
  return { eras: eras.map((t) => t.transactionId), next: r.nextPageToken ?? null, count: r.items?.length ?? 0 };
}

/** The 835 as the insurer sent it, so the same reader that posts uploaded files posts it. */
export const inboundX12 = (transactionId: string, fetcher?: typeof fetch) => call<string>(`${CORE}/transactions/${transactionId}/input`, undefined, fetcher);
