import type { Block, Call, Tool, Turn } from "./claude";

/** Something AIDE wants done. It waits for the person to say yes. */
export type Proposal = { kind: "message" | "book" | "note" | "team"; summary: string; input: Record<string, unknown>; state?: "open" | "done" | "skipped"; result?: string };

export type ToolRunner = {
  tools: Tool[];
  /** Tools that only propose: their call becomes a card for the person, not an action. */
  proposes: Record<string, Proposal["kind"]>;
  run: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  describe: (name: string, input: Record<string, unknown>) => Promise<string>;
};

/**
 * One turn of the conversation: ask the model, run the look-ups it asks
 * for (with the person's own permissions), hold anything that would change
 * something as a proposal, and stop after a few rounds.
 */
export async function converse(call: Call, system: string, history: Turn[], runner: ToolRunner, rounds = 6): Promise<{ text: string; proposals: Proposal[]; calls: number }> {
  const messages: Turn[] = [...history];
  const proposals: Proposal[] = [];
  let calls = 0;
  for (let i = 0; i < rounds; i++) {
    const reply = await call({ system, messages, tools: runner.tools });
    calls += 1;
    const uses = reply.content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    if (reply.stop_reason !== "tool_use" || !uses.length) {
      const text = reply.content
        .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return { text, proposals, calls };
    }
    messages.push({ role: "assistant", content: reply.content });
    const results: Block[] = [];
    for (const u of uses) {
      const kind = runner.proposes[u.name];
      try {
        if (kind) {
          const summary = await runner.describe(u.name, u.input);
          proposals.push({ kind, summary, input: u.input, state: "open" });
          results.push({ type: "tool_result", tool_use_id: u.id, content: `Shown to the person as a card: "${summary}". It happens only if they confirm it. Don't say it's done.` });
        } else {
          const out = await runner.run(u.name, u.input);
          results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out ?? null).slice(0, 24_000) });
        }
      } catch (e) {
        results.push({ type: "tool_result", tool_use_id: u.id, content: e instanceof Error ? e.message : "That didn't work.", is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }
  return { text: "That took more looking up than I can do in one go. Ask me a narrower question?", proposals, calls };
}
