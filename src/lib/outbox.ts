import "server-only";
import { after } from "next/server";
import { sendEmail, sendSms, type Sent } from "@/lib/aide/deliver";
import { siteUrl } from "@/lib/site";
import { supabasePublic } from "@/lib/supabase/public";

export type Claimed = {
  id: string;
  kind: string;
  channel: "sms" | "email";
  body: string;
  link_token: string | null;
  phone: string | null;
  email: string | null;
  opted_out: boolean;
  workspace: { slug: string; name: string; industry: string; phi_enabled: boolean; is_demo: boolean };
  signed: { texting: boolean; email: boolean };
};

type Outcome = { status: "sent" | "logged" | "held" | "failed" | "skipped"; note: string };

/** The text as it goes out: pay links and the booking page filled in. */
export function fill(row: Pick<Claimed, "body" | "link_token" | "workspace">, site = siteUrl()): string {
  // A link token is a pay link, unless it names a form to fill out (sign:) or a video visit (visit:).
  const t = row.link_token ?? "";
  const link = !t ? site : t.startsWith("sign:") ? `${site}/sign/${t.slice(5)}` : t.startsWith("visit:") ? `${site}/visit/${t.slice(6)}` : `${site}/pay/${t}`;
  return row.body.replaceAll("{link}", link).replaceAll("{book}", `${site}/p/${row.workspace.slug}`);
}

/** Whether a text may go, and how. Demos never send; a clinic's wait for the agreements behind them. */
export async function sendOne(row: Claimed, body: string, fetcher: typeof fetch = fetch): Promise<Outcome> {
  const ws = row.workspace;
  if (ws.is_demo) return { status: "logged", note: "Demo: saved, not sent." };
  if (row.channel === "sms" && row.opted_out) return { status: "skipped", note: "They texted STOP." };
  if (ws.industry === "clinic") {
    if (!ws.phi_enabled) return { status: "logged", note: "Saved. Patient texts go out once the practice switches on real patient data." };
    if (row.channel === "sms" && !row.signed.texting) return { status: "held", note: "Waiting on StatXD's texting agreement (BAA)." };
    if (row.channel === "email" && !row.signed.email) return { status: "held", note: "Waiting on a HIPAA email service (Paubox)." };
  }
  try {
    const r: Sent = row.channel === "email" ? await sendEmail(ws.name, row.email, `A message from ${ws.name}`, body, fetcher) : await sendSms(row.phone, body, fetcher);
    return r;
  } catch {
    return { status: "failed", note: "It couldn't be sent just now." };
  }
}

/**
 * Sends what's due from the outbox. Runs every few minutes from the
 * scheduler, and right after a booking or a reply so those don't wait.
 */
export async function flushOutbox(limit = 50, fetcher: typeof fetch = fetch): Promise<{ claimed: number; sent: number } | null> {
  const key = process.env.STATXD_CRON_KEY;
  if (!key) return null;
  const db = supabasePublic();
  const { data, error } = await db.rpc("outbox_claim", { p_key: key, p_limit: limit });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as Claimed[];
  let sent = 0;
  const site = siteUrl();
  for (const row of rows) {
    const body = fill(row, site);
    const r = await sendOne(row, body, fetcher);
    if (r.status === "sent") sent++;
    await db.rpc("outbox_done", { p_key: key, p_id: row.id, p_status: r.status, p_body: body, p_note: r.note });
  }
  return { claimed: rows.length, sent };
}

/** After anything that lines up a text (a booking, a reply), send what's due once the response is out, without waiting for the scheduler. */
export function sendSoon() {
  if (!process.env.STATXD_CRON_KEY) return;
  after(async () => {
    try {
      await flushOutbox(20);
    } catch {
      // The scheduler picks it up on its next run.
    }
  });
}
