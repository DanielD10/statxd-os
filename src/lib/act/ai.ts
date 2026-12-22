"use server";

import { unstable_rethrow } from "next/navigation";
import { explain, must, type Result } from "@/lib/actions";
import { claude, textOf, type Block } from "@/lib/aide/claude";
import { aiGate } from "@/lib/aide/gate";
import { agreements, aiAllowed, phiAllowed } from "@/lib/baa";
import type { Json } from "@/lib/database.types";
import { speechReady } from "@/lib/deepgram";
import { carc } from "@/lib/claims/words";
import { CARD_SYSTEM, matchPayer, parseCard, parseReceipt, receiptSystem, type CardRead, type ReceiptRead } from "@/lib/photo-read";
import { parseDraft, sampleVisit, scribeInput, scribeSystem, type ScribeContext } from "@/lib/scribe";
import { run } from "@/lib/act/run";
import { loadWorkspace } from "@/lib/workspace";

/* ═══════════════════════ the scribe ═══════════════════════ */

const PROVIDERS = ["owner", "provider"] as const;

/** A new recording for a visit. The browser sends its parts to /w/<slug>/scribe as it goes. */
export async function scribeStart(slug: string, encounterId: string, consent: boolean): Promise<{ id?: string; error?: string }> {
  try {
    const ctx = await loadWorkspace(slug);
    const { supabase, ws, role } = ctx;
    if (!(PROVIDERS as readonly string[]).includes(role)) return { error: "Only providers record visits." };
    if (!consent) return { error: "Confirm the patient agreed to being recorded." };
    if (!speechReady()) return { error: "Recording isn't switched on yet: add DEEPGRAM_API_KEY on the server." };
    const a = await agreements(supabase);
    if (!phiAllowed(ws, a.speech)) return { error: "Recording waits for StatXD's speech-to-text agreement (BAA) with Deepgram." };
    if (!aiAllowed(ws, a)) return { error: "The scribe waits for StatXD's AI agreement (BAA) before it drafts notes from real visits." };
    if (!(await supabase.rpc("aide_take", { p_ws: ws.id })).data) return { error: "AIDE has hit today's limit for this business. It resets tomorrow." };
    const { data, error } = await supabase.rpc("scribe_start", { p_encounter: encounterId, p_consent: true });
    if (error) return { error: explain(error) };
    return { id: data as string };
  } catch (e) {
    unstable_rethrow(e);
    return { error: explain(e) };
  }
}

async function draft(ctx: Awaited<ReturnType<typeof loadWorkspace>>, sessionId: string) {
  const { supabase } = ctx;
  const { data, error } = await supabase.rpc("scribe_context", { p_session: sessionId });
  if (error) throw error;
  const c = data as unknown as ScribeContext;
  if (c.encounter_status !== "open") throw new Error("This visit's note is already signed.");
  if (!c.transcript.trim()) throw new Error("Nothing was heard in the recording. Check the microphone and record again.");
  await aiGate(ctx);
  const reply = await claude()({ system: scribeSystem(c.patient.lang), messages: [{ role: "user", content: scribeInput(c) }], max_tokens: 2500, timeout: 100_000 });
  const d = parseDraft(textOf(reply.content));
  if (!d) throw new Error("AIDE's draft didn't come back right. Draft it again.");
  must(await supabase.rpc("scribe_draft_save", { p_session: sessionId, p_draft: d as unknown as Json }));
  return d.check.length ? `Draft ready, with ${d.check.length === 1 ? "one thing" : `${d.check.length} things`} to check before you sign.` : "Draft ready. Read it over before it goes in the note.";
}

/** The note, drafted from what was heard. */
export async function scribeDraft(slug: string, sessionId: string): Promise<Result> {
  return run(slug, (ctx) => draft(ctx, sessionId), [...PROVIDERS]);
}

/** The demo's way to try the scribe without a microphone: a scripted visit that fits the visit's reason. */
export async function scribeSample(slug: string, encounterId: string, reason: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const { supabase, ws } = ctx;
      if (!ws.is_demo) throw new Error("Sample visits are for the demo.");
      const { data: id, error } = await supabase.rpc("scribe_start", { p_encounter: encounterId, p_sample: true });
      if (error) throw error;
      const parts = sampleVisit(reason);
      for (const [i, body] of parts.entries()) must(await supabase.rpc("scribe_part", { p_session: id as string, p_seq: i, p_body: body, p_seconds: 75 + 20 * i }));
      return draft(ctx, id as string);
    },
    [...PROVIDERS],
  );
}

