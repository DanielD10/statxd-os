import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { issueMaterial, moveJob, saveJob, startEstimate } from "@/lib/act/jobs";
import { InvoiceTag } from "@/components/bits";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import { fullName, money, phone, shortDate, units, when } from "@/lib/format";
import { can, has } from "@/lib/industry";
import { MONEY } from "@/lib/act/run";
import { JobContract } from "@/components/job-contract";
import { JobPhotos } from "@/components/job-photos";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";
import { stagesFor } from "../../_today/contractor";
import { CustomInputs } from "@/components/custom-fields";
import { customFields } from "@/lib/custom";

export const metadata: Metadata = { title: "Job" };

export default async function JobPage({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today } = ctx;
  if (!has(ws.industry, "jobs")) redirect(base);
  const { data: job } = await supabase.from("jobs").select("*, contact:contacts(id, first_name, last_name, phone, email)").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!job) notFound();
  const own = await customFields(ctx, "jobs");
  const ownValues = (job.custom as Record<string, unknown>) ?? {};

  const [{ data: docs }, { data: moves }, { data: items }, { data: crew }] = await Promise.all([
    supabase.from("invoices").select("id, number, kind, status, total, paid, issued_on, due_on, change_order").eq("job_id", id).order("issued_on").order("number"),
    supabase.from("stock_moves").select("id, qty, created_at, item:items(name, unit, cost)").eq("ref_type", "job").eq("ref_id", id).order("created_at", { ascending: false }),
    supabase.from("items").select("id, name, unit, on_hand").eq("workspace_id", ws.id).eq("active", true).gt("on_hand", 0).order("name"),
    supabase.from("staff").select("id, name, title, color").eq("workspace_id", ws.id).eq("active", true).order("created_at"),
  ]);
  const materialCost = (moves ?? []).reduce((s, m) => s + -Number(m.qty) * Number(m.item?.cost ?? 0), 0);
  const invoiced = (docs ?? []).filter((d) => d.kind !== "estimate" && d.status !== "void");
  const billed = invoiced.reduce((s, d) => s + Number(d.total), 0);
  const collected = invoiced.reduce((s, d) => s + Number(d.paid), 0);
  const STAGES = stagesFor(ws.industry);
  const stageIdx = STAGES.findIndex((s) => s.key === job.stage);
  const next = STAGES[stageIdx + 1] && STAGES[stageIdx + 1].key !== "lost" ? STAGES[stageIdx + 1] : null;
  const onCrew = new Set(job.crew ?? []);

  const writing = await writingSetup(ctx, [job.title, job.address]);
  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/jobs`}>
            Jobs
          </Link>
          <h1>{job.title}</h1>
          <p className="lede">
            #{job.number}. {job.contact ? <Link href={`${base}/people/${job.contact.id}`}>{fullName(job.contact)}</Link> : `No ${ctx.words.person} yet`}
            {job.contact?.phone ? `, ${phone(job.contact.phone)}` : ""}
            {job.asset ? `. ${job.asset}` : ""}
            {job.address ? `. ${job.address}` : ""}. <span className="tag">{STAGES[stageIdx]?.label}</span>
          </p>
        </div>
        <div className="actions">
          {next ? (
            <ActionButton action={moveJob.bind(null, slug, id, next.key)} className="btn">
              Move to {next.label.toLowerCase()}
            </ActionButton>
          ) : null}
          {job.stage !== "lost" && job.stage !== "complete" ? (
            <ActionButton action={moveJob.bind(null, slug, id, "lost")} className="btn ghost" confirm={`Mark this ${ctx.words.job?.one ?? "job"} as lost?`}>
              Lost it
            </ActionButton>
          ) : null}
          {job.stage === "lost" ? (
            <ActionButton action={moveJob.bind(null, slug, id, "lead")} className="btn ghost">
              Back to leads
            </ActionButton>
          ) : null}
        </div>
      </div>

      <dl className="figures">
        <div>
          <dt>Value</dt>
          <dd>{money(job.value)}</dd>
        </div>
        <div>
          <dt>{ctx.words.stock} used</dt>
          <dd>{money(materialCost)}</dd>
        </div>
        <div>
          <dt>Billed</dt>
          <dd>{money(billed)}</dd>
        </div>
        <div>
          <dt>Collected</dt>
          <dd>{money(collected)}</dd>
        </div>
      </dl>

      <div className="cols">
        <div style={{ minWidth: 0 }}>
          <section className="section">
            <div className="section-head">
              <h2>Estimates and invoices</h2>
              <span className="actions">
                {(docs ?? []).some((d) => d.kind === "estimate" && d.status === "accepted") ? (
                  <ActionButton action={startEstimate.bind(null, slug, id, true)} className="btn ghost small" busy="Starting…">
                    New change order
                  </ActionButton>
                ) : null}
                <ActionButton action={startEstimate.bind(null, slug, id, false)} className="btn ghost small" busy="Starting…">
                  New estimate
                </ActionButton>
              </span>
            </div>
            <ul className="lines">
              {(docs ?? []).map((d) => (
                <li key={d.id}>
                  <span>
                    <Link href={`${base}/billing/${d.id}`}>
                      {d.change_order ? "Change order" : d.kind === "estimate" ? "Estimate" : "Invoice"} {d.number}
                    </Link>
                    <span className="sub">{shortDate(d.issued_on)}</span>
                  </span>
                  <span className="end">
                    {money(d.total)} <InvoiceTag status={d.status} kind={d.kind} overdue={!!d.due_on && d.due_on < today && d.status === "open"} />
                  </span>
                </li>
              ))}
              {!docs?.length ? <li className="quiet">No estimate yet. Start one, and accepting it makes the invoice.</li> : null}
            </ul>
          </section>

          <JobContract ctx={ctx} slug={slug} jobId={id} canBill={can(ctx.role, MONEY)} />

          <JobPhotos ctx={ctx} slug={slug} jobId={id} customer={job.contact?.first_name ?? null} />

          <section className="section">
            <div className="section-head">
              <h2>Materials sent to this job</h2>
            </div>
            <ul className="lines">
              {(moves ?? []).map((m) => (
                <li key={m.id}>
                  <span>
                    {units(-Number(m.qty), m.item?.unit)} {m.item?.name}
                    <span className="sub">{when(m.created_at, ws.timezone)}</span>
                  </span>
                  <span className="end">{money(-Number(m.qty) * Number(m.item?.cost ?? 0))}</span>
                </li>
              ))}
              {!moves?.length ? <li className="quiet">Nothing sent yet.</li> : null}
            </ul>
            <ActionForm action={issueMaterial.bind(null, slug, id)} className="inline" >
              <label className="field" style={{ flex: "2 1 220px" }}>
                From the stockroom
                <select name="item_id" required>
                  {(items ?? []).map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} ({units(it.on_hand, it.unit)} on hand)
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" style={{ flex: "0 1 100px" }}>
                How many
                <input name="qty" type="number" step="any" min="0.001" required />
              </label>
              <Submit className="btn ghost" busy="Sending…">
                Send to job
              </Submit>
            </ActionForm>
          </section>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Details and crew</h2>
            </div>
            <ActionForm action={saveJob.bind(null, slug, id)} reset={false}>
              <label className="field">
                Job
                <input name="title" defaultValue={job.title} required />
              </label>
              <label className="field">
                Address
                <input name="address" defaultValue={job.address} />
              </label>
              <div className="grid-2">
                <label className="field">
                  Kind
                  <input name="kind" defaultValue={job.kind} />
                </label>
                <label className="field">
                  Value
                  <input name="value" type="number" step="1" min="0" defaultValue={job.value} />
                </label>
              </div>
              <div className="grid-2">
                <label className="field">
                  Starts
                  <input name="starts_on" type="date" defaultValue={job.starts_on ?? ""} />
                </label>
                <label className="field">
                  Done by
                  <input name="ends_on" type="date" defaultValue={job.ends_on ?? ""} />
                </label>
              </div>
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field" style={{ marginBottom: 6 }}>
                  Crew
                </legend>
                {(crew ?? []).map((s) => (
                  <label className="check" key={s.id}>
                    <input type="checkbox" name="crew" value={s.id} defaultChecked={onCrew.has(s.id)} />
                    <span>
                      <span className="swatch" style={{ background: s.color }} />
                      {s.name} <span className="quiet">{s.title}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Writing setup={writing}>
                <WritingArea name="notes" label="Notes" rows={3} defaultValue={job.notes} />
              </Writing>
              <CustomInputs fields={own} values={ownValues} />
              <div className="form-foot">
                <Submit>Save</Submit>
              </div>
            </ActionForm>
          </section>
        </aside>
      </div>
    </>
  );
}
