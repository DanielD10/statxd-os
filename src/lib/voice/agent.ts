import type { Block, Call, Tool, Turn } from "@/lib/aide/claude";

/** What the database says about the business and the caller, each turn. */
export type VoiceContext = {
  call: string;
  lang: "en" | "es";
  turns: number;
  silences: number;
  transcript: { who: "caller" | "aide"; text: string; at: string }[];
  answering: boolean;
  ai_ok: boolean;
  open_now: boolean;
  after_hours: "answer" | "message";
  greeting: string;
  transfer_to: string | null;
  can_book: boolean;
  can_cancel: boolean;
  business: {
    name: string;
    industry: string;
    timezone: string;
    address: string | null;
    phone: string | null;
    hours: ([number, number] | null)[];
    facts: string;
    today: string;
    now: string;
    services: { id: string; name: string; minutes: number; price: number }[];
    staff: string[];
  };
  caller: { name: string; lang: string; upcoming: { id: string; starts: string; what: string; with: string | null }[] } | null;
};

/** The calls AIDE makes during a phone call; a Twilio call and a practice call reach them differently. */
export type VoiceBackend = {
  openings(service: string, day: string): Promise<{ at: string; local: string; with: string[] }[]>;
  book(data: Record<string, string>): Promise<{ starts: string; with: string; service: string }>;
  cancel(appointment: string): Promise<{ cancelled: string }>;
  message(text: string, name: string): Promise<unknown>;
  transfer(): Promise<void>;
};

export type VoiceReply = { say: string; next: "listen" | "transfer" | "end"; lang: "en" | "es"; tools: string[] };

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const clock = (m: number) => `${m / 60 > 12 ? Math.floor(m / 60) - 12 : Math.floor(m / 60) || 12}:${String(m % 60).padStart(2, "0")} ${m < 720 ? "AM" : "PM"}`;

export function hoursText(hours: ([number, number] | null)[]): string {
  return DAYS.map((d, i) => `${d}: ${hours[i] ? `${clock(hours[i]![0])} to ${clock(hours[i]![1])}` : "closed"}`).join("; ");
}