export async function scribeDiscard(slug: string, sessionId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("scribe_discard", { p_session: sessionId }));
      return "Recording and draft deleted.";
    },
    [...PROVIDERS],
  );
}

/* ═══════════════════════ photos into forms ═══════════════════════ */

const JPEG = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const PNG = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

async function images(fd: FormData, field: string, max: number): Promise<Block[]> {
  const files = fd.getAll(field).filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) throw new Error("Take or choose a photo first.");
  if (files.length > max) throw new Error(`Send at most ${max} photos.`);
  const out: Block[] = [];
  for (const f of files) {
    if (f.size > 3_500_000) throw new Error("That photo is too big. Try again; the page shrinks it first.");
    const bytes = new Uint8Array(await f.arrayBuffer());
    const type = JPEG(bytes) ? "image/jpeg" : PNG(bytes) ? "image/png" : null;
    if (!type) throw new Error("That isn't a photo this page can read. Use a JPEG or PNG.");
    out.push({ type: "image", source: { type: "base64", media_type: type, data: Buffer.from(bytes).toString("base64") } });
  }
  return out;
}

export type CardAnswer = { ok?: string; error?: string; card?: CardRead; payerId?: string | null; otherName?: boolean };

/** The insurance card, read off a photo of its front (and back), for the front desk to check before saving. */
export async function readCard(slug: string, contactId: string, fd: FormData): Promise<CardAnswer> {
  try {
    const ctx = await loadWorkspace(slug);
    const { supabase, ws, role } = ctx;
    if (ws.industry !== "clinic" || !["owner", "provider", "front_desk", "billing"].includes(role)) return { error: "Your role can't do that here." };
    const pics = await images(fd, "card", 2);
    await aiGate(ctx);
    const reply = await claude()({
      system: CARD_SYSTEM,
      messages: [{ role: "user", content: [...pics, { type: "text", text: pics.length > 1 ? "The front and back of one card." : "One side of the card." }] }],
      max_tokens: 700,
    });
    const card = parseCard(textOf(reply.content));
    if (!card) return { error: "AIDE couldn't read a card in that photo. Try again in better light, with the whole card in the frame." };
    const [{ data: payers }, { data: person }] = await Promise.all([
      supabase.from("payers").select("id, name").eq("workspace_id", ws.id).eq("active", true),
      supabase.from("contacts").select("first_name, last_name").eq("id", contactId).eq("workspace_id", ws.id).maybeSingle(),
    ]);
    const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1));
    const mine = words(`${person?.first_name ?? ""} ${person?.last_name ?? ""}`);
    const onCard = words(card.subscriber_name);
    const otherName = Boolean(card.subscriber_name) && mine.size > 0 && ![...mine].some((w) => onCard.has(w));
    return { ok: "Read from the card. Check each box against it before you save.", card, payerId: matchPayer(card.payer, payers ?? []), otherName };
  } catch (e) {
    unstable_rethrow(e);
    return { error: explain(e) };
  }
}

export type ReceiptAnswer = { ok?: string; error?: string; receipt?: ReceiptRead; accountId?: string | null };

/** A receipt, read off a photo into the expense form. */
export async function readReceipt(slug: string, fd: FormData): Promise<ReceiptAnswer> {
  try {
    const ctx = await loadWorkspace(slug);
    const { supabase, ws, role, today } = ctx;
    if (!["owner", "manager", "billing"].includes(role)) return { error: "Your role can't do that here." };
    const pics = await images(fd, "receipt", 1);
    const { data: accounts } = await supabase.from("ledger_accounts").select("id, name").eq("workspace_id", ws.id).eq("active", true).eq("type", "expense");
    const list = accounts ?? [];
    await aiGate(ctx);
    const reply = await claude()({
      system: receiptSystem(
        list.map((a) => a.name),
        today,
      ),
      messages: [{ role: "user", content: [...pics, { type: "text", text: "Read this receipt." }] }],
      max_tokens: 500,
    });
    const receipt = parseReceipt(
      textOf(reply.content),
      list.map((a) => a.name),
    );
    if (!receipt) return { error: "AIDE couldn't read a receipt in that photo. Try again with the whole receipt flat and in focus." };
    return { ok: "Read from the receipt. Check it before you record it.", receipt, accountId: list.find((a) => a.name === receipt.category)?.id ?? null };
  } catch (e) {
    unstable_rethrow(e);
    return { error: explain(e) };
  }
}

