import { afterEach, describe, expect, it, vi } from "vitest";
import { claude, type Call } from "./claude";
import { converse, type ToolRunner } from "./converse";

vi.mock("server-only", () => ({}));

const runner = (): ToolRunner & { ran: string[] } => {
  const ran: string[] = [];
  return {
    ran,
    tools: [
      { name: "today", description: "today", input_schema: { type: "object", properties: {} } },
      { name: "propose_message", description: "propose", input_schema: { type: "object", properties: {} } },
    ],
    proposes: { propose_message: "message" },
    run: async (name) => {
      ran.push(name);
      return { bookings: 3 };
    },
    describe: async (_n, input) => `Text Maria Lopez: “${input.body}”`,
  };
};

describe("AIDE's turn", () => {
  it("looks things up, holds changes as proposals, then answers", async () => {
    const seen: unknown[] = [];
    let n = 0;
    const call: Call = async (req) => {
      seen.push(req.messages);
      n += 1;
      if (n === 1) return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "today", input: {} }] };
      if (n === 2) return { stop_reason: "tool_use", content: [{ type: "text", text: "I'll text her." }, { type: "tool_use", id: "t2", name: "propose_message", input: { contact_id: "c1", body: "See you at 10!" } }] };
      return { stop_reason: "end_turn", content: [{ type: "text", text: "Three bookings today. I drafted a reminder for Maria." }] };
    };
    const r = runner();
    const out = await converse(call, "system", [{ role: "user", content: "What's today look like?" }], r);
    expect(out.text).toBe("Three bookings today. I drafted a reminder for Maria.");
    expect(out.calls).toBe(3);
    expect(r.ran).toEqual(["today"]);
    expect(out.proposals).toEqual([{ kind: "message", summary: "Text Maria Lopez: “See you at 10!”", input: { contact_id: "c1", body: "See you at 10!" }, state: "open" }]);
    // The proposal went back to the model as "shown, not done".
    const third = seen[2] as { role: string; content: { type: string; content?: string }[] }[];
    expect(third.at(-1)!.content[0].content).toMatch(/only if they confirm/);
  });

  it("stops after a few rounds instead of looping forever", async () => {
    const call: Call = async () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "x", name: "today", input: {} }] });
    const out = await converse(call, "s", [{ role: "user", content: "?" }], runner(), 3);
    expect(out.calls).toBe(3);
    expect(out.text).toMatch(/narrower question/);
  });

  it("hands a tool's error back to the model rather than failing the turn", async () => {
    let n = 0;
    const call: Call = async (req) => {
      n += 1;
      if (n === 1) return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "today", input: {} }] };
      const last = req.messages.at(-1)!.content as { is_error?: boolean; content: string }[];
      return { stop_reason: "end_turn", content: [{ type: "text", text: last[0].is_error ? `Couldn't: ${last[0].content}` : "ok" }] };
    };
    const r = runner();
    r.run = async () => {
      throw new Error("Your role can't see that");
    };
    expect((await converse(call, "s", [{ role: "user", content: "?" }], r)).text).toBe("Couldn't: Your role can't see that");
  });
});

describe("the model client", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("calls the Messages API with the key, the model and the tools", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    vi.stubEnv("AIDE_MODEL", "");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" }), { status: 200 }));
    const r = await claude(fetcher as unknown as typeof fetch)({ system: "s", messages: [{ role: "user", content: "hello" }], tools: runner().tools });
    expect(r.content).toEqual([{ type: "text", text: "hi" }]);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("sk-test");
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body.tools).toHaveLength(2);
  });

  it("says plainly when it's busy or off", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    const busy = vi.fn(async () => new Response("{}", { status: 429 }));
    await expect(claude(busy as unknown as typeof fetch)({ system: "s", messages: [] })).rejects.toThrow(/busy/);
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(claude(busy as unknown as typeof fetch)({ system: "s", messages: [] })).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe("sending what someone wrote", () => {
  afterEach(() => vi.unstubAllEnvs());
  const ws = (over: Record<string, unknown> = {}) => ({ name: "Caliche Roofing", is_demo: false, industry: "contractor", phi_enabled: false, ...over }) as never;

  it("never sends from a demo, and keeps patients off services without a HIPAA agreement", async () => {
    const { deliver } = await import("./deliver");
    const f = vi.fn();
    const none = { texting: false, email: false };
    expect((await deliver(ws({ is_demo: true }), { phone: "2105550100", email: null }, "sms", "hi", none, f as never)).status).toBe("logged");
    expect((await deliver(ws({ industry: "clinic", phi_enabled: true }), { phone: "2105550100", email: null }, "sms", "hi", none, f as never)).note).toMatch(/BAA/);
    expect((await deliver(ws({ industry: "clinic", phi_enabled: false }), { phone: "2105550100", email: null }, "sms", "hi", { texting: true, email: true }, f as never)).status).toBe("logged");
    expect(f).not.toHaveBeenCalled();
  });

  it("texts through Twilio when a number is connected", async () => {
    const { deliver } = await import("./deliver");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC1");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "tok");
    vi.stubEnv("TWILIO_FROM", "+12105550199");
    const f = vi.fn(async () => new Response("{}", { status: 201 }));
    const r = await deliver(ws(), { phone: "2105550100", email: null }, "sms", "On our way", { texting: false, email: false }, f as never);
    expect(r).toEqual({ status: "sent", note: "Texted." });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/Accounts/AC1/Messages.json");
    expect(String(init.body)).toContain("To=%2B12105550100");
  });
});
