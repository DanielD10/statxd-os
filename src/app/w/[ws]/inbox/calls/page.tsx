import type { Metadata } from "next";
import Link from "next/link";
import { fullName, phone, when } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";

export const metadata: Metadata = { title: "Calls" };

const OUTCOME: Record<string, [string, string]> = {
  booked: ["Booked", "ok"],
  moved: ["Moved", "ok"],
  cancelled: ["Cancelled", "wait"],
  message: ["Took a message", "wait"],
  transferred: ["Sent to the desk", "wait"],
  answered: ["Answered", "ok"],
  hung_up: ["Hung up", "off"],
};

type Call = {
  id: string;
  from_number: string;
  lang: string;
  status: string;
  outcome: string | null;
  practice: boolean;
  summary: string;
  seconds: number | null;
  started_at: string;
  transcript: { who: string; text: string }[];
  contact: { id: string; first_name: string; last_name: string } | null;
};

export default async function Calls({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ open?: string }> }) {
  const { ws: slug } = await params;
  const { open } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  const { data, error } = await supabase
    .from("calls")
    .select("id, from_number, lang, status, outcome, practice, summary, seconds, started_at, transcript, contact:contacts(id, first_name, last_name)")
    .eq("workspace_id", ws.id)
    .order("started_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message);
  const calls = (data ?? []) as unknown as Call[];
  const live = calls.filter((c) => c.status === "live" && !c.practice).length;

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/inbox`}>
            Inbox
          </Link>
          <h1>Calls</h1>
          <p className="lede">
            Every call AIDE answered, newest first, with what happened and what was said.{live ? ` ${live} on the line now.` : ""}{" "}
            <Link href={`${base}/settings#phone`}>Receptionist settings</Link>
          </p>
        </div>
      </div>
      {calls.length ? (
        <ul className="calls">
          {calls.map((c) => {
            const [label, tone] = c.status === "live" ? ["On the line", "wait"] : OUTCOME[c.outcome ?? "hung_up"] ?? ["Answered", "ok"];
            const who = c.contact ? fullName(c.contact) : c.from_number ? phone(c.from_number) : c.practice ? "Practice call" : "Unknown number";
            return (
              <li key={c.id}>
                <details open={open === c.id}>
                  <summary>
                    <span className="call-who">
                      {c.contact ? <Link href={`${base}/people/${c.contact.id}`}>{who}</Link> : who}
                      {c.practice && c.contact ? <span className="tag off">Practice</span> : null}
                      {c.lang === "es" ? <span className="tag">Español</span> : null}
                    </span>
                    <span className={`tag ${tone}`}>{label}</span>
                    <span className="call-when">
                      {when(c.started_at, ws.timezone)}
                      {c.seconds ? `, ${Math.max(1, Math.round(c.seconds / 60))} min` : ""}
                    </span>
                  </summary>
                  {c.summary ? <p className="call-summary">{c.summary}</p> : null}
                  <ol className="call-lines">
                    {c.transcript.map((t, i) => (
                      <li key={i} className={t.who}>
                        <span className="who">{t.who === "aide" ? "AIDE" : "Caller"}</span>
                        {t.text}
                      </li>
                    ))}
                  </ol>
                </details>
                {!c.summary && c.transcript.length > 1 ? <p className="small quiet call-first">{c.transcript.find((t) => t.who === "caller")?.text}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="empty">
          No calls yet. Turn the receptionist on and try a practice call in <Link href={`${base}/settings#phone`}>Settings</Link>.
        </p>
      )}
    </>
  );
}
