"use server";

import { done, must, text, type Result } from "@/lib/actions";
import { LEADS, run } from "@/lib/act/run";
import { aideReady, claude, textOf } from "@/lib/aide/claude";
import { agreements, aiAllowed } from "@/lib/baa";
import { parseCleanCopy, type CleanField } from "@/lib/writing/clean";
import { loadWorkspace } from "@/lib/workspace";

/** Teach this business's spelling check a word it uses (a name, a part, a drug). */
export async function addWord(slug: string, word: string): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    const w = word.trim().replace(/’/g, "'");
    if (!/^[\p{L}][\p{L}'-]{0,39}$/u.test(w)) throw new Error("Only single words can go in the dictionary.");
    must(await supabase.from("dictionary_words").upsert({ workspace_id: ws.id, word: w }, { onConflict: "workspace_id,word", ignoreDuplicates: true }));
    return `“${w}” added to your dictionary.`;
  });
}

export async function removeWord(slug: string, word: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("dictionary_words").delete().eq("workspace_id", ws.id).eq("word", word));
      return `“${word}” removed.`;
    },
    LEADS,
  );
}

/** A note shortcut: type a period, the shortcut and a space, and it becomes the text. */
export async function saveSnippet(slug: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    const trigger = text(fd, "trigger").replace(/^\./, "").toLowerCase();
    const title = text(fd, "title").slice(0, 60);
    const body = text(fd, "body");
    if (!/^[a-z0-9]{1,20}$/.test(trigger)) throw new Error("A shortcut is one word of letters and numbers, like pe or walk.");
    if (!body) throw new Error("Write what the shortcut should turn into.");
    if (body.length > 4000) throw new Error("That's too long for a shortcut. Keep it under 4,000 characters.");
    const { data: had } = await supabase.from("snippets").select("id").eq("workspace_id", ws.id).eq("trigger", trigger).maybeSingle();
    if (had) must(await supabase.from("snippets").update({ title, body }).eq("id", had.id).select("id").single());
    else must(await supabase.from("snippets").insert({ workspace_id: ws.id, trigger, title, body }));
    return had ? `.${trigger} updated.` : `.${trigger} saved. Type .${trigger} and a space in any note.`;
  });
}

export async function deleteSnippet(slug: string, id: string): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    const gone = must(await supabase.from("snippets").delete().eq("id", id).eq("workspace_id", ws.id).select("trigger"));
    if (!gone.length) throw new Error("Only the person who made a shortcut, or an owner or manager, can delete it.");
    return done(`.${gone[0].trigger} deleted.`);
  });
}

const RULES = {
  clinical:
    "This is a medical record. Never change a drug, dose, route, frequency, number, unit, side (left or right), date, or anything negated (no, denies, without). Keep standard clinical shorthand (HPI, ROS, PE, NAD, RRR, CTAB, BID, PRN, mg, f/u). Write out anything on the Joint Commission do-not-use list: U as units, IU as international units, QD as daily, QOD as every other day, MS or MSO4 as morphine sulfate, MgSO4 as magnesium sulfate, no trailing zero after a decimal point (5.0 mg is 5 mg) and a zero before a leading decimal point (.5 mg is 0.5 mg).",
  note: "These are work notes. Keep the trade's shorthand and part names as written.",
  message: "This is a message to a customer. Keep it warm, short and in the same language it was written in.",
} as const;

/**
 * AIDE's clean copy of what someone wrote: spelling, grammar and punctuation
 * fixed, nothing added or taken away. A person reads it and decides.
 */
export async function cleanUp(slug: string, fields: CleanField[], kind: keyof typeof RULES): Promise<{ fixed?: Record<string, string>; error?: string }> {
  try {
    const { supabase, ws } = await loadWorkspace(slug);
    if (!aideReady()) return { error: "AIDE isn't switched on yet: add ANTHROPIC_API_KEY on the server." };
    if (!aiAllowed(ws, await agreements(supabase))) return { error: "AIDE waits for StatXD's AI agreement (BAA) before it reads real patient notes." };
    const list = (Array.isArray(fields) ? fields : [])
      .filter((f) => f && typeof f.name === "string" && typeof f.text === "string" && f.text.trim())
      .slice(0, 12)
      .map((f) => ({ name: f.name.slice(0, 40), label: String(f.label ?? f.name).slice(0, 60), text: f.text.slice(0, 6000) }));
    if (!list.length) return { error: "Nothing written yet." };
    if (list.reduce((n, f) => n + f.text.length, 0) > 16_000) return { error: "That's more than AIDE cleans up at once. Do it a section at a time." };
    if (!(await supabase.rpc("aide_take", { p_ws: ws.id })).data) return { error: "AIDE has hit today's limit for this business. It resets tomorrow." };
    const reply = await claude()({
      system: `You proofread what the team at ${ws.name} wrote. Fix spelling, grammar, capitalization and punctuation only. Keep their meaning, facts, names, numbers and order exactly; never add, remove or guess at anything. Keep line breaks and list markers. ${RULES[kind] ?? RULES.note}\nAnswer with one JSON object and nothing else: each field's name as the key and its corrected text as the value.`,
      messages: [{ role: "user", content: JSON.stringify(list) }],
      max_tokens: Math.min(8000, 400 + Math.ceil(list.reduce((n, f) => n + f.text.length, 0) / 2)),
    });
    const fixed = parseCleanCopy(textOf(reply.content), list);
    if (!fixed) return { error: "AIDE's answer didn't come back right. Try again." };
    return { fixed };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "AIDE couldn't clean that up." };
  }
}
