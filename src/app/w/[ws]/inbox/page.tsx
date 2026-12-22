import type { Metadata } from "next";
import Link from "next/link";
import { connectPhoneLine, markHandled, postTeam } from "@/lib/act/aide";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { OutboxList } from "@/components/outbox-list";
import { ReplyBox } from "@/components/reply-box";
import { aideReady } from "@/lib/aide/claude";
import { fullName, when } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "Inbox" };

type Msg = { id: string; contact_id: string | null; direction: string; body: string; by_aide: boolean; channel: string; status: string; done_at: string | null; created_at: string };

const VIA: Record<string, string> = { sms: "text", email: "email", web: "website", phone: "call", note: "note" };

export default async function Inbox({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ c?: string; team?: string; out?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, role, words } = ctx;
  const team = sp.team === "1";
  const out = sp.out === "1";
  const [{ data: recent }, { data: posts }, { data: line }] = await Promise.all([
    supabase.from("messages").select("id, contact_id, direction, body, by_aide, channel, status, done_at, created_at").eq("workspace_id", ws.id).not("contact_id", "is", null).order("created_at", { ascending: false }).limit(600),
    team ? supabase.from("team_posts").select("*").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(60) : Promise.resolve({ data: null }),
    supabase.rpc("inbound_connected", { p_ws: ws.id }),
  ]);
  // One thread per person, newest conversation first.
  const threads = new Map<string, Msg[]>();
  for (const m of (recent ?? []) as Msg[]) {
    const list = threads.get(m.contact_id!) ?? [];
    list.push(m);
    threads.set(m.contact_id!, list);
  }
  const ids = [...threads.keys()];
  const { data: people } = ids.length ? await supabase.from("contacts").select("id, first_name, last_name, phone, email, lang").in("id", ids.slice(0, 200)) : { data: [] };
  const who = new Map((people ?? []).map((p) => [p.id, p]));
  const rows = ids
    .filter((id) => who.has(id))
    .map((id) => {
      const list = threads.get(id)!;
      const last = list[0];
      return { id, last, waiting: last.direction === "in" && !last.done_at, count: list.length };
    });
  const waiting = rows.filter((r) => r.waiting);
  const open = sp.c && threads.has(sp.c) ? sp.c : !team && !out ? (waiting[0]?.id ?? rows[0]?.id) : undefined;
  const thread = open ? [...threads.get(open)!].reverse() : [];
  const person = open ? who.get(open) : undefined;
  const ready = aideReady();

  const writing = await writingSetup(ctx, []);
  return (
    <>
      <div className="head">
        <div>
          <h1>Inbox</h1>
          <p className="lede">
            Every conversation with your {words.people.toLowerCase()} in one place, and the team board.{" "}
            {waiting.length ? `${waiting.length} waiting on a reply.` : "Nothing waiting on a reply."}
          </p>
        </div>
        <nav className="actions" aria-label="Inbox">
          <Link href={`${base}/inbox`} className={`btn small ${team || out ? "ghost" : ""}`} aria-current={!team && !out ? "page" : undefined}>
            Conversations
          </Link>
          <Link href={`${base}/inbox?out=1`} className={`btn small ${out ? "" : "ghost"}`} aria-current={out ? "page" : undefined}>
            Going out
          </Link>
          <Link href={`${base}/inbox?team=1`} className={`btn small ${team ? "" : "ghost"}`} aria-current={team ? "page" : undefined}>
            Team board
          </Link>
          <Link href={`${base}/inbox/calls`} className="btn small ghost">
            Calls
          </Link>
        </nav>
      </div>

      {out ? (
        <OutboxList ctx={ctx} />
      ) : team ? (
        <div className="cols">
          <section className="section" style={{ minWidth: 0 }}>
            <ActionForm action={postTeam.bind(null, slug)}>
              <Writing setup={writing}>
                <WritingArea name="body" label="Post to everyone here" rows={3} maxLength={2000} required />
              </Writing>
              <div className="form-foot">
                <Submit>Post</Submit>
              </div>
            </ActionForm>
            <ul className="board">
              {(posts ?? []).map((p) => (
                <li key={p.id}>
                  <span className="small quiet">
                    {p.name || "Someone"}
                    {p.by_aide ? ", drafted with AIDE" : ""}, {when(p.created_at, ws.timezone)}
                  </span>
                  <p>{p.body}</p>
                </li>
              ))}
              {!posts?.length ? <li className="empty">Nothing posted yet. Shift changes, reminders, a heads-up about a customer: it all goes here.</li> : null}
            </ul>
          </section>
        </div>
      ) : (
        <div className={`inbox ${sp.c ? "picked" : ""}`}>
          <ul className="threads" aria-label="Conversations">
            {rows.map((r) => {
              const p = who.get(r.id)!;
              return (
                <li key={r.id} className={`${r.id === open ? "on" : ""} ${r.waiting ? "waiting" : ""}`}>
                  <Link href={`${base}/inbox?c=${r.id}`} aria-current={r.id === open ? "true" : undefined}>
                    <span className="thread-who">
                      {fullName(p)}
                      {r.waiting ? <span className="mark small">waiting</span> : null}
                    </span>
                    <span className="thread-last">
                      {r.last.direction === "out" ? (r.last.by_aide ? "AIDE: " : "You: ") : ""}
                      {r.last.body}
                    </span>
                    <span className="thread-when">{when(r.last.created_at, ws.timezone)}</span>
                  </Link>
                </li>
              );
            })}
            {!rows.length ? <li className="empty">No conversations yet.</li> : null}
          </ul>

          <section className="conversation" aria-label="Conversation">
            <Link href={`${base}/inbox`} className="back-to-threads small">
              All conversations
            </Link>
            {person ? (
              <>
                <div className="section-head">
                  <h2>
                    <Link href={`${base}/people/${person.id}`}>{fullName(person)}</Link>
                  </h2>
                  <span className="aside">
                    {[person.phone ? person.phone.replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3") : "", person.email ?? "", person.lang === "es" ? "Spanish" : ""].filter(Boolean).join(", ")}
                  </span>
                </div>
                <ol className="bubbles">
                  {thread.map((m) => (
                    <li key={m.id} className={m.direction === "in" ? "in" : "out"}>
                      <p>{m.body}</p>
                      <span className="small quiet">
                        {m.direction === "in" ? `${person.first_name} by ${VIA[m.channel] ?? m.channel}` : m.by_aide ? "AIDE" : "Team"}, {when(m.created_at, ws.timezone)}
                        {m.direction === "out" && m.status === "logged" ? ", saved, not sent" : m.status === "failed" ? ", didn't send" : ""}
                      </span>
                    </li>
                  ))}
                </ol>
                <ReplyBox slug={slug} contactId={person.id} canEmail={Boolean(person.email)} ready={ready} writing={writing} />
                {thread.length && thread[thread.length - 1].direction === "in" && !thread[thread.length - 1].done_at ? (
                  <ActionButton action={markHandled.bind(null, slug, person.id)} className="linkish small">
                    Handled without a reply
                  </ActionButton>
                ) : null}
              </>
            ) : (
              <p className="empty">Pick a conversation.</p>
            )}
          </section>
        </div>
      )}

      {role === "owner" && !team && !out ? (
        <section className="section" style={{ marginTop: 28 }}>
          <div className="section-head">
            <h2>Texts coming in</h2>
            <span className="aside">{line ? "Connected" : "Not connected yet"}</span>
          </div>
          <p className="small quiet" style={{ marginBottom: 10 }}>
            Point your business number&rsquo;s incoming texts at StatXD and they land here, filed under the customer who sent them. Replies go out through the same number.
          </p>
          <ActionForm action={connectPhoneLine.bind(null, slug)} className="form inline">
            <Submit className="btn ghost small">{line ? "Make a new webhook address" : "Connect the phone line"}</Submit>
          </ActionForm>
        </section>
      ) : null}
    </>
  );
}
