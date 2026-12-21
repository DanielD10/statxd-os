/** Reading AIDE's clean copy back: one corrected text per field, and only what looks like a proofread. */

export type CleanField = { name: string; label: string; text: string };

export function parseCleanCopy(raw: string, fields: CleanField[]): Record<string, string> | null {
  const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const out: Record<string, string> = {};
  for (const f of fields) {
    const v = (parsed as Record<string, unknown>)[f.name];
    // A clean copy is about as long as what was written; much longer means something was added.
    if (typeof v === "string" && v.trim() && v.length <= f.text.length * 1.5 + 200) out[f.name] = v;
  }
  return out;
}
