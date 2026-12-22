"use server";

import { must, text, type Result } from "@/lib/actions";
import { agreements, phiAllowed } from "@/lib/baa";
import { parse835 } from "@/lib/claims/x12";
import { makeRoom, roomToken, roomUrl, dailyReady } from "@/lib/daily";
import type { Json } from "@/lib/database.types";
import { money, shortDate, time } from "@/lib/format";
import { siteUrl } from "@/lib/site";
import { canText, personFor, textPerson } from "@/lib/text-person";
import { COMMON_TESTS, parseOru } from "@/lib/labs";
import { ssoUrl, type ErxPatient } from "@/lib/dosespot";
import { canSeal, seal, unseal } from "@/lib/payroll/crypto";
import { checkEligibility, claimStatus, inboundX12, pollInbound, readEligibility, readStatus, splitName, stediReady } from "@/lib/stedi";
import type { Ctx } from "@/lib/workspace";
import { run } from "./run";

const CHART = ["owner", "provider", "front_desk", "billing"] as const;
const BILLING = ["owner", "manager", "billing"] as const;
const CLINICAL = ["owner", "provider"] as const;

async function clearinghouse(ctx: Ctx) {
  if (ctx.ws.is_demo) return "demo" as const;
  if (!stediReady()) throw new Error("This switches on once StatXD connects its clearinghouse, Stedi.");
  if (!phiAllowed(ctx.ws, (await agreements(ctx.supabase)).clearinghouse)) throw new Error("Patient information goes to the clearinghouse once StatXD's agreement with Stedi is signed.");
  return "live" as const;
}

/* ─────────────── coverage, before the visit ─────────────── */

/** Asks the insurer, in real time, whether the patient is covered and what they'll owe. */
export async function checkCoverage(slug: string, contactId: string, policyId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const mode = await clearinghouse(ctx);
      const { supabase } = ctx;
      const pol = must(await supabase.rpc("eligibility_ask", { p_policy: policyId })) as unknown as {
        contact_id: string;
        active: boolean;
        member_id: string;
        relationship: string;
        subscriber_name: string;
        subscriber_dob: string | null;
        payer_code: string | null;
        payer_name: string;
        patient: { first_name: string; last_name: string; dob: string | null };
        practice: { name: string; npi: string | null } | null;
      };
      if (pol.contact_id !== contactId) throw new Error("That insurance isn't on this chart.");
      let r: ReturnType<typeof readEligibility>;
      if (mode === "demo") {
        r = { status: "active", copay: 25, coinsurance: 20, deductible: 1500, deductible_met: 420, note: `${pol.payer_name} PPO (demo answer)` };
      } else {
        if (!pol.payer_code) throw new Error("Add the insurer's payer ID under Claims, Setup, so the clearinghouse knows where to ask.");
        if (!pol.practice?.npi || !pol.practice.name) throw new Error("Add the practice's legal name and NPI under Claims, Setup.");
        if (!pol.member_id) throw new Error("Add the member ID from their card first.");
        const self = pol.relationship === "self" || !pol.subscriber_name;
        const who = self ? { firstName: pol.patient.first_name, lastName: pol.patient.last_name } : splitName(pol.subscriber_name);
        const reply = await checkEligibility({
          payerId: pol.payer_code,
          practice: { name: pol.practice.name, npi: pol.practice.npi },
          subscriber: { memberId: pol.member_id, ...who, dob: self ? pol.patient.dob : pol.subscriber_dob },
        });
        r = readEligibility(reply);
      }
      const data: Record<string, Json> = { policy_id: policyId, status: r.status, note: r.note || "" };
      if ("copay" in r && r.copay != null) data.copay = String(r.copay);
      if ("coinsurance" in r && r.coinsurance != null) data.coinsurance = String(r.coinsurance);
      if ("deductible" in r && r.deductible != null) data.deductible = String(r.deductible);
      if ("deductible_met" in r && r.deductible_met != null) data.deductible_met = String(r.deductible_met);
      must(await supabase.rpc("chart_action", { p_contact: contactId, p_kind: "eligibility", p_data: data }));
      if (r.status === "unknown") return { error: `The insurer didn't confirm coverage. ${r.note}`.trim(), at: Date.now() };
      if (r.status === "inactive") return { error: "The insurer says this coverage isn't active. Ask for a new card, or bill them as self-pay.", at: Date.now() };
      const parts = [
        "copay" in r && r.copay != null ? `${money(r.copay)} copay` : null,
        "coinsurance" in r && r.coinsurance != null ? `${r.coinsurance}% coinsurance` : null,
        "deductible" in r && r.deductible != null ? `${money(r.deductible_met ?? 0)} of the ${money(r.deductible)} deductible met` : null,
      ].filter(Boolean);
      return `Covered${parts.length ? `: ${parts.join(", ")}` : ""}.`;
    },
    [...CHART],
  );
}

