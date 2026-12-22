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

/* ─────────────── billed in parts ─────────────── */

const DUE = ["signing", "start", "milestone", "completion"] as const;

/** The payment schedule on an estimate: the parts, each a share of the total, and any retainage held back. */
export async function setSchedule(slug: string, estimateId: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase }) => {
      const titles = fd.getAll("title").map((v) => String(v).trim());
      const dues = fd.getAll("due").map(String);
      const percents = fd.getAll("percent").map((v) => Number(String(v).replace(/[%\s]/g, "")));
      const items = titles
        .map((title, i) => ({ title, due: DUE.includes(dues[i] as (typeof DUE)[number]) ? dues[i] : "milestone", percent: percents[i] }))
        .filter((x) => x.title || x.percent);
      for (const x of items) {
        if (!x.title) throw new Error("Give each part a name, like Deposit or Final walk-through.");
        if (!Number.isFinite(x.percent) || x.percent <= 0) throw new Error(`Give ${x.title} a percent above zero.`);
      }
      const sum = Math.round(items.reduce((s, x) => s + x.percent, 0) * 100) / 100;
      if (items.length && sum !== 100) throw new Error(`The parts add up to ${sum}%. They need to add up to 100%.`);
      const retainage = items.length ? Number(text(fd, "retainage") || 0) : 0;
      if (!Number.isFinite(retainage) || retainage < 0 || retainage > 20) throw new Error("Retainage is between 0% and 20%.");
      must(await supabase.rpc("schedule_set", { p_estimate: estimateId, p_items: items, p_retainage: retainage }));
      return items.length ? `Saved: paid in ${items.length} ${items.length === 1 ? "part" : "parts"}${retainage ? `, with ${retainage}% held back until the end` : ""}.` : "Saved: billed all at once when accepted.";
    },
    MONEY,
  );
}

export async function billMilestone(slug: string, milestoneId: string) {
  return run(
    slug,
    async ({ supabase, base }) => {
      const inv = must(await supabase.rpc("milestone_bill", { p_milestone: milestoneId }));
      return done("Billed. Here's the invoice to send.", `${base}/billing/${inv}`);
    },
    MONEY,
  );
}

export async function releaseRetainage(slug: string, estimateId: string) {
  return run(
    slug,
    async ({ supabase, base }) => {
      const inv = must(await supabase.rpc("retainage_release", { p_estimate: estimateId }));
      return done("Retainage billed. Here's the invoice.", `${base}/billing/${inv}`);
    },
    MONEY,
  );
}

/* ─────────────── photos ─────────────── */

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** One photo from the job site, already shrunk in the browser: the photo and its small copy. */
export async function addPhoto(slug: string, jobId: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    const photo = fd.get("photo");
    const thumb = fd.get("thumb");
    if (!(photo instanceof Blob) || !(thumb instanceof Blob)) throw new Error("No photo came through. Try again.");
    if (photo.size > 2_500_000) throw new Error("That photo is too big even after shrinking. Try a smaller one.");
    const b = new Uint8Array(await photo.arrayBuffer());
    const t = new Uint8Array(await thumb.arrayBuffer());
    if (!isJpeg(b) || !isJpeg(t)) throw new Error("Photos are saved as JPEG; that one didn't convert.");
    const width = Math.round(number(fd, "width"));
    const height = Math.round(number(fd, "height"));
    must(
      await supabase.rpc("photo_add", {
        p_job: jobId,
        p_stage: text(fd, "stage") || "during",
        p_caption: text(fd, "caption"),
        p_width: width,
        p_height: height,
        p_bytes: Buffer.from(b).toString("base64"),
        p_thumb: Buffer.from(t).toString("base64"),
      }),
    );
    return "Added.";
  });
}

/** A photo's caption and what it shows. */
export async function setPhoto(slug: string, photoId: string, fd: FormData) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("photo_set", { p_photo: photoId, p_stage: text(fd, "stage"), p_caption: text(fd, "caption"), p_shared: null as unknown as boolean }));
    return "Saved.";
  });
}

/** Whether the customer sees a photo on their page. */
export async function sharePhoto(slug: string, photoId: string, on: boolean) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("photo_set", { p_photo: photoId, p_stage: "", p_caption: null as unknown as string, p_shared: on }));
    return on ? "Shared on their page." : "Taken off their page.";
  });
}

export async function removePhoto(slug: string, photoId: string) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.rpc("photo_remove", { p_photo: photoId }));
    return "Removed.";
  });
}
