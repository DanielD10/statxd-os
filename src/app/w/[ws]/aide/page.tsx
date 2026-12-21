import type { Metadata } from "next";
import { clearAide } from "@/lib/act/aide";
import { AideChat, type AideMessage } from "@/components/aide-chat";
import { ActionButton } from "@/components/forms";
import { aideReady } from "@/lib/aide/claude";
import { agreements, aiAllowed } from "@/lib/baa";
import { has } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "AIDE" };

export default async function Aide({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, user, role } = ctx;
  const { data } = await supabase.from("aide_messages").select("id, role, body, actions, created_at").eq("workspace_id", ws.id).eq("user_id", user.id).order("created_at", { ascending: false }).limit(40);
  const initial = ((data ?? []).reverse() as unknown as AideMessage[]).map((m) => ({ ...m, actions: m.actions ?? [] }));
  const i = ws.industry;
  const lead = role === "owner" || role === "manager";
  const starters = [
    "What needs my attention today?",
    ...(has(i, "schedule") ? ["Who's booked tomorrow morning?", "Find an opening for a new customer this week"] : []),
    ...(has(i, "production") ? ["Why is production down, and which wells?", "Which wells need a visit first today?"] : []),
    ...(has(i, "field") ? ["What's signed but not billed?"] : []),
    ...(has(i, "jobs") ? ["Which jobs are running behind?"] : []),
    ...(i === "restaurant" ? ["What's selling best this month?"] : []),
    "Who owes us money, and how late is it?",
    ...(lead ? ["When's the next payday, and what will it cost?"] : []),
  ].slice(0, 6);
  const ready = aideReady() && aiAllowed(ws, await agreements(supabase));

  return (
    <>
      <div className="head">
        <div>
          <h1>AIDE</h1>
          <p className="lede">Your office assistant. It reads what you&rsquo;re allowed to see, answers in plain words, and drafts the texts, bookings and notes for you to approve.</p>
        </div>
        {initial.length ? (
          <div className="actions">
            <ActionButton action={clearAide.bind(null, slug)} className="btn ghost small" confirm="Clear your conversation with AIDE?">
              Start over
            </ActionButton>
          </div>
        ) : null}
      </div>
      {!aideReady() ? (
        <p className="notice">
          <strong>AIDE is off.</strong> It turns on when the server has an Anthropic API key (ANTHROPIC_API_KEY in the hosting settings).
        </p>
      ) : !ready ? (
        <p className="notice">
          <strong>AIDE is paused for this clinic.</strong> Real patient records are in, so it waits for StatXD&rsquo;s agreement (BAA) with its AI provider to be signed.
        </p>
      ) : null}
      <AideChat slug={slug} initial={initial} starters={starters} ready={ready} />
    </>
  );
}