/* ─────────────── claims at the insurer ─────────────── */

type ClaimView = {
  id: string;
  status: string;
  service_date: string;
  payer_claim_number: string;
  patient: { name: string; dob: string | null };
  payer: { name: string; payer_code: string } | null;
  policy: { member_id: string; relationship: string; subscriber_name: string; subscriber_dob: string | null } | null;
  practice: { legal_name: string; npi: string | null } | null;
};

/** Asks the insurer where a claim stands (a 276), and notes the answer on the claim. */
export async function askInsurer(slug: string, claimId: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const mode = await clearinghouse(ctx);
      const c = must(await ctx.supabase.rpc("claim_view", { p_claim: claimId })) as unknown as ClaimView;
      let answer: { category: string; code: string; text: string; payerClaimNumber: string };
      if (mode === "demo") {
        answer =
          c.status === "paid" || c.status === "partial"
            ? { category: "F1", code: "65", text: "Finalized, payment issued (demo answer)", payerClaimNumber: c.payer_claim_number }
            : c.status === "denied"
              ? { category: "F2", code: "88", text: "Finalized, denied (demo answer)", payerClaimNumber: c.payer_claim_number }
              : { category: "A2", code: "20", text: "Accepted for processing (demo answer)", payerClaimNumber: c.payer_claim_number || `DEMO${c.id.slice(0, 8).toUpperCase()}` };
      } else {
        if (!c.payer?.payer_code) throw new Error("Add the insurer's payer ID under Claims, Setup.");
        if (!c.practice?.npi) throw new Error("Add the practice's NPI under Claims, Setup.");
        if (!c.policy?.member_id) throw new Error("The claim's insurance has no member ID.");
        const self = c.policy.relationship === "self" || !c.policy.subscriber_name;
        const reply = await claimStatus({
          payerId: c.payer.payer_code,
          practice: { name: c.practice.legal_name, npi: c.practice.npi },
          subscriber: { memberId: c.policy.member_id, ...(self ? splitName(c.patient.name) : splitName(c.policy.subscriber_name)), dob: self ? c.patient.dob : c.policy.subscriber_dob },
          serviceDate: c.service_date,
          payerClaimNumber: c.payer_claim_number || undefined,
        });
        answer = readStatus(reply);
      }
      const words = must(await ctx.supabase.rpc("claim_status_note", { p_claim: claimId, p_category: answer.category, p_code: answer.code, p_text: answer.text, p_payer_claim_number: answer.payerClaimNumber }));
      return `${words}. ${answer.text}`.trim();
    },
    [...BILLING],
  );
}

/** Brings in the insurers' payment files waiting at the clearinghouse for this practice, and posts them. */
export async function fetchPayments(slug: string): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const mode = await clearinghouse(ctx);
      if (mode === "demo") return "In the demo, payments are posted from the sample payment file under Files.";
      const { data: bp } = await ctx.supabase.from("billing_profiles").select("npi, tin, clearinghouse").eq("workspace_id", ctx.ws.id).maybeSingle();
      if (bp?.clearinghouse !== "stedi") throw new Error("Switch the clearinghouse to Stedi under Claims, Setup, first.");
      const since = new Date(Date.now() - 14 * 86400_000).toISOString();
      let token: string | null = null;
      let posted = 0;
      let files = 0;
      for (let page = 0; page < 10; page++) {
        const r = await pollInbound(since, token);
        for (const id of r.eras) {
          const remit = parse835(await inboundX12(id));
          const ours = (bp.npi && remit.payee_npi === bp.npi) || (bp.tin && remit.payee_tin?.replace(/\D/g, "") === bp.tin.replace(/\D/g, ""));
          if (!ours || !remit.claims.length) continue;
          const done = must(await ctx.supabase.rpc("remit_post", { p_ws: ctx.ws.id, p_remit: { ...remit, source_id: id, file: "" } as unknown as Json })) as { posted: number; duplicate?: boolean };
          if (!done.duplicate) {
            files++;
            posted += done.posted;
          }
        }
        if (!r.count || !r.next) break;
        token = r.next;
      }
      return files ? `Posted ${posted} ${posted === 1 ? "claim" : "claims"} from ${files} payment ${files === 1 ? "file" : "files"}.` : "Nothing new from the insurers.";
    },
    [...BILLING],
  );
}

