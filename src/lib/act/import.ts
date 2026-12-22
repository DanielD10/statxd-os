"use server";

import { revalidatePath } from "next/cache";
import { done, explain, type Result } from "@/lib/actions";
import { LEADS, run } from "@/lib/act/run";
import { ENTITY, type Entity } from "@/lib/import/fields";
import { loadWorkspace } from "@/lib/workspace";

export type ChunkResult = {
  ok: boolean;
  error?: string;
  batch?: string;
  imported?: number;
  skipped?: number;
  errors?: { row: number; message: string; skip?: boolean; warn?: boolean }[];
};

const KEYS = new Set(["_row", ...Object.values(ENTITY).flatMap((e) => e.fields.map((f) => f.key)), "time"]);

/**
 * One chunk of a file into the database. The browser reads and checks the
 * file; the database checks every row again and keeps what it made in one
 * batch, so the whole import can be undone.
 */
export async function importChunk(
  slug: string,
  input: { entity: Entity; rows: Record<string, string>[]; batch?: string; file: string; source: string; offset: number },
): Promise<ChunkResult> {
  try {
    const { supabase, ws, role } = await loadWorkspace(slug);
    if (!LEADS.includes(role)) return { ok: false, error: "Only an owner or manager can bring data in." };
    if (!ENTITY[input.entity]) return { ok: false, error: "Pick what you're bringing in." };
    if (!Array.isArray(input.rows) || input.rows.length > 500) return { ok: false, error: "Send up to 500 rows at a time." };
    // Only the fields we know, as short text: nothing else rides along.
    const rows = input.rows.map((r) =>
      Object.fromEntries(
        Object.entries(r)
          .filter(([k, v]) => KEYS.has(k) && (typeof v === "string" || typeof v === "number"))
          .map(([k, v]) => [k, String(v).slice(0, 2000)]),
      ),
    );
    const { data, error } = await supabase.rpc("import_chunk", {
      p_ws: ws.id,
      p_entity: input.entity,
      p_rows: rows,
      p_batch: input.batch ?? undefined,
      p_file: (input.file ?? "").slice(0, 200),
      p_source: (input.source ?? "").slice(0, 40),
      p_offset: Math.max(0, Math.floor(input.offset || 0)),
    });
    if (error) return { ok: false, error: explain(error) };
    const out = data as { batch: string; imported: number; skipped: number; errors: ChunkResult["errors"] };
    return { ok: true, ...out };
  } catch (e) {
    return { ok: false, error: explain(e) };
  }
}

/** Refresh every page once the last chunk is in. */
export async function importFinished(slug: string): Promise<void> {
  revalidatePath(`/w/${slug}`, "layout");
}

export async function undoImport(slug: string, batch: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const { data, error } = await supabase.rpc("import_undo", { p_batch: batch });
      if (error) throw error;
      const { removed, kept } = data as { removed: number; kept: number };
      return done(
        kept
          ? `Undone: ${removed.toLocaleString()} removed. ${kept.toLocaleString()} stayed because they've been used since (a payment, a visit or a message).`
          : `Undone: ${removed.toLocaleString()} removed.`,
      );
    },
    LEADS,
  );
}
