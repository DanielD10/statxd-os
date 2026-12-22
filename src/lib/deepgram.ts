/**
 * Speech to text for the scribe: Deepgram's medical model, one recorded part at a time.
 * Audio goes in, text comes back, and the audio isn't kept anywhere.
 */

export const speechReady = () => Boolean(process.env.DEEPGRAM_API_KEY);

export type Heard = { text: string; seconds: number };

type Utterance = { speaker?: number; transcript?: string };
type Listen = {
  metadata?: { duration?: number };
  results?: { utterances?: Utterance[]; channels?: { alternatives?: { transcript?: string }[] }[] };
};

/** The transcript as lines by speaker, with one speaker's run of sentences kept together. */
export function readHeard(j: Listen): Heard {
  const seconds = Math.round(Number(j.metadata?.duration ?? 0)) || 0;
  const utts = (j.results?.utterances ?? []).filter((u) => (u.transcript ?? "").trim());
  if (utts.length) {
    const lines: { who: number; text: string }[] = [];
    for (const u of utts) {
      const who = Number.isInteger(u.speaker) ? Number(u.speaker) : -1;
      const text = (u.transcript ?? "").trim();
      const last = lines.at(-1);
      if (last && last.who === who) last.text += ` ${text}`;
      else lines.push({ who, text });
    }
    return { seconds, text: lines.map((l) => (l.who >= 0 ? `Speaker ${l.who + 1}: ${l.text}` : l.text)).join("\n") };
  }
  return { seconds, text: (j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "").trim() };
}

export async function transcribe(audio: Blob, fetcher: typeof fetch = fetch): Promise<Heard> {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) throw new Error("Recording isn't switched on yet: add DEEPGRAM_API_KEY on the server.");
  const q = new URLSearchParams({
    model: process.env.DEEPGRAM_MODEL || "nova-3-medical",
    smart_format: "true",
    punctuate: "true",
    utterances: "true",
    diarize_model: "latest",
  });
  const res = await fetcher(`${process.env.DEEPGRAM_BASE_URL || "https://api.deepgram.com"}/v1/listen?${q}`, {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": (audio.type || "audio/webm").split(";")[0] },
    body: audio,
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const why =
      res.status === 401 || res.status === 403
        ? "The speech-to-text key was refused. Check DEEPGRAM_API_KEY."
        : res.status === 429
          ? "Speech-to-text is busy. The part will be tried again."
          : res.status === 400
            ? "That part of the recording couldn't be read."
            : `Speech-to-text didn't answer (${res.status}).`;
    throw new Error(why);
  }
  return readHeard((await res.json()) as Listen);
}