/* ─────────────── e-prescribing ─────────────── */

export async function connectErx(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const clinic = text(fd, "clinic_id");
      const key = text(fd, "clinic_key");
      if (!/^\d{1,12}$/.test(clinic)) throw new Error("Enter DoseSpot's clinic ID: numbers only.");
      if (key.length < 16) throw new Error("Paste the clinic key DoseSpot gave the practice.");
      if (!canSeal()) throw new Error("The clinic key can't be stored yet: the server's encryption key isn't set.");
      must(await supabase.rpc("erx_connect", { p_ws: ws.id, p_clinic: clinic, p_sealed_key: seal(key) }));
      return "Connected. Add each prescriber's DoseSpot number on the team page.";
    },
    ["owner"],
  );
}

export async function setPrescriber(slug: string, staffId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const id = text(fd, "dosespot_user_id");
      if (id && !/^\d{1,12}$/.test(id)) throw new Error("DoseSpot's prescriber number is numbers only.");
      must(await supabase.from("staff").update({ dosespot_user_id: id || null }).eq("id", staffId).eq("workspace_id", ws.id));
      return id ? "Saved. They can prescribe from any chart." : "Removed.";
    },
    ["owner", "manager"],
  );
}

/** Opens DoseSpot signed in as the provider, on this patient, where the prescription is written and sent. */
export async function prescribe(slug: string, contactId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      if (ws.is_demo) {
        return { ok: "In the demo, DoseSpot doesn't open. Connected, this button opens DoseSpot on this patient, already filled in: pick the drug, check interactions, and send it to their pharmacy.", at: Date.now() };
      }
      const d = must(await supabase.rpc("erx_open", { p_contact: contactId })) as unknown as { clinic_id: string; clinic_key_sealed: string; user_id: string; patient: ErxPatient };
      const url = ssoUrl({ clinicId: d.clinic_id, clinicKey: unseal(d.clinic_key_sealed), userId: d.user_id, patient: d.patient });
      return { ok: "DoseSpot is ready on this patient.", links: [{ label: "Open DoseSpot", url, open: true }], at: Date.now() };
    },
    [...CLINICAL],
  );
}

/* ─────────────── labs ─────────────── */

export async function orderLabs(slug: string, contactId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      const picked = fd.getAll("test").map(String);
      const tests = COMMON_TESTS.filter((t) => picked.includes(t.code));
      for (const name of text(fd, "other").split(/\n|,/).map((s) => s.trim()).filter(Boolean)) tests.push({ code: "", name: name.slice(0, 120) });
      if (!tests.length) throw new Error("Pick at least one test.");
      const id = must(
        await supabase.rpc("lab_order", {
          p_contact: contactId,
          p_data: {
            tests,
            lab: text(fd, "lab") || "In-house",
            priority: fd.get("stat") === "yes" ? "stat" : "routine",
            fasting: fd.get("fasting") === "yes",
            diagnoses: text(fd, "diagnoses").split(/[,\s]+/).filter(Boolean),
            notes: text(fd, "notes"),
          } as unknown as Json,
        }),
      );
      return { ok: `Ordered ${tests.length} ${tests.length === 1 ? "test" : "tests"}.`, links: [{ label: "Print the requisition", url: `${base}/labs/${id}`, open: true }], at: Date.now() };
    },
    [...CLINICAL],
  );
}

export async function labStep(slug: string, orderId: string, step: "collected" | "sent" | "cancelled", fd?: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("lab_step", { p_order: orderId, p_step: step, p_accession: fd ? text(fd, "accession") : "" }));
      return step === "collected" ? "Marked collected." : step === "sent" ? "Marked sent to the lab." : "Cancelled.";
    },
    ["owner", "provider", "front_desk"],
  );
}

/** Results typed in from the lab's report, one row per test. */
export async function addLabResults(slug: string, orderId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const names = fd.getAll("name").map(String);
      const rows = names
        .map((name, i) => ({
          name: name.trim(),
          value: String(fd.getAll("value")[i] ?? "").trim(),
          units: String(fd.getAll("units")[i] ?? "").trim(),
          ref_range: String(fd.getAll("ref_range")[i] ?? "").trim(),
          flag: String(fd.getAll("flag")[i] ?? "").trim(),
        }))
        .filter((r) => r.name && r.value);
      if (!rows.length) throw new Error("Enter at least one result with its value.");
      const n = must(await supabase.rpc("lab_results_add", { p_order: orderId, p_results: rows as unknown as Json }));
      return `Saved ${n} ${n === 1 ? "result" : "results"}. They're waiting on review.`;
    },
    [...CLINICAL],
  );
}

