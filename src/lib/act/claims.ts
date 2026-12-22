"use server";

import { done, maybe, must, text, type Result } from "@/lib/actions";
import type { Json } from "@/lib/database.types";
import { run } from "@/lib/act/run";
import { agreements, phiAllowed } from "@/lib/baa";
import { build837, parse835, type ExportData } from "@/lib/claims/x12";
import type { Role } from "@/lib/industry";
import { readAck, StediError, stediReady, submitClaimX12 } from "@/lib/stedi";
import type { Ctx } from "@/lib/workspace";

const BILLING: Role[] = ["owner", "manager", "billing"];

/** The claim form: up to 12 diagnoses and as many lines as were filled in. */
function claimData(fd: FormData): Record<string, Json> {
  const diagnoses: string[] = [];
  for (let i = 1; i <= 12; i++) {
    const d = text(fd, `dx_${i}`).toUpperCase().replace(/\s+/g, "");
    if (d) diagnoses.push(d);
  }
  const lines: Json[] = [];
  for (let i = 1; i <= 30; i++) {
    const code = text(fd, `code_${i}`).toUpperCase();
    if (!code) continue;
    const list = (k: string) =>
      text(fd, `${k}_${i}`)
        .split(/[\s,]+/)
        .filter(Boolean);
    lines.push({
      code,
      modifiers: list("mods").map((m) => m.toUpperCase()),
      pointers: list("ptr").map(Number).filter((n) => n >= 1 && n <= 12),
      units: text(fd, `units_${i}`) || "1",
      charge: text(fd, `charge_${i}`),
    });
  }
  return { diagnoses, lines, pos: text(fd, "pos"), provider_id: text(fd, "provider_id"), notes: text(fd, "notes") };
}

/** Make a claim from a coded visit, or change one that hasn't gone out. */
export async function saveClaim(slug: string, encounterId: string | null, claimId: string | null, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      const data = claimData(fd);
      if (encounterId) data.encounter_id = encounterId;
      // A new claim passes null; Postgres function arguments are always nullable.
      const id = must(await supabase.rpc("claim_save", { p_claim: claimId as string, p_data: data }));
      if (fd.get("intent") === "ready") {
        const { error } = await supabase.rpc("claim_action", { p_claim: id, p_kind: "ready" });
        if (error) return { error: `Saved as a draft. ${error.message}`, at: Date.now(), go: `${base}/claims/${id}` };
        return done("Saved and ready to send.", `${base}/claims/${id}`);
      }
      return done(claimId ? "Saved." : "Claim made. Check it, then mark it ready.", `${base}/claims/${id}`);
    },
    BILLING,
  );
}

const SAID: Record<string, string> = {
  ready: "Ready to send.",
  draft: "Back to draft.",
  accepted: "Marked accepted by the clearinghouse.",
  rejected: "Marked rejected. Fix it and send it again.",
  appeal: "Appealed. It stays on the list until the insurer answers.",
  replace: "Corrected claim made. Check it and send it.",
  write_off: "Written off and closed.",
  void: "Voided. The visit is back in the coding queue.",
  bill_patient: "Patient billed.",
  note: "Note added.",
};

export async function claimAction(slug: string, claimId: string, kind: string, fd?: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      const data: Record<string, Json> = {};
      if (fd) for (const [k, v] of fd.entries()) if (typeof v === "string" && v.trim()) data[k] = v.trim();
      const r = must(await supabase.rpc("claim_action", { p_claim: claimId, p_kind: kind, p_data: data })) as { id: string };
      return done(SAID[kind] ?? "Done.", r.id !== claimId ? `${base}/claims/${r.id}` : undefined);
    },
    BILLING,
  );
}

