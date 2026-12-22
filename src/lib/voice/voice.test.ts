import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { Block, Call } from "@/lib/aide/claude";
import { twilioSigned } from "@/lib/twilio";
import { greeting, history, hoursText, respond, voicePrompt, voiceTools, wantsSpanish, type VoiceBackend, type VoiceContext } from "@/lib/voice/agent";
import { goodbye, listen, transfer } from "@/lib/voice/twiml";

const ctx = (over: Partial<VoiceContext> = {}): VoiceContext => ({
  call: "c1",
  lang: "en",
  turns: 1,
  silences: 0,
  transcript: [
    { who: "aide", text: "Thanks for calling.", at: "" },
    { who: "caller", text: "I'd like to book a massage tomorrow.", at: "" },
  ],
  answering: true,
  ai_ok: true,
  open_now: true,
  after_hours: "answer",
  greeting: "",
  transfer_to: "2105550199",
  can_book: true,
  can_cancel: true,
  business: {
    name: "Ironwood Fitness",
    industry: "wellness",
    timezone: "America/Chicago",
    address: "2600 N Loop 1604 W",
    phone: "2105550152",
    hours: [null, [480, 1020], [480, 1020], [480, 1020], [480, 1020], [480, 1020], null],
    facts: "Parking is free in the back.",
    today: "2026-12-22",
    now: "Tuesday, Dec 22, 10:15 AM",
    services: [{ id: "svc-1", name: "Deep tissue massage", minutes: 60, price: 95 }],
    staff: ["Nora Webb"],
  },
  caller: null,
  ...over,
});

/** A model that plays back a script of replies, one per call. */
function scripted(replies: Block[][]): { call: Call; seen: Parameters<Call>[0][] } {
  const seen: Parameters<Call>[0][] = [];
  let i = 0;
  return {
    seen,
    call: async (req) => {
      seen.push(JSON.parse(JSON.stringify(req)));
      const content = replies[Math.min(i++, replies.length - 1)];
      return { content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" };
    },
  };
}

const backend = (): VoiceBackend & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    openings: async (s, d) => (calls.push(`openings ${s} ${d}`), [{ at: "2026-12-23T16:00:00Z", local: "10:00 AM", with: ["Nora Webb"] }]),
    book: async (x) => (calls.push(`book ${x.starts_at} ${x.first_name}`), { starts: "Wednesday, Dec 23 at 10:00 AM", with: "Nora Webb", service: "Deep tissue massage" }),
    cancel: async (a) => (calls.push(`cancel ${a}`), { cancelled: "Friday" }),
    message: async (t) => void calls.push(`message ${t}`),
    transfer: async () => void calls.push("transfer"),
  };
};

