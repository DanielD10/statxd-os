/**
 * What a reviewer or a payer looks for in a visit note before it's signed.
 * Advice, not a gate: the provider decides.
 */

const FOLLOW_UP = /\b(follow|return|rtc|f\/u|recheck|re-check|call if|come back|next visit|prn|as needed|if (?:not )?(?:better|improv)|in \d+\s*(?:day|wk|week|month|mo)s?)\b/i;

/** Separate problems or plan steps: one per line, semicolon or number. */
export const items = (s: string) => s.split(/\n|;|(?:^|\s)\d+[.)]\s/).filter((x) => x.trim().length > 2).length;

export function readiness(v: Record<string, string | undefined>, codeField?: string): string[] {
  const s = (v.subjective ?? "").trim();
  const o = (v.objective ?? "").trim();
  const a = (v.assessment ?? "").trim();
  const p = (v.plan ?? "").trim();
  const todo: string[] = [];
  if (!s) todo.push("No history yet (subjective).");
  else if (s.length < 25) todo.push("The history is very short. Add what brought them in, when it started and how it's changed.");
  if (!o) todo.push("No exam or results (objective).");
  if (!a) todo.push("No assessment.");
  if (!p) todo.push("No plan.");
  else if (!FOLLOW_UP.test(p)) todo.push("Say when they should follow up or come back.");
  if (a && p && items(a) > 1 && items(p) < items(a)) todo.push("Each problem in the assessment should have its own plan.");
  if (codeField && !(v[codeField] ?? "").trim()) todo.push("No diagnosis code yet. The claim needs one.");
  return todo;
}