/** A lab's results file (HL7 ORU), matched to orders by StatXD's order number. */
export async function importLabFile(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const f = fd.get("file");
      let raw = text(fd, "text");
      if (f instanceof File && f.size) {
        if (f.size > 2_000_000) throw new Error("That file is over 2 MB.");
        raw = await f.text();
      }
      if (!raw) throw new Error("Choose the results file, or paste it.");
      const reports = parseOru(raw);
      const filed = new Set<string>();
      const unmatched: string[] = [];
      for (const r of reports) {
        const n = Number(r.placer);
        const id = Number.isInteger(n) && n > 0 ? (await supabase.rpc("lab_find", { p_ws: ws.id, p_number: n })).data : null;
        if (!id) {
          unmatched.push(r.placer || r.accession || "no order number");
          continue;
        }
        must(await supabase.rpc("lab_results_add", { p_order: id, p_results: r.results as unknown as Json }));
        filed.add(id);
      }
      const left = unmatched.length ? ` ${unmatched.length} didn't match an order here: ${unmatched.join(", ")}.` : "";
      return filed.size ? `Filed results for ${filed.size} ${filed.size === 1 ? "order" : "orders"}.${left}` : { error: `None of the results matched an order.${left}`, at: Date.now() };
    },
    [...CLINICAL],
  );
}

export async function reviewLab(slug: string, orderId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.rpc("lab_review", { p_order: orderId, p_note: text(fd, "note") }));
      return "Signed off.";
    },
    [...CLINICAL],
  );
}

/* ─────────────── video visits ─────────────── */

/** Opens the visit's room for the provider, making it the first time, and gives the patient's link. */
export async function startVideo(slug: string, appointmentId: string): Promise<Result> {
  return run(slug, async (ctx) => {
    const { supabase, ws, myName } = ctx;
    const { data: a } = await supabase.from("appointments").select("id, video, video_room, starts_at, ends_at, staff(name)").eq("id", appointmentId).eq("workspace_id", ws.id).single();
    if (!a?.video) throw new Error("That isn't a video visit.");
    const token = must(await supabase.rpc("video_link", { p_appt: appointmentId }));
    const patient = { label: "The patient's link", url: `${siteUrl()}/visit/${token}` };
    if (ws.is_demo || !dailyReady()) {
      return { ok: ws.is_demo ? "In the demo the room doesn't open, but this is the link the patient gets." : "Video visits switch on once StatXD connects its video service.", links: [patient], at: Date.now() };
    }
    if (!phiAllowed(ws, (await agreements(supabase)).video)) throw new Error("Video visits wait on StatXD's agreement with its video service.");
    let room = a.video_room;
    if (!room) {
      const made = await makeRoom(a.starts_at, a.ends_at);
      must(await supabase.rpc("video_room_set", { p_appt: appointmentId, p_room: made.name }));
      // Two people opening it at once: the first room saved is the visit's.
      const { data: again } = await supabase.from("appointments").select("video_room").eq("id", appointmentId).single();
      room = again?.video_room ?? made.name;
    }
    const t = await roomToken(room, a.staff?.name || myName || "Provider", true, a.ends_at);
    return { ok: "The room is ready. Join it, and send the patient their link if they don't have it.", links: [{ label: "Join as the provider", url: roomUrl(room, t), open: true }, patient], at: Date.now() };
  });
}

/** Texts the patient the link to their video visit. */
export async function textVideoLink(slug: string, appointmentId: string): Promise<Result> {
  return run(slug, async (ctx) => {
    const { supabase, ws } = ctx;
    const { data: a } = await supabase.from("appointments").select("contact_id, starts_at, video").eq("id", appointmentId).eq("workspace_id", ws.id).single();
    if (!a?.video || !a.contact_id) throw new Error("That isn't a video visit with a patient on it.");
    const c = await personFor(ctx, a.contact_id);
    canText(c);
    const url = `${siteUrl()}/visit/${must(await supabase.rpc("video_link", { p_appt: appointmentId }))}`;
    const at = `${shortDate(a.starts_at, ws.timezone)} ${time(a.starts_at, ws.timezone)}`;
    const body =
      c.lang === "es"
        ? `${ws.name}: hola ${c.first_name}, su consulta por video es el ${at}. Entre aquí desde 15 minutos antes: ${url}`
        : `${ws.name}: hi ${c.first_name}, your video visit is ${at}. Join here, from 15 minutes before: ${url}`;
    return (await textPerson(ctx, a.contact_id, c, body)).note;
  });
}
