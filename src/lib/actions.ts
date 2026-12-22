/**
 * What a form gets back from the server: a line to show under it. Database
 * errors arrive in the database's words; the common ones are rewritten
 * into something a person at the front desk can act on.
 */
/** links: to copy and send on, or (open) for the person who pressed the button to open in a new tab. */
export type Result = { ok?: string; error?: string; at: number; go?: string; link?: string; links?: { label: string; url: string; open?: boolean }[] } | null;

export const done = (ok: string, go?: string): Result => ({ ok, go, at: Date.now() });
export const shareable = (ok: string, link: string): Result => ({ ok, link, at: Date.now() });

export function fail(e: unknown): Result {
  return { error: explain(e), at: Date.now() };
}

export function explain(e: unknown): string {
  const err = (e ?? {}) as { message?: string; code?: string; details?: string };
  const msg = err.message ?? String(e);
  switch (err.code) {
    case "23P01":
      return "That time overlaps another booking for the same person. Pick another time or someone else.";
    case "23505":
      return msg.includes("slug") ? "That web address is taken. Try another." : "That's already on file.";
    case "23514":
      return "One of those values isn't allowed. Check the numbers and try again.";
    case "23502":
      return "Something required is missing.";
    case "42501":
      return "Your role can't do that here.";
    case "22P02":
      return "One of those values isn't in the right format.";
    case "PGRST116":
      return "That record wasn't found.";
  }
  if (/row-level security/i.test(msg)) return "Your role can't do that here.";
  if (/invalid login credentials/i.test(msg)) return "That email and password don't match.";
  return msg.replace(/^ERROR:\s*/, "");
}

/** Throws the Supabase error if there is one, so callers can catch once. */
export function must<T>(r: { data: T; error: unknown }): NonNullable<T> {
  if (r.error) throw r.error;
  return r.data as NonNullable<T>;
}

export const text = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
export const maybe = (fd: FormData, k: string) => text(fd, k) || null;
export function number(fd: FormData, k: string): number {
  const v = Number(text(fd, k));
  if (!Number.isFinite(v)) throw new Error(`Enter a number for ${k.replace(/_/g, " ")}.`);
  return v;
}
export function maybeNumber(fd: FormData, k: string): number | null {
  const s = text(fd, k);
  if (!s) return null;
  const v = Number(s);
  if (!Number.isFinite(v)) throw new Error(`Enter a number for ${k.replace(/_/g, " ")}.`);
  return v;
}
export const digits = (s: string | null) => (s ? s.replace(/\D/g, "").slice(-10) || null : null);