/* ═══════════════════════ claims: a second look, and the appeal letter ═══════════════════════ */

type ClaimFacts = {
  id: string;
  status: string;
  service_date: string;
  place_of_service: string;
  diagnoses: string[];
  denial: string;
  notes: string;
  encounter_id: string | null;
  issues: { level: string; message: string }[];
  payer: { name: string; kind: string } | null;
  policy: { member_id: string; group_no: string } | null;
  patient: { name: string; dob: string | null };
  provider: { name: string; npi: string | null } | null;
  practice: { legal_name?: string; npi?: string | null } | null;
  payer_claim_number: string;
  charge: number;
  paid: number;
  lines: { line_no: number; code: string; modifiers: string[]; pointers: number[]; units: number; charge: number; paid: number; adjustments: { group: string; reason: string; amount: number }[] }[];
};

async function claimFacts(ctx: Awaited<ReturnType<typeof loadWorkspace>>, claimId: string) {
  const { supabase } = ctx;
  const { data, error } = await supabase.rpc("claim_view", { p_claim: claimId });
  if (error || !data) throw new Error("That claim wasn't found.");
  const c = data as unknown as ClaimFacts;
  let note = "";
  if (c.encounter_id) {
    const { data: cc } = await supabase.rpc("coding_context", { p_encounter: c.encounter_id });
    const n = (cc as { note?: Record<string, string | null> } | null)?.note;
    if (n) note = ["subjective", "objective", "assessment", "plan"].map((k) => (n[k] ? `${k}: ${n[k]}` : "")).filter(Boolean).join("\n");
  }
  const lines = c.lines
    .map(
      (l) =>
        `Line ${l.line_no}: ${l.code}${l.modifiers.length ? `-${l.modifiers.join("-")}` : ""}, ${l.units} unit${Number(l.units) === 1 ? "" : "s"}, $${l.charge}, diagnosis pointers ${l.pointers.join(",")}` +
        (l.adjustments.length ? `; adjusted: ${l.adjustments.map((a) => `${a.group}-${a.reason} (${carc(a.reason)}) $${a.amount}`).join("; ")}` : ""),
    )
    .join("\n");
  const facts = [
    `Insurer: ${c.payer ? `${c.payer.name} (${c.payer.kind})` : "none"}. Service date ${c.service_date}, place of service ${c.place_of_service}. Status: ${c.status}.`,
    `Diagnoses in order: ${c.diagnoses.map((d, i) => `${i + 1} ${d}`).join(", ") || "none"}.`,
    lines,
    c.denial ? `What the insurer said: ${c.denial}` : "",
    c.issues.length ? `StatXD's own checks found: ${c.issues.map((i) => `${i.level}: ${i.message}`).join("; ")}` : "",
    note ? `The signed visit note:\n${note}` : "No signed note was found for this visit.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { c, facts };
}

export type Finding = { level: "fix" | "risk" | "fine"; message: string };

const REVIEW_SYSTEM = `You're a certified medical coder taking a second look at one professional claim (CMS-1500) before it goes to the insurer, or after a denial. Find what would get it denied or underpaid: codes the note doesn't support, missing or wrong modifiers (like 25 on an E/M billed with a procedure the same day), diagnosis pointers that don't support the line, a diagnosis coded less specifically than the note allows, units, place of service, and anything the insurer's denial points to. Use current CPT, HCPCS and ICD-10-CM rules. Don't repeat what StatXD's own checks already found unless you add to it. Never suggest coding more than the note supports.

Reply with JSON only, nothing before or after it, at most six findings, most important first:
{"findings": [{"level": "fix" | "risk" | "fine", "message": "one or two plain sentences: what's wrong, where, and what to change"}]}
Use "fix" for something that will very likely be denied, "risk" for something worth checking, and one "fine" finding saying so if nothing stands out.`;

/** AIDE's second look at a claim: what a coder would catch before the insurer does. */
export async function reviewClaim(slug: string, claimId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const { supabase, ws, myName, user } = ctx;
      if (ws.industry !== "clinic") throw new Error("Claims are for clinics.");
      const { facts } = await claimFacts(ctx, claimId);
      await aiGate(ctx);
      const reply = await claude()({ system: REVIEW_SYSTEM, messages: [{ role: "user", content: facts }], max_tokens: 900, timeout: 90_000 });
      const raw = textOf(reply.content);
      let findings: Finding[] = [];
      try {
        const p = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { findings?: unknown };
        findings = (Array.isArray(p.findings) ? p.findings : [])
          .map((f) => f as Record<string, unknown>)
          .map((f) => ({ level: (["fix", "risk", "fine"].includes(String(f.level)) ? f.level : "risk") as Finding["level"], message: String(f.message ?? "").trim().slice(0, 400) }))
          .filter((f) => f.message)
          .slice(0, 6);
      } catch {
        findings = [];
      }
      if (!findings.length) throw new Error("AIDE's review didn't come back right. Ask again.");
      must(await supabase.rpc("claim_ai_save", { p_claim: claimId, p_review: { at: new Date().toISOString(), by: myName || user.email, findings } as unknown as Json }));
      const fixes = findings.filter((f) => f.level === "fix").length;
      return fixes ? `AIDE found ${fixes === 1 ? "one thing" : `${fixes} things`} to fix.` : findings.some((f) => f.level === "risk") ? "AIDE found a few things worth checking." : "AIDE didn't find anything to fix.";
    },
    ["owner", "manager", "billing"],
  );
}

