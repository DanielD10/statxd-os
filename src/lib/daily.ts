import "server-only";

/**
 * Daily: the video room for a video visit. Rooms are private; each person
 * gets in with a token that expires an hour after the visit ends.
 */
export const dailyReady = () => Boolean(process.env.DAILY_API_KEY && process.env.DAILY_DOMAIN);

async function daily<T>(path: string, body: unknown, fetcher: typeof fetch = fetch): Promise<T> {
  const key = process.env.DAILY_API_KEY;
  if (!key) throw new Error("Video visits aren't switched on: DAILY_API_KEY isn't set on the server.");
  const r = await fetcher(`https://api.daily.co/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string; info?: string };
  if (!r.ok) throw new Error(data.info || data.error || `The video service said no (${r.status}).`);
  return data;
}

const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

/**
 * A private room that opens 15 minutes before the visit and closes an hour after it ends. Daily
 * names it at random, so nothing about the patient is in its address.
 */
export async function makeRoom(startsAt: string, endsAt: string, fetcher?: typeof fetch) {
  return daily<{ name: string; url: string }>(
    "rooms",
    {
      privacy: "private",
      properties: { nbf: unix(startsAt) - 15 * 60, exp: unix(endsAt) + 60 * 60, enable_prejoin_ui: true, enable_chat: true, max_participants: 4, eject_at_room_exp: true },
    },
    fetcher,
  );
}

/** A key into the room, good until an hour after the visit: the provider's runs the room; the patient's lets them in. */
export async function roomToken(room: string, userName: string, owner: boolean, endsAt: string, fetcher?: typeof fetch) {
  const t = await daily<{ token: string }>("meeting-tokens", { properties: { room_name: room, user_name: userName.slice(0, 60), is_owner: owner, exp: unix(endsAt) + 60 * 60 } }, fetcher);
  return t.token;
}

export const roomUrl = (room: string, token: string) => `https://${process.env.DAILY_DOMAIN}.daily.co/${room}?t=${encodeURIComponent(token)}`;
