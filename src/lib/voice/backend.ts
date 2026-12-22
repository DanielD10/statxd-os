import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { VoiceBackend, VoiceContext } from "@/lib/voice/agent";

type Db = SupabaseClient<Database>;

const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message.replace(/^ERROR:\s*/, ""));
};

/**
 * The database behind a call. A real call carries the phone line's key; a
 * practice call from the app has no key and runs as the signed-in owner.
 */
export function voiceDb(db: Db, slug: string, key: string | null) {
  const k = key as string;
  return {
    async start(sid: string, from: string): Promise<VoiceContext> {
      const { data, error } = await db.rpc("voice_start", { p_slug: slug, p_key: k, p_sid: sid, p_from: from });
      fail(error);
      return data as unknown as VoiceContext;
    },
    async context(call: string): Promise<VoiceContext> {
      const { data, error } = await db.rpc("voice_context", { p_slug: slug, p_key: k, p_call: call });
      fail(error);
      return data as unknown as VoiceContext;
    },
    async note(call: string, who: "caller" | "aide" | "silence", text = "", lang?: "en" | "es") {
      const { error } = await db.rpc("voice_note", { p_slug: slug, p_key: k, p_call: call, p_who: who, p_text: text, p_lang: lang as string });
      fail(error);
    },
    async end(sid: string, seconds: number | null, summary?: string) {
      const { data, error } = await db.rpc("voice_end", { p_slug: slug, p_key: k, p_sid: sid, p_seconds: seconds as number, p_summary: summary as string });
      fail(error);
      return data as string | null;
    },
    async message(call: string, text: string, name = "") {
      const { error } = await db.rpc("voice_message", { p_slug: slug, p_key: k, p_call: call, p_text: text, p_name: name });
      fail(error);
    },
    backend(call: string): VoiceBackend {
      return {
        openings: async (service, day) => {
          const { data, error } = await db.rpc("voice_openings", { p_slug: slug, p_key: k, p_call: call, p_service: service, p_day: day });
          fail(error);
          return (data ?? []) as unknown as { at: string; local: string; with: string[] }[];
        },
        book: async (input) => {
          const { data, error } = await db.rpc("voice_book", { p_slug: slug, p_key: k, p_call: call, p_data: input });
          fail(error);
          return data as unknown as { starts: string; with: string; service: string };
        },
        cancel: async (appointment) => {
          const { data, error } = await db.rpc("voice_cancel", { p_slug: slug, p_key: k, p_call: call, p_appointment: appointment });
          fail(error);
          return data as unknown as { cancelled: string };
        },
        message: async (text, name) => {
          const { error } = await db.rpc("voice_message", { p_slug: slug, p_key: k, p_call: call, p_text: text, p_name: name });
          fail(error);
        },
        transfer: async () => {
          const { error } = await db.rpc("voice_transfer", { p_slug: slug, p_key: k, p_call: call });
          fail(error);
        },
      };
    },
  };
}
