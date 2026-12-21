import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { addJob } from "@/lib/act/jobs";
import { ActionForm, Submit } from "@/components/forms";
import { fullName, moneyRound, shortDate } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";
import { STAGES } from "../_today/contractor";

export const metadata: Metadata = { title: "Jobs" };

export default async function Jobs({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ new?: string; done?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  if (ws.industry !== "contractor") redirect(base);

  const [{ data: jobs }, { data: people }] = await Promise.all([
    supabase.from("jobs").select("id, number, title, stage, value, kind, address, starts_on, ends_on, contact:contacts(first_name, last_name)").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("first_name").limit(1000),
  ]);
  const all = jobs ?? [];
  const showDone = sp.done === "1";
  const cols = STAGES.filter((s) => (showDone ? true : s.key !== "complete" && s.key !== "lost"));

  return (
    <>
      <div className="head">
        <div>
          <h1>Jobs</h1>
          <p className="lede">From the first call to the punch list. Pick a job to estimate it, crew it and send it materials.</p>
        </div>
        <div className="actions">
          <Link className="btn" href={sp.new ? `${base}/jobs` : `${base}/jobs?new=1`} scroll={false}>
            {sp.new ? "Close" : "Add a job"}
          </Link>
          <Link className="btn ghost" href={showDone ? `${base}/jobs` : `${base}/jobs?done=1`}>
            {showDone ? "Hide finished jobs" : "Show finished and lost"}
          </Link>
        </div>
      </div>

      {sp.new ? (
        <section className="section panel" style={{ marginBottom: 28, maxWidth: 760 }}>
          <ActionForm action={addJob.bind(null, slug)}>
            <div className="grid-2">
              <label className="field">
                Job
                <input name="title" required placeholder="Full roof replacement" />
              </label>
              <label className="field">
                Client
                <select name="contact_id" defaultValue="">
                  <option value="">Not on file yet</option>
                  {(people ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {fullName(p)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid-3">
              <label className="field">
                Address
                <input name="address" />
              </label>
              <label className="field">
                Kind
                <input name="kind" placeholder="Roofing" />
              </label>
              <label className="field">
                Rough value
                <input name="value" type="number" step="1" min="0" />
              </label>
            </div>
            <label className="field">
              Notes
              <textarea name="notes" rows={2} placeholder="Hail damage on the north slope, insurance claim open" />
            </label>
            <div className="form-foot">
              <Submit busy="Adding…">Add as a lead</Submit>
            </div>
          </ActionForm>
        </section>
      ) : null}

      <div className="board" style={{ "--cols": cols.length } as CSSProperties}>
        {cols.map((s) => {
          const list = all.filter((j) => j.stage === s.key);
          return (
            <section className="board-col" key={s.key} aria-label={s.label}>
              <h2>
                {s.label}{" "}
                <span>
                  {list.length}, {moneyRound(list.reduce((t, j) => t + Number(j.value), 0))}
                </span>
              </h2>
              {list.map((j) => (
                <Link className="ticket" href={`${base}/jobs/${j.id}`} key={j.id}>
                  <div className="ticket-top">
                    <b>{j.title}</b>
                    <span className="meta">#{j.number}</span>
                  </div>
                  <p className="meta" style={{ marginTop: 4 }}>
                    {fullName(j.contact) || "No client yet"}
                    {j.address ? `, ${j.address}` : ""}
                  </p>
                  <div className="ticket-top" style={{ marginTop: 8 }}>
                    <span className="meta">{j.starts_on ? `${shortDate(j.starts_on)}${j.ends_on ? ` to ${shortDate(j.ends_on)}` : ""}` : j.kind}</span>
                    <span>{Number(j.value) > 0 ? moneyRound(j.value) : <span className="meta">not priced yet</span>}</span>
                  </div>
                </Link>
              ))}
              {!list.length ? <p className="empty">None.</p> : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