const APPEAL_SYSTEM = `You write first-level appeal letters for medical claims a US insurer denied or underpaid, for a practice's billing team to review and send. Write the letter body only: no letterhead, no date, no address block, no placeholders in brackets. Start with "To the appeals department:" and end with "Sincerely," and nothing after it (the person sending it signs).

The letter: identifies the claim (patient, member ID, date of service, claim number, amount), says plainly what was denied and why the insurer said so, then explains with facts from the visit note why the service was medically necessary and correctly coded, cites the codes, and asks for reprocessing and payment. If the denial was for something the practice can fix (a missing modifier, a wrong ID), say the claim has been corrected and ask that the corrected claim be processed. Firm, polite and short: under 350 words. Use only facts you're given; never invent clinical details, policy numbers or dates.`;

/** A first appeal, drafted from the denial and the note, kept on the claim to edit, print and send. */
export async function draftAppeal(slug: string, claimId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const { supabase, ws } = ctx;
      if (ws.industry !== "clinic") throw new Error("Claims are for clinics.");
      const { c, facts } = await claimFacts(ctx, claimId);
      if (!["denied", "partial", "appealed"].includes(c.status)) throw new Error("Appeals are for denied or underpaid claims.");
      await aiGate(ctx);
      const who = [
        `Patient: ${c.patient.name}${c.patient.dob ? `, born ${c.patient.dob}` : ""}. Member ID ${c.policy?.member_id || "not on file"}${c.policy?.group_no ? `, group ${c.policy.group_no}` : ""}.`,
        `Insurer's claim number: ${c.payer_claim_number || "not given"}. Billed $${c.charge}, paid $${c.paid}.`,
        `Rendering provider: ${c.provider?.name ?? "not on file"}${c.provider?.npi ? `, NPI ${c.provider.npi}` : ""}. Practice: ${c.practice?.legal_name || ws.name}${c.practice?.npi ? `, group NPI ${c.practice.npi}` : ""}.`,
      ].join("\n");
      const reply = await claude()({ system: APPEAL_SYSTEM, messages: [{ role: "user", content: `${who}\n\n${facts}` }], max_tokens: 1400, timeout: 90_000 });
      const letter = textOf(reply.content).trim();
      if (letter.length < 200) throw new Error("AIDE's letter didn't come back right. Draft it again.");
      must(await supabase.rpc("claim_ai_save", { p_claim: claimId, p_appeal: letter }));
      return "Appeal letter drafted. Read it over, change what you need, then print it.";
    },
    ["owner", "manager", "billing"],
  );
}

export async function saveAppeal(slug: string, claimId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const letter = String(fd.get("letter") ?? "").trim();
      must(await supabase.rpc("claim_ai_save", { p_claim: claimId, p_appeal: letter }));
      return letter ? "Letter saved." : "Letter cleared.";
    },
    ["owner", "manager", "billing"],
  );
}
