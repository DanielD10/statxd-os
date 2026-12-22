"use server";

import { done, must, text, type Result } from "@/lib/actions";
import { book } from "@/lib/act/schedule";
import { LEADS, run } from "@/lib/act/run";
import { aideReady, claude, textOf } from "@/lib/aide/claude";
import type { Proposal } from "@/lib/aide/converse";
import { deliver } from "@/lib/aide/deliver";
import { agreements, aiAllowed } from "@/lib/baa";
import { aideSystem, aideTools } from "@/lib/aide/tools";
import { loadWorkspace } from "@/lib/workspace";

/** Sends what someone wrote to a customer, and keeps it in the conversation either way. */
async function sendTo(slug: string, contactId: string, body: string, channel: "sms" | "email") {
  const { supabase, ws } = await loadWorkspace(slug);
  const { data: c } = await supabase.from("contacts").select("phone, email").eq("id", contactId).eq("workspace_id", ws.id).single();
  if (!c) throw new Error("That person isn't in this business.");
  const sent = await deliver(ws, c, channel, body, await agreements(supabase));
  must(await supabase.from("messages").insert({ workspace_id: ws.id, contact_id: contactId, direction: "out", body, channel, status: sent.status === "sent" ? "sent" : sent.status === "failed" ? "failed" : "logged" }));
  await supabase.rpc("inbox_done", { p_ws: ws.id, p_contact: contactId });
  return sent.note;
}

export async function sendReply(slug: string, contactId: string, fd: FormData): Promise<Result> {
  return run(slug, async () => {
    const body = text(fd, "body");
    if (!body) throw new Error("Write the reply first.");
    if (body.length > 1600) throw new Error("That's longer than a text can be. Trim it a little.");
    return sendTo(slug, contactId, body, text(fd, "channel") === "email" ? "email" : "sms");
  });
}

export async function markHandled(slug: string, contactId: string): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    must(await supabase.rpc("inbox_done", { p_ws: ws.id, p_contact: contactId }));
    return "Marked handled.";
  });
}

export async function postTeam(slug: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase, ws, user, myName }) => {
    const body = text(fd, "body");
    if (!body) throw new Error("Write something first.");
    must(await supabase.from("team_posts").insert({ workspace_id: ws.id, user_id: user.id, name: myName || user.email, body: body.slice(0, 2000) }));
    return "Posted.";
  });
}

export async function connectPhoneLine(slug: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const key = must(await supabase.rpc("inbound_setup", { p_ws: ws.id }));
      const site = process.env.NEXT_PUBLIC_SITE_URL || "";
      return {
        ok: "Paste these into your Twilio number's settings, each in the box with the same name. They're shown once; connecting again makes new ones.",
        links: [
          { label: "A message comes in", url: `${site}/api/inbound/sms?ws=${ws.slug}&key=${key}` },
          { label: "A call comes in", url: `${site}/api/voice/incoming?ws=${ws.slug}&key=${key}` },
          { label: "Call status changes", url: `${site}/api/voice/status?ws=${ws.slug}&key=${key}` },
        ],
        at: Date.now(),
      };
    },
    ["owner"],
  );
}

/** AIDE's draft of a reply to a conversation, for a person to read, change and send. */
export async function draftReply(slug: string, contactId: string): Promise<{ draft?: string; error?: string }> {
  try {
    const ctx = await loadWorkspace(slug);
    const { supabase, ws } = ctx;
    if (!aideReady()) return { error: "AIDE isn't switched on yet: add ANTHROPIC_API_KEY on the server." };
    if (!aiAllowed(ws, await agreements(supabase))) return { error: "AIDE waits for StatXD's AI agreement (BAA) before it reads real patient messages." };
    if (!(await supabase.rpc("aide_take", { p_ws: ws.id })).data) return { error: "AIDE has hit today's limit for this business. It resets tomorrow." };
    const [{ data: c }, { data: msgs }, { data: services }] = await Promise.all([
      supabase.from("contacts").select("first_name, last_name, lang").eq("id", contactId).eq("workspace_id", ws.id).single(),
      supabase.from("messages").select("direction, body, created_at").eq("contact_id", contactId).order("created_at", { ascending: false }).limit(12),
      supabase.from("services").select("name, minutes, price").eq("workspace_id", ws.id).eq("active", true).limit(30),
    ]);
    if (!c) return { error: "That person isn't in this business." };
    const thread = (msgs ?? [])
      .reverse()
      .map((m) => `${m.direction === "in" ? c.first_name : ws.name}: ${m.body}`)
      .join("\n");
    const hours = Array.isArray(ws.hours)
      ? (ws.hours as ([number, number] | null)[]).map((h, i) => `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][i]} ${h ? `${Math.floor(h[0] / 60)}:${String(h[0] % 60).padStart(2, "0")}-${Math.floor(h[1] / 60)}:${String(h[1] % 60).padStart(2, "0")}` : "closed"}`).join(", ")
      : "";
    const reply = await claude()({
      system: `${aideSystem(ctx)}\nYou're drafting one reply for the team to review before it's sent. Reply with the message text only: no greeting line about being an AI, no quotes, under 320 characters unless the question needs more.`,
      messages: [
        {
          role: "user",
          content: `Business hours: ${hours || "not set"}. Phone: ${ws.phone ?? "not set"}.${services?.length ? ` Services: ${services.map((s) => `${s.name} (${s.minutes} min, $${s.price})`).join("; ")}.` : ""}\nTheir language: ${c.lang === "es" ? "Spanish" : "English"}.\n\nThe conversation so far:\n${thread}\n\nDraft the reply from ${ws.name}. If it needs something you can't know (like whether a time is open), say a person will confirm.`,
        },
      ],
      max_tokens: 400,
    });
    return { draft: textOf(reply.content) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "AIDE couldn't draft that." };
  }
}