describe("the phone receptionist", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("finds openings, then books what the caller picked, in one turn", async () => {
    const m = scripted([
      [{ type: "tool_use", id: "t1", name: "find_openings", input: { service_id: "svc-1", date: "2026-12-23" } }],
      [{ type: "tool_use", id: "t2", name: "book", input: { service_id: "svc-1", starts_at: "2026-12-23T16:00:00Z", first_name: "Rosa", last_name: "Delgado" } }],
      [{ type: "text", text: "You're set for Wednesday at 10 with Nora." }],
    ]);
    const b = backend();
    const r = await respond(ctx(), m.call, b);
    expect(r).toMatchObject({ say: "You're set for Wednesday at 10 with Nora.", next: "listen", lang: "en", tools: ["find_openings", "book"] });
    expect(b.calls).toEqual(["openings svc-1 2026-12-23", "book 2026-12-23T16:00:00Z Rosa"]);
    // Tool results go back to the model as results, and the model is told it's on the phone.
    expect(m.seen[1].messages.at(-1)).toMatchObject({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] });
    expect(m.seen[0].system).toMatch(/speaking out loud on a phone call/);
    expect(m.seen[0].max_tokens).toBe(400);
  });

  it("hands off, hangs up and switches to Spanish when asked", async () => {
    const t = await respond(ctx(), scripted([[{ type: "text", text: "Connecting you now." }, { type: "tool_use", id: "x", name: "transfer", input: { reason: "asked" } }]]).call, backend());
    expect(t).toMatchObject({ next: "transfer", say: "Connecting you now." });
    const e = await respond(ctx(), scripted([[{ type: "tool_use", id: "x", name: "end_call", input: {} }], [{ type: "text", text: "Goodbye!" }]]).call, backend());
    expect(e).toMatchObject({ next: "end", say: "Goodbye!" });
    const es = await respond(ctx(), scripted([[{ type: "tool_use", id: "x", name: "set_language", input: { lang: "es" } }], [{ type: "text", text: "Claro, ¿para cuándo?" }]]).call, backend());
    expect(es).toMatchObject({ lang: "es", say: "Claro, ¿para cuándo?" });
    expect(wantsSpanish("Español, por favor")).toBe(true);
    expect(wantsSpanish("I'd like a spa day")).toBe(false);
  });

  it("tells the model what failed instead of pretending it worked", async () => {
    const m = scripted([[{ type: "tool_use", id: "t1", name: "book", input: { service_id: "svc-1", starts_at: "bad" } }], [{ type: "text", text: "That time just went. Want 11 instead?" }]]);
    const b = { ...backend(), book: async () => Promise.reject(new Error("That time isn't open anymore")) };
    const r = await respond(ctx(), m.call, b);
    expect(r.say).toMatch(/11 instead/);
    expect(m.seen[1].messages.at(-1)!.content).toEqual([{ type: "tool_result", tool_use_id: "t1", content: JSON.stringify({ error: "That time isn't open anymore" }), is_error: true }]);
  });

  it("only offers what the business allows, and keeps a clinic to scheduling", () => {
    expect(voiceTools(ctx()).map((t) => t.name)).toEqual(["set_language", "take_message", "end_call", "transfer", "find_openings", "book"]);
    expect(voiceTools(ctx({ can_book: false, transfer_to: null })).map((t) => t.name)).toEqual(["set_language", "take_message", "end_call"]);
    const withAppt = ctx({ caller: { name: "Rosa Delgado", lang: "en", upcoming: [{ id: "a1", starts: "Friday", what: "Visit", with: null }] } });
    expect(voiceTools(withAppt).map((t) => t.name)).toContain("cancel");
    const clinic = voicePrompt(ctx({ business: { ...ctx().business, industry: "clinic" } }));
    expect(clinic).toMatch(/Never give medical advice/);
    expect(clinic).toMatch(/call 911 now, or 988/);
    expect(voicePrompt(ctx())).toMatch(/Parking is free in the back/);
    expect(hoursText(ctx().business.hours)).toMatch(/^Sunday: closed; Monday: 8:00 AM to 5:00 PM/);
  });

  it("turns the transcript into turns that start with the caller", () => {
    const h = history(ctx({ transcript: [
      { who: "aide", text: "Hello.", at: "" },
      { who: "caller", text: "Hi.", at: "" },
      { who: "caller", text: "I need to cancel.", at: "" },
      { who: "aide", text: "Which one?", at: "" },
      { who: "caller", text: "Friday.", at: "" },
    ] }));
    expect(h).toEqual([
      { role: "user", content: "Hi.\nI need to cancel." },
      { role: "assistant", content: "Which one?" },
      { role: "user", content: "Friday." },
    ]);
    expect(greeting(ctx({ caller: { name: "Rosa Delgado", lang: "en", upcoming: [] } }))).toMatch(/Hi, Rosa\..*Para español/);
    expect(greeting(ctx({ lang: "es" }))).toMatch(/^Gracias por llamar a Ironwood Fitness/);
  });

  it("writes TwiML Twilio can read, with nothing a caller said able to break out of it", () => {
    const x = listen(`Say "yes" & <Hangup/>`, "en", "https://x.example/api/voice/turn?ws=a&key=b&call=c", ["Deep tissue"]);
    expect(x).toContain(`<Say voice="Polly.Joanna-Neural" language="en-US">Say &quot;yes&quot; &amp; &lt;Hangup/&gt;</Say>`);
    expect(x).toContain(`action="https://x.example/api/voice/turn?ws=a&amp;key=b&amp;call=c"`);
    expect(x).toContain(`actionOnEmptyResult="true"`);
    expect(x).toContain(`speechModel="phone_call"`);
    expect(listen("Hola", "es", "/t")).not.toContain("phone_call");
    expect(transfer("One moment.", "en", "2105550199", "Nobody's free.")).toContain("<Dial timeout=\"25\">+12105550199</Dial>");
    expect(goodbye("Bye.", "es")).toMatch(/Polly\.Lupe-Neural.*<Hangup\/>/);
  });

  it("checks Twilio's signature over the URL it was given and the sorted fields", () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", "tok123");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com");
    const url = new URL("https://internal.host/api/voice/turn?ws=a&key=b");
    const params: [string, string][] = [["SpeechResult", "hello"], ["CallSid", "CA1"]];
    const sig = createHmac("sha1", "tok123").update("https://app.example.com/api/voice/turn?ws=a&key=bCallSidCA1SpeechResulthello").digest("base64");
    const req = (s: string) => new Request(url, { method: "POST", headers: { "x-twilio-signature": s } });
    expect(twilioSigned(req(sig), url, params)).toBe(true);
    expect(twilioSigned(req(sig), url, [["SpeechResult", "goodbye"], ["CallSid", "CA1"]])).toBe(false);
    expect(twilioSigned(req(""), url, params)).toBe(false);
  });
});
