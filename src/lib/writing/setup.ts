import "server-only";
import { cache } from "react";
import type { WritingSetup } from "@/components/writing";
import { aideReady } from "@/lib/aide/claude";
import { agreements, aiAllowed } from "@/lib/baa";
import type { Ctx } from "@/lib/workspace";
import { vocabularyFor } from "./vocab";

/** Words a business uses every day without thinking: its people, services, stock and the words it has added itself. */
const ownWords = cache(async (supabase: Ctx["supabase"], wsId: string) => {
  const [{ data: words }, { data: staff }, { data: services }, { data: items }, { data: snippets }] = await Promise.all([
    supabase.from("dictionary_words").select("word").eq("workspace_id", wsId).limit(2000),
    supabase.from("staff").select("name").eq("workspace_id", wsId).limit(300),
    supabase.from("services").select("name").eq("workspace_id", wsId).limit(300),
    supabase.from("items").select("name").eq("workspace_id", wsId).limit(1000),
    supabase.from("snippets").select("trigger, title, body").eq("workspace_id", wsId).order("trigger").limit(200),
  ]);
  return {
    words: [...(words ?? []).map((w) => w.word), ...split([...(staff ?? []), ...(services ?? []), ...(items ?? [])].map((x) => x.name))],
    snippets: snippets ?? [],
  };
});

/** Split names and phrases into the words a speller learns. */
export function split(names: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const n of names) for (const w of (n ?? "").match(/[A-Za-zÀ-ÿ]+(?:['’][A-Za-z]+)*/g) ?? []) if (w.length > 1) out.add(w);
  return [...out];
}

/** What the writing tools on a page need: the words to accept, the shortcuts, and whether AIDE may read along. */
export async function writingSetup(ctx: Ctx, extra: (string | null | undefined)[] = []): Promise<WritingSetup> {
  const { supabase, ws } = ctx;
  const own = await ownWords(supabase, ws.id);
  const ai = aideReady() && aiAllowed(ws, await agreements(supabase));
  return {
    slug: ws.slug,
    vocabulary: [...new Set([...vocabularyFor(ws.industry), ...own.words, ...split(extra)])],
    snippets: own.snippets,
    clinical: ws.industry === "clinic",
    ai,
  };
}
