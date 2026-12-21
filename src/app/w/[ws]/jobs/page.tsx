import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { addJob } from "@/lib/act/jobs";
import { ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { fullName, moneyRound, shortDate } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";
import { stagesFor } from "../_today/contractor";

export const metadata: Metadata = { title: "Jobs" };

const EXAMPLE: Record<string, { title: string; kind: string; asset?: string; notes: string }> = {
  contractor: { title: "Full roof replacement", kind: "Roofing", notes: "Hail damage on the north slope, insurance claim open" },
  auto: { title: "Brakes grinding, front", kind: "Brakes", asset: "2017 Honda Accord, 84,200 mi", notes: "Customer waiting. Check rotors before quoting" },
  home_services: { title: "No cooling upstairs", kind: "HVAC", asset: "Carrier 3-ton condenser, 2014", notes: "Dog in the backyard. Gate code 4412" },
};

export default async function Jobs({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ new?: string; done?: string }> }) {
  const { ws: slug } = await params;
  const sp = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, words } = ctx;
  if (!has(ws.industry, "jobs")) redirect(base);
  const job = words.job ?? { one: "job", many: "jobs" };
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  const eg = EXAMPLE[ws.industry] ?? EXAMPLE.contractor;

  const [{ data: jobs }, { data: people }] = await Promise.all([
    supabase.from("jobs").select("id, number, title, stage, value, kind, address, asset, starts_on, ends_on, contact:contacts(first_name, last_name)").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.from("contacts").select("id, first_name, last_name").eq("workspace_id", ws.id).eq("archived", false).order("first_name").limit(1000),
  ]);
  const all = jobs ?? [];
  const showDone = sp.done === "1";
  const cols = stagesFor(ws.industry).filter((s) => (showDone ? true : s.key !== "complete" && s.key !== "lost"));

  const writing = await writingSetup(ctx, [...(people ?? []).map((x) => `${x.first_name} ${x.last_name}`)]);
  return (
    <>
      <div className="head">
        <div>
          <h1>{cap(job.many)}</h1>
          <p className="lede">From the first call to done. Pick one to estimate it, put people on it and send it {words.stock.toLowerCase()}.</p>
        </div>
        <div className="actions">
          <Link className="btn" href={sp.new ? `${base}/jobs` : `${base}/jobs?new=1`} scroll={false}>
            {sp.new ? "Close" : `Add a ${job.one}`}
          </Link>
          <Link className="btn ghost" href={showDone ? `${base}/jobs` : `${base}/jobs?done=1`}>
            {showDone ? `Hide finished ${job.many}` : "Show finished and lost"}
          </Link>
        </div>
      </div>

      {sp.new ? (
        <section className="section panel" style={{ marginBottom: 28, maxWidth: 760 }}>
          <ActionForm action={addJob.bind(null, slug)}>
            <div className="grid-2">
              <label className="field">
                {cap(job.one)}
                <input name="title" required placeholder={eg.title} />
              </label>
              <label className="field">
                {cap(words.person)}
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
              {job.asset ? (
                <label className="field">
                  {job.asset}
                  <input name="asset" placeholder={eg.asset} />
                </label>
              ) : (
                <label className="field">
                  Address
                  <input name="address" />
                </label>
              )}
              <label className="field">
                Kind
                <input name="kind" placeholder={eg.kind} />
              </label>
              <label className="field">
                Rough value
                <input name="value" type="number" step="1" min="0" />
              </label>
            </div>
            <Writing setup={writing}>
              <WritingArea name="notes" label="Notes" rows={2} placeholder={eg.notes} />
            </Writing>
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
                    {fullName(j.contact) || `No ${words.person} yet`}
                    {j.asset ? `, ${j.asset}` : j.address ? `, ${j.address}` : ""}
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