/** Ready claims go out in one batch, and its 837 file is written right away. */
export async function sendClaims(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const ids = fd.getAll("claim").map(String).filter(Boolean);
      if (!ids.length) return { error: "Tick the claims to send.", at: Date.now() };
      const { data: bp } = await supabase.from("billing_profiles").select("clearinghouse").eq("workspace_id", ws.id).maybeSingle();
      const direct = bp?.clearinghouse === "stedi";
      if (direct && !ws.is_demo) {
        if (!stediReady()) return { error: "The clearinghouse isn't switched on yet. Switch Claims, Setup back to sending files, or wait for StatXD to connect it.", at: Date.now() };
        if (!phiAllowed(ws, (await agreements(supabase)).clearinghouse)) return { error: "Claims go to the clearinghouse once StatXD's agreement with Stedi is signed.", at: Date.now() };
      }
      const b = must(await supabase.rpc("claims_submit", { p_ws: ws.id, p_ids: ids })) as { id: string; number: number; count: number };
      const data = must(await supabase.rpc("claim_export", { p_batch: b.id })) as unknown as ExportData;
      must(await supabase.rpc("batch_file", { p_batch: b.id, p_file: build837(data) }));
      if (!direct) {
        return done(`Batch ${b.number}: ${b.count} ${b.count === 1 ? "claim" : "claims"} in the file. Download it and upload it to your clearinghouse.`, `${base}/claims/files#batch-${b.number}`);
      }
      const { taken, turned, unsure } = await toClearinghouse(supabase, ws, b, data);
      const words = [
        `Sent ${taken} ${taken === 1 ? "claim" : "claims"} to the clearinghouse.`,
        turned ? `${turned} came straight back to fix: ${turned === 1 ? "it's" : "they're"} under Needs attention.` : "",
        unsure ? `${unsure} got no answer: ask the insurer about ${unsure === 1 ? "it" : "them"} before sending again.` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return !taken && (turned || unsure) ? { error: words, at: Date.now(), go: `${base}/claims` } : done(words, `${base}/claims`);
    },
    BILLING,
  );
}

/** Each claim of a batch goes to Stedi on its own, so one bad claim can't hold up the rest. */
async function toClearinghouse(supabase: Ctx["supabase"], ws: Ctx["ws"], b: { id: string; number: number }, data: ExportData) {
  const { data: rows } = await supabase.from("claims").select("id, number").eq("batch_id", b.id);
  const idOf = new Map((rows ?? []).map((r) => [r.number, r.id]));
  let taken = 0;
  let turned = 0;
  let unsure = 0;
  for (const c of data.claims) {
    const id = idOf.get(c.number);
    if (!id) continue;
    let ok: boolean | null = true;
    let ref = "";
    let message = "";
    if (ws.is_demo) {
      ref = `DEMO-${b.number}-${c.number}`;
    } else {
      try {
        const r = await submitClaimX12(build837({ ...data, claims: [c] }), `statxd-${id}-${b.number}`);
        const ack = readAck(r.x12);
        ok = ack.ok;
        message = ack.message;
        ref = r.claimReference?.correlationId || r.controlNumber || "";
      } catch (e) {
        // The clearinghouse checked it and said no (4xx), or never answered (timeout, 5xx).
        ok = e instanceof StediError && e.status >= 400 && e.status < 500 ? false : null;
        message = e instanceof Error ? e.message : "";
      }
    }
    must(await supabase.rpc("claim_clearinghouse", { p_claim: id, p_ok: ok as boolean, p_ref: ref, p_message: message }));
    if (ok) taken++;
    else if (ok === false) turned++;
    else unsure++;
  }
  return { taken, turned, unsure };
}

/** An 835 from the clearinghouse, read and posted claim by claim. */
export async function postPayments(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const upload = fd.get("file");
      let raw = text(fd, "text");
      if (upload instanceof File && upload.size) {
        if (upload.size > 5_000_000) return { error: "That file is over 5 MB. Split it into smaller payment files.", at: Date.now() };
        raw = await upload.text();
      }
      if (!raw) return { error: "Paste the payment file, or choose it.", at: Date.now() };
      const remit = parse835(raw);
      if (!remit.claims.length) return { error: "The file has no claims in it.", at: Date.now() };
      const r = must(await supabase.rpc("remit_post", { p_ws: ws.id, p_remit: { ...remit, file: raw.slice(0, 200_000) } as unknown as Json })) as {
        posted: number;
        unmatched: { claim_number: string }[];
        payer: string;
      };
      const left = r.unmatched.length ? ` ${r.unmatched.length} didn't match a sent claim: ${r.unmatched.map((u) => u.claim_number).join(", ")}.` : "";
      return done(`Posted ${r.posted} ${r.posted === 1 ? "claim" : "claims"} from ${r.payer || "the insurer"}.${left}`);
    },
    BILLING,
  );
}

export async function billSelfPay(slug: string, encounterId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      const codes = fd.getAll("code").map((c) => String(c).trim().toUpperCase()).filter(Boolean);
      if (!codes.length) return { error: "Pick at least one service.", at: Date.now() };
      const inv = must(await supabase.rpc("bill_self_pay", { p_encounter: encounterId, p_codes: codes }));
      return done("Billed to the patient at the self-pay price.", `${base}/billing/${inv}`);
    },
    BILLING,
  );
}

