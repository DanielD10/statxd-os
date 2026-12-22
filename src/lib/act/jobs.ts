"use server";

import { done, maybe, maybeNumber, must, number, text } from "@/lib/actions";
import { qty } from "@/lib/format";
import { MONEY, run } from "@/lib/act/run";
import { customFields } from "@/lib/custom";
import { readCustom } from "@/lib/oil";

const STAGES = ["lead", "estimating", "scheduled", "in_progress", "punch_list", "complete", "lost"] as const;
type Stage = (typeof STAGES)[number];

export async function addJob(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws, base }) => {
    const j = must(
      await supabase
        .from("jobs")
        .insert({
          workspace_id: ws.id,
          title: text(fd, "title"),
          contact_id: maybe(fd, "contact_id"),
          address: text(fd, "address"),
          kind: text(fd, "kind"),
          ...(fd.has("asset") ? { asset: text(fd, "asset") } : {}),
          value: maybeNumber(fd, "value") ?? 0,
          stage: "lead",
          notes: text(fd, "notes"),
        })
        .select("id")
        .single(),
    );
    return done("Job added as a lead.", `${base}/jobs/${j.id}`);
  });
}

export async function moveJob(slug: string, id: string, stage: Stage) {
  return run(slug, async ({ supabase }) => {
    if (!STAGES.includes(stage)) throw new Error("Unknown stage.");
    must(await supabase.from("jobs").update({ stage }).eq("id", id));
    return `Moved to ${stage.replace("_", " ")}.`;
  });
}

export async function saveJob(slug: string, id: string, fd: FormData) {
  return run(slug, async (ctx) => {
    const { supabase } = ctx;
    const custom = fd.has("has_custom") ? { custom: readCustom(fd, await customFields(ctx, "jobs")) } : {};
    must(
      await supabase
        .from("jobs")
        .update({
          title: text(fd, "title"),
          address: text(fd, "address"),
          kind: text(fd, "kind"),
          ...(fd.has("asset") ? { asset: text(fd, "asset") } : {}),
          value: maybeNumber(fd, "value") ?? 0,
          starts_on: maybe(fd, "starts_on"),
          ends_on: maybe(fd, "ends_on"),
          crew: fd.getAll("crew").map(String),
          notes: text(fd, "notes"),
          ...custom,
        })
        .eq("id", id),
    );
    return "Saved.";
  });
}

/** Materials leave the stockroom against the job, so job costing is real numbers. */
export async function issueMaterial(slug: string, jobId: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    const n = number(fd, "qty");
    must(await supabase.rpc("issue_to_job", { p_job: jobId, p_item: text(fd, "item_id"), p_qty: n }));
    return `Sent ${qty(n)} to the job.`;
  });
}

/** An estimate for the job, or a change order: an estimate for added work once the job is sold. */
export async function startEstimate(slug: string, jobId: string, changeOrder = false) {
  return run(
    slug,
    async ({ supabase, ws, base }) => {
      const job = must(await supabase.from("jobs").select("contact_id").eq("id", jobId).single());
      const est = must(
        await supabase
          .from("invoices")
          .insert({ workspace_id: ws.id, kind: "estimate", contact_id: job.contact_id, job_id: jobId, status: "open", tax_rate: ws.tax_rate, change_order: changeOrder })
          .select("id")
          .single(),
      );
      if (!changeOrder) await supabase.from("jobs").update({ stage: "estimating" }).eq("id", jobId).eq("stage", "lead");
      return done(
        changeOrder ? "Change order started. Add the extra work, then send it to sign." : "Estimate started. Add labor and materials.",
        `${base}/billing/${est.id}`,
      );
    },
    MONEY,
  );
}