export function voicePrompt(c: VoiceContext): string {
  const b = c.business;
  const clinic = b.industry === "clinic";
  return [
    `You are AIDE, answering the phone for ${b.name}. It is ${b.now} where the business is (${b.timezone}). Today's date is ${b.today}.`,
    "You are speaking out loud on a phone call. Keep every reply to one or two short sentences, in plain spoken words: no lists, no symbols, no markdown, no URLs. Say times like 'two thirty in the afternoon' or '2:30 PM', and dates like 'Thursday the 14th'. Offer at most three times at once.",
    `Reply in the caller's language: English or Spanish. If they speak Spanish or ask for it, call set_language with es and answer in Spanish from then on.`,
    `Hours: ${hoursText(b.hours)}. ${c.open_now ? "The business is open right now." : "The business is closed right now."}`,
    b.address ? `Address: ${b.address}.` : "",
    b.services.length ? `Services (id, name, minutes, price): ${b.services.map((s) => `${s.id} | ${s.name} | ${s.minutes} min | $${Number(s.price).toFixed(0)}`).join("; ")}.` : "",
    b.staff.length ? `People who take appointments: ${b.staff.join(", ")}.` : "",
    b.facts ? `What the business wants callers told when they ask:\n${b.facts}` : "",
    c.caller
      ? `The caller is probably ${c.caller.name} (their number is on file). Their upcoming appointments: ${c.caller.upcoming.length ? c.caller.upcoming.map((u) => `${u.id} | ${u.starts} | ${u.what}${u.with ? ` with ${u.with}` : ""}`).join("; ") : "none"}. Confirm it's them before discussing their appointments.`
      : "The caller's number isn't on file. To book, ask for their first and last name.",
    c.can_book
      ? "To book: agree on the service, then call find_openings for a day, offer up to three times, and when they pick one, confirm the service, day, time and their name in one sentence before calling book. To move an appointment, book the new time with replaces set to the old appointment's id."
      : "Booking by phone is off: take a message instead.",
    c.can_cancel ? "To cancel, confirm which appointment, then call cancel." : "Cancelling by phone is off: take a message instead.",
    clinic
      ? "This is a medical practice. Never give medical advice, never discuss symptoms, diagnoses, test results or medications, and never say what a visit is for. For anything clinical, take a message for the care team. If someone describes an emergency (chest pain, trouble breathing, severe bleeding, thoughts of harming themselves), tell them to hang up and call 911 now, or 988 for a mental health crisis."
      : "If someone describes an emergency, tell them to hang up and call 911.",
    c.transfer_to
      ? "If the caller asks for a person, is upset, or needs something you can't do, call transfer. Don't transfer for things you can handle."
      : "Nobody is available to take a transfer; take a message instead.",
    "Take a message with take_message for anything the team needs to follow up on: include the caller's name, what they need and the best time to call back.",
    "Never make up prices, policies, openings or appointments: only say what's above or what a tool returned. Never read out ids.",
    "When the caller is done, say a short goodbye and call end_call.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function voiceTools(c: VoiceContext): Tool[] {
  const tools: Tool[] = [
    {
      name: "set_language",
      description: "Switch the call to English or Spanish.",
      input_schema: { type: "object", properties: { lang: { type: "string", enum: ["en", "es"] } }, required: ["lang"] },
    },
    {
      name: "take_message",
      description: "Pass a message to the team; it lands in their inbox.",
      input_schema: { type: "object", properties: { message: { type: "string" }, name: { type: "string", description: "The caller's name, if they gave it" } }, required: ["message"] },
    },
    { name: "end_call", description: "Hang up after saying goodbye.", input_schema: { type: "object", properties: {} } },
  ];
  if (c.transfer_to) tools.push({ name: "transfer", description: "Hand the caller to a person at the business.", input_schema: { type: "object", properties: { reason: { type: "string" } } } });
  if (c.can_book && c.business.services.length) {
    tools.push(
      {
        name: "find_openings",
        description: "Open start times for a service on one day (YYYY-MM-DD), up to 45 days out.",
        input_schema: { type: "object", properties: { service_id: { type: "string" }, date: { type: "string" } }, required: ["service_id", "date"] },
      },
      {
        name: "book",
        description: "Book an opening find_openings returned. Use replaces to move one of the caller's appointments.",
        input_schema: {
          type: "object",
          properties: {
            service_id: { type: "string" },
            starts_at: { type: "string", description: "The 'at' value from find_openings, exactly" },
            first_name: { type: "string" },
            last_name: { type: "string" },
            with: { type: "string", description: "Who they asked for, if anyone" },
            replaces: { type: "string", description: "Id of the appointment being moved" },
          },
          required: ["service_id", "starts_at"],
        },
      },
    );
  }
  if (c.can_cancel && c.caller?.upcoming.length) {
    tools.push({ name: "cancel", description: "Cancel one of the caller's upcoming appointments.", input_schema: { type: "object", properties: { appointment_id: { type: "string" } }, required: ["appointment_id"] } });
  }
  return tools;
}

/** The conversation so far as model turns: the caller speaks as the user, AIDE as the assistant. */
export function history(c: VoiceContext): Turn[] {
  const turns: Turn[] = [];
  for (const t of c.transcript) {
    const role = t.who === "caller" ? "user" : "assistant";
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n${t.text}`;
    else turns.push({ role, content: t.text });
  }
  // The model needs to start on the caller's words.
  while (turns.length && turns[0].role === "assistant") turns.shift();
  return turns;
}

/** One turn: the caller said something; AIDE uses its tools as needed and answers. */
export async function respond(c: VoiceContext, call: Call, backend: VoiceBackend, opts: { model?: string; rounds?: number } = {}): Promise<VoiceReply> {
  const messages = history(c);
  const tools = voiceTools(c);
  let lang = c.lang;
  let next = "listen" as VoiceReply["next"];
  const used: string[] = [];
  for (let round = 0; round < (opts.rounds ?? 4); round++) {
    const r = await call({ system: voicePrompt({ ...c, lang }), messages, tools, max_tokens: 400, model: opts.model, timeout: 9_000 });
    const uses = r.content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    const words = r.content
      .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join(" ")
      .trim();
    if (!uses.length) return { say: words || (lang === "es" ? "¿Me lo repite, por favor?" : "Sorry, could you say that again?"), next, lang, tools: used };
    messages.push({ role: "assistant", content: r.content });
    const results: Block[] = [];
    for (const u of uses) {
      used.push(u.name);
      const input = u.input as Record<string, string>;
      let out: unknown;
      let isError = false;
      try {
        switch (u.name) {
          case "set_language":
            lang = input.lang === "es" ? "es" : "en";
            out = { ok: true };
            break;
          case "find_openings":
            out = (await backend.openings(input.service_id, input.date)).slice(0, 8).map((s) => ({ at: s.at, time: s.local, with: s.with }));
            break;
          case "book":
            out = await backend.book(input);
            break;
          case "cancel":
            out = await backend.cancel(input.appointment_id);
            break;
          case "take_message":
            await backend.message(input.message, input.name ?? "");
            out = { ok: true, note: "The team has it." };
            break;
          case "transfer":
            await backend.transfer();
            next = "transfer";
            out = { ok: true, note: "Say one short sentence: you're connecting them now." };
            break;
          case "end_call":
            next = "end";
            out = { ok: true, note: "Say a short goodbye." };
            break;
          default:
            throw new Error("No such tool");
        }
      } catch (e) {
        isError = true;
        out = { error: e instanceof Error ? e.message : "That didn't work" };
      }
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out), is_error: isError || undefined });
    }
    messages.push({ role: "user", content: results });
    if ((next === "end" || next === "transfer") && words) return { say: words, next, lang, tools: used };
  }
  return {
    say: next === "transfer" ? (lang === "es" ? "Un momento, le comunico." : "One moment, I'll connect you.") : next === "end" ? (lang === "es" ? "Gracias por llamar. Adiós." : "Thanks for calling. Goodbye.") : lang === "es" ? "Un momento, por favor. ¿En qué más le puedo ayudar?" : "Thanks for waiting. What else can I help with?",
    next,
    lang,
    tools: used,
  };
}

/** What to say when the call is picked up. */
export function greeting(c: VoiceContext): string {
  if (c.greeting.trim()) return c.greeting.trim();
  const name = c.caller?.name.split(" ")[0];
  if (c.lang === "es") return `Gracias por llamar a ${c.business.name}. Habla AIDE, la recepcionista virtual. ${name ? `Hola, ${name}. ` : ""}¿En qué le puedo ayudar?`;
  return `Thanks for calling ${c.business.name}. This is AIDE, the virtual receptionist. ${name ? `Hi, ${name}. ` : ""}How can I help? Para español, diga español.`;
}

/** A few lines on the call for the team, written once it ends. */
export async function summarize(c: VoiceContext, call: Call, model?: string): Promise<string> {
  if (!c.transcript.length) return "";
  const r = await call({
    system:
      "Summarize this phone call for the business's team in two or three short sentences: who called, what they wanted, what was done, and anything someone needs to follow up on. Plain words, no names of medical conditions unless the caller said them.",
    messages: [{ role: "user", content: c.transcript.map((t) => `${t.who === "caller" ? "Caller" : "AIDE"}: ${t.text}`).join("\n") }],
    max_tokens: 200,
    model,
    timeout: 20_000,
  });
  return r.content
    .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim()
    .slice(0, 1200);
}

/** The words that mean "Spanish, please" on the line. */
export const wantsSpanish = (said: string) => /\b(espa[ñn]ol|spanish|en espa[ñn]ol)\b/i.test(said);