export async function noCharge(slug: string, encounterId: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, base }) => {
      must(await supabase.rpc("mark_no_charge", { p_encounter: encounterId }));
      return done("Marked no charge.", `${base}/claims`);
    },
    BILLING,
  );
}

/* ─────────────── billing setup ─────────────── */

export async function saveProfile(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(
        await supabase.from("billing_profiles").upsert({
          workspace_id: ws.id,
          legal_name: text(fd, "legal_name"),
          npi: maybe(fd, "npi")?.replace(/\D/g, "") ?? null,
          tin: maybe(fd, "tin"),
          taxonomy: maybe(fd, "taxonomy")?.toUpperCase() ?? null,
          address: text(fd, "address"),
          city: text(fd, "city"),
          state: text(fd, "state").toUpperCase() || "TX",
          zip: text(fd, "zip"),
          phone: maybe(fd, "phone"),
          submitter_id: text(fd, "submitter_id").toUpperCase(),
          receiver_id: text(fd, "receiver_id").toUpperCase(),
          receiver_name: text(fd, "receiver_name"),
          test_mode: fd.get("test_mode") === "on",
          self_pay_discount: Number(text(fd, "self_pay_discount") || 0),
          clearinghouse: fd.get("clearinghouse") === "stedi" ? "stedi" : "file",
        }),
      );
      return "Billing details saved.";
    },
    BILLING,
  );
}

export async function savePayer(slug: string, id: string | null, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const row = {
        name: text(fd, "name"),
        payer_code: text(fd, "payer_code").toUpperCase(),
        kind: text(fd, "kind") || "commercial",
        timely_days: Number(text(fd, "timely_days") || 90),
        phone: maybe(fd, "phone"),
      };
      if (id) must(await supabase.from("payers").update(row).eq("id", id));
      else must(await supabase.from("payers").insert({ ...row, workspace_id: ws.id }));
      return id ? "Insurer saved." : "Insurer added.";
    },
    BILLING,
  );
}

export async function saveFee(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const code = text(fd, "code").toUpperCase();
      must(
        await supabase
          .from("fee_schedule")
          .upsert({ workspace_id: ws.id, code, description: text(fd, "description"), charge: Number(text(fd, "charge") || 0), active: true }, { onConflict: "workspace_id,code" }),
      );
      return `${code} saved.`;
    },
    BILLING,
  );
}

export async function saveRate(slug: string, payerId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const code = text(fd, "code").toUpperCase();
      const allowed = text(fd, "allowed");
      if (!allowed) must(await supabase.from("payer_rates").delete().eq("payer_id", payerId).eq("code", code));
      else must(await supabase.from("payer_rates").upsert({ workspace_id: ws.id, payer_id: payerId, code, allowed: Number(allowed) }, { onConflict: "payer_id,code" }));
      return `Rate for ${code} saved.`;
    },
    BILLING,
  );
}

/**
 * A paper EOB, posted by hand: per line, what the insurer allowed and paid
 * and the patient's share. The rest of the charge is written off as
 * contractual (CO-45), the way an 835 would say it.
 */
export async function postByHand(slug: string, claimId: string, lineCount: number, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const denial = text(fd, "denial");
      const lines: Json[] = [];
      for (let i = 1; i <= lineCount; i++) {
        const charge = Number(text(fd, `charge_${i}`) || 0);
        if (denial) {
          lines.push({ line_no: i, paid: 0, allowed: 0, adjustments: [{ group: "CO", reason: denial, amount: charge }] });
          continue;
        }
        const allowed = Number(text(fd, `allowed_${i}`) || 0);
        const paid = Number(text(fd, `paid_${i}`) || 0);
        const share = Number(text(fd, `pr_${i}`) || 0);
        const adjustments: Json[] = [];
        if (charge - allowed > 0.004) adjustments.push({ group: "CO", reason: "45", amount: Math.round((charge - allowed) * 100) / 100 });
        if (share > 0) adjustments.push({ group: "PR", reason: text(fd, `why_${i}`) || "3", amount: share });
        const gap = Math.round((allowed - paid - share) * 100) / 100;
        if (gap > 0.004) adjustments.push({ group: "CO", reason: "253", amount: gap });
        lines.push({ line_no: i, paid, allowed, adjustments });
      }
      must(
        await supabase.rpc("claim_action", {
          p_claim: claimId,
          p_kind: "post",
          p_data: { status_code: denial ? "4" : "1", payer_claim_number: text(fd, "payer_claim_number"), adjudicated_at: text(fd, "on") || new Date().toISOString(), lines },
        }),
      );
      return denial ? "Denial posted." : "Payment posted.";
    },
    BILLING,
  );
}