/** The morning briefing: what matters today, in a few lines, kept for everyone on the team. */
export async function writeBrief(slug: string): Promise<Result> {
  return run(slug, async (ctx) => {
    const { supabase, ws, today } = ctx;
    if (!aideReady()) throw new Error("AIDE isn't switched on yet: add ANTHROPIC_API_KEY on the server.");
    if (!aiAllowed(ws, await agreements(supabase))) throw new Error("AIDE waits for StatXD's AI agreement (BAA) before it reads real patient records.");
    if (!(await supabase.rpc("aide_take", { p_ws: ws.id })).data) throw new Error("AIDE has hit today's limit for this business. It resets tomorrow.");
    const facts = await aideTools(ctx).run("today", {});
    const reply = await claude()({
      system: `${aideSystem(ctx)}\nWrite the morning briefing for the whole team: four to six short lines, most urgent first, each one something to know or do today. Plain text lines starting with "- ". No heading.`,
      messages: [{ role: "user", content: `Today's numbers, from StatXD:\n${JSON.stringify(facts).slice(0, 20_000)}` }],
      max_tokens: 500,
    });
    const body = textOf(reply.content);
    if (!body) throw new Error("AIDE came back empty. Try again.");
    must(await supabase.from("aide_briefs").upsert({ workspace_id: ws.id, day: today, body }));
    return "Briefing written.";
  });
}

/** Yes or no to something AIDE proposed. Yes does it now, as the person who said yes. */
export async function decide(slug: string, messageId: string, index: number, yes: boolean): Promise<Result> {
  return run(slug, async (ctx) => {
    const { supabase, ws, user, myName } = ctx;
    const { data: m } = await supabase.from("aide_messages").select("id, actions").eq("id", messageId).single();
    if (!m) throw new Error("That suggestion is gone.");
    const actions = (m.actions as unknown as Proposal[]) ?? [];
    const p = actions[index];
    if (!p || p.state !== "open") throw new Error("That's already been decided.");
    let result = "Skipped.";
    if (yes) {
      const input = p.input as Record<string, string>;
      if (p.kind === "message") result = await sendTo(slug, input.contact_id, String(input.body).slice(0, 1600), input.channel === "email" ? "email" : "sms");
      else if (p.kind === "note") {
        const { data: c } = await supabase.from("contacts").select("notes").eq("id", input.contact_id).eq("workspace_id", ws.id).single();
        if (!c) throw new Error("That person isn't in this business.");
        const stamp = new Date().toLocaleDateString("en-US", { timeZone: ws.timezone, month: "short", day: "numeric" });
        must(await supabase.from("contacts").update({ notes: `${c.notes ? `${c.notes}\n` : ""}${stamp}: ${String(input.note).slice(0, 600)}`.slice(-2000) }).eq("id", input.contact_id));
        result = "Note added.";
      } else if (p.kind === "team") {
        must(await supabase.from("team_posts").insert({ workspace_id: ws.id, user_id: user.id, name: myName || user.email, body: String(input.body).slice(0, 2000), by_aide: true }));
        result = "Posted to the team.";
      } else if (p.kind === "book") {
        const fd = new FormData();
        for (const k of ["contact_id", "service_id", "staff_id", "date", "time", "notes"]) fd.set(k, String(input[k] ?? ""));
        fd.set("source", "staff");
        const r = await book(slug, fd);
        if (r?.error) throw new Error(r.error);
        result = r?.ok ?? "Booked.";
      }
    }
    actions[index] = { ...p, state: yes ? "done" : "skipped", result };
    must(await supabase.from("aide_messages").update({ actions: actions as unknown as never }).eq("id", m.id));
    return done(result);
  });
}

export async function clearAide(slug: string): Promise<Result> {
  return run(slug, async ({ supabase, ws, user }) => {
    must(await supabase.from("aide_messages").delete().eq("workspace_id", ws.id).eq("user_id", user.id));
    return "Cleared. AIDE starts fresh.";
  });
}

export async function usageToday(slug: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws, today }) => {
      const { data } = await supabase.from("aide_usage").select("calls").eq("workspace_id", ws.id).eq("day", today).maybeSingle();
      return `${data?.calls ?? 0} AIDE calls today.`;
    },
    LEADS,
  );
}
