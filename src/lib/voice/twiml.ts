/** TwiML, the XML Twilio reads to know what to say and do on a call. */

export const VOICE = { en: "Polly.Joanna-Neural", es: "Polly.Lupe-Neural" } as const;
export const SPEECH_LANG = { en: "en-US", es: "es-US" } as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const doc = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
const say = (text: string, lang: "en" | "es") => (text.trim() ? `<Say voice="${VOICE[lang]}" language="${SPEECH_LANG[lang]}">${esc(text.trim())}</Say>` : "");

/** Say something and listen for the answer; silence still comes back to the same address. */
export function listen(text: string, lang: "en" | "es", action: string, hints: string[] = []): string {
  const attrs = [
    `input="speech"`,
    `action="${esc(action)}"`,
    `method="POST"`,
    `language="${SPEECH_LANG[lang]}"`,
    `speechTimeout="auto"`,
    `actionOnEmptyResult="true"`,
    lang === "en" ? `speechModel="phone_call" enhanced="true"` : "",
    hints.length ? `hints="${esc(hints.slice(0, 40).join(", ").slice(0, 900))}"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return doc(`<Gather ${attrs}>${say(text, lang)}</Gather>`);
}

export function transfer(text: string, lang: "en" | "es", to: string, fallback: string): string {
  return doc(`${say(text, lang)}<Dial timeout="25">${esc(`+1${to}`)}</Dial>${say(fallback, lang)}<Hangup/>`);
}

export function goodbye(text: string, lang: "en" | "es"): string {
  return doc(`${say(text, lang)}<Hangup/>`);
}

export const twiml = (body: string) => new Response(body, { headers: { "content-type": "text/xml; charset=utf-8" } });
