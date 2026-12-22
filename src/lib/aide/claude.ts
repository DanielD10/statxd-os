/**
 * The one door to the model. Plain fetch to the Messages API, so tests can
 * hand in their own fetch and nothing here needs an SDK.
 */

export type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/webp"; data: string } }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export type Turn = { role: "user" | "assistant"; content: string | Block[] };

export type Tool = { name: string; description: string; input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] } };

export type Reply = { content: Block[]; stop_reason: string };

export type Call = (req: { system: string; messages: Turn[]; tools?: Tool[]; max_tokens?: number; model?: string; timeout?: number }) => Promise<Reply>;

export const aideReady = () => Boolean(process.env.ANTHROPIC_API_KEY);

export const MODEL = () => process.env.AIDE_MODEL || "claude-sonnet-5-5";

export function claude(fetcher: typeof fetch = fetch): Call {
  return async ({ system, messages, tools, max_tokens = 1200, model, timeout = 60_000 }) => {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error("AIDE isn't switched on: ANTHROPIC_API_KEY isn't set on the server.");
    const res = await fetcher(`${process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com"}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: model ?? MODEL(), max_tokens, system, messages, ...(tools?.length ? { tools } : {}) }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      const why = res.status === 429 || res.status === 529 ? "AIDE is busy right now. Try again in a minute." : res.status === 401 ? "AIDE's key was refused. Check ANTHROPIC_API_KEY." : `AIDE couldn't answer (${res.status}).`;
      throw new Error(why);
    }
    const data = (await res.json()) as { content: Block[]; stop_reason: string };
    return { content: data.content ?? [], stop_reason: data.stop_reason };
  };
}

export const textOf = (blocks: Block[]) =>
  blocks
    .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
