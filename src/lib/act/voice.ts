"use server";

import { randomBytes } from "node:crypto";
import { done, explain, must, text, type Result } from "@/lib/actions";
import { LEADS, run } from "@/lib/act/run";
import { aideReady, claude } from "@/lib/aide/claude";
import { greeting, respond, summarize, wantsSpanish } from "@/lib/voice/agent";
import { voiceDb } from "@/lib/voice/backend";
import { loadWorkspace } from "@/lib/workspace";

export async function saveVoiceSettings(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const raw = text(fd, "number").replace(/[^\d+]/g, "");
      const digits = raw.replace(/\D/g, "");
      const number = digits ? `+1${digits.slice(-10)}` : null;
      if (digits && digits.replace(/^1/, "").length !== 10) throw new Error("The Twilio number is 10 digits.");
      const transfer = text(fd, "transfer_to").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
      if (transfer && transfer.length !== 10) throw new Error("The number to send callers to is 10 digits.");
      const row = {
        workspace_id: ws.id,
        answering: fd.get("answering") === "on",
        number,
        greeting: text(fd, "greeting").slice(0, 300),
        transfer_to: transfer || null,
        after_hours: text(fd, "after_hours") === "message" ? "message" : "answer",
        can_book: fd.get("can_book") === "on",
        can_cancel: fd.get("can_cancel") === "on",
        facts: text(fd, "facts").slice(0, 4000),
        updated_at: new Date().toISOString(),
      };
      const { error } = await supabase.from("voice_settings").upsert(row);
      if (error) throw error.code === "23505" ? new Error("That number is already answering for another business.") : error;
      return row.answering ? "Saved. AIDE answers calls to that number." : "Saved. Calls go straight to the number you set.";
    },
    LEADS,
  );
}

export type PracticeTurn = { ok: boolean; error?: string; call?: string; say?: string; next?: "listen" | "transfer" | "end"; lang?: "en" | "es" };

/** A practice call from the app: the owner types what a caller would say, AIDE answers as it would on the phone. */
export async function practiceCall(slug: string, call: string | null, said: string): Promise<PracticeTurn> {
  try {
    const { supabase, ws, role } = await loadWorkspace(slug);
    if (!LEADS.includes(role)) return { ok: false, error: "Only an owner or manager can try the receptionist." };
    if (!aideReady()) return { ok: false, error: "AIDE isn't switched on yet: add ANTHROPIC_API_KEY on the server." };
    const db = voiceDb(supabase, ws.slug, null);
    if (!call) {
      const c = await db.start(`CA${randomBytes(16).toString("hex")}`, "");
      if (!c.ai_ok) return { ok: false, error: "AIDE waits for the AI and texting agreements before it answers patients' calls." };
      const hello = greeting(c);
      await db.note(c.call, "aide", hello);
      return { ok: true, call: c.call, say: hello, next: "listen", lang: c.lang };
    }
    const words = said.trim().slice(0, 500);
    if (!words) return { ok: false, error: "Say something first." };
    const before = await db.context(call);
    const spanish = before.lang === "en" && wantsSpanish(words) && words.split(/\s+/).length <= 4;
    await db.note(call, "caller", words, spanish ? "es" : undefined);
    if (spanish) {
      await db.note(call, "aide", "Claro. ¿En qué le puedo ayudar?");
      return { ok: true, call, say: "Claro. ¿En qué le puedo ayudar?", next: "listen", lang: "es" };
    }
    const c = await db.context(call);
    const reply = await respond(c, claude(), db.backend(call), { model: process.env.VOICE_MODEL || "claude-haiku-5-5" });
    await db.note(call, "aide", reply.say, reply.lang !== c.lang ? reply.lang : undefined);
    if (reply.next !== "listen") await finish(slug, call);
    return { ok: true, call, say: reply.say, next: reply.next, lang: reply.lang };
  } catch (e) {
    return { ok: false, error: explain(e) };
  }
}

async function finish(slug: string, call: string) {
  const { supabase, ws } = await loadWorkspace(slug);
  const db = voiceDb(supabase, ws.slug, null);
  const row = must(await supabase.from("calls").select("call_sid, started_at").eq("id", call).single());
  const seconds = Math.round((Date.now() - Date.parse(row.started_at)) / 1000);
  await db.end(row.call_sid, seconds);
  try {
    const c = await db.context(call);
    const summary = await summarize(c, claude(), process.env.VOICE_MODEL || "claude-haiku-5-5");
    if (summary) await db.end(row.call_sid, null, summary);
  } catch {
    // The transcript is still there.
  }
}

export async function hangUpPractice(slug: string, call: string): Promise<Result> {
  return run(
    slug,
    async () => {
      await finish(slug, call);
      return done("Call ended. It's in the call log with a summary.");
    },
    LEADS,
  );
}
