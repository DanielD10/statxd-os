import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { saveFee, savePayer, saveProfile, saveRate } from "@/lib/act/claims";
import { ActionForm, Submit } from "@/components/forms";
import { money } from "@/lib/format";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Billing setup" };

const KINDS = [
  ["commercial", "Commercial"],
  ["medicare", "Medicare"],
  ["medicaid", "Medicaid"],
  ["tricare", "TRICARE"],
  ["workers_comp", "Workers' comp"],
  ["other", "Other"],
] as const;

export default async function Setup({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ payer?: string }> }) {
  const { ws: slug } = await params;
  const { payer: payerParam } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base } = ctx;
  if (ws.industry !== "clinic") redirect(base);
  requireRole(ctx, ["owner", "manager", "billing"]);

  const [{ data: profile }, { data: payers }, { data: fees }] = await Promise.all([
    supabase.from("billing_profiles").select("*").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("payers").select("*").eq("workspace_id", ws.id).order("name"),
    supabase.from("fee_schedule").select("*").eq("workspace_id", ws.id).order("code"),
  ]);
  const payer = (payers ?? []).find((p) => p.id === payerParam) ?? (payers ?? [])[0];
  const { data: rates } = payer ? await supabase.from("payer_rates").select("code, allowed").eq("payer_id", payer.id) : { data: [] };
  const rate = new Map((rates ?? []).map((r) => [r.code, Number(r.allowed)]));
  const p = profile;

  return (
    <>
      <div className="head">
        <div>
          <p className="small quiet">
            <Link href={`${base}/claims`}>Claims</Link>
          </p>
          <h1>Billing setup</h1>
          <p className="lede">Who the practice bills as, the insurers it bills, what it charges, and what each insurer agreed to pay.</p>
        </div>
      </div>

      <div className="cols even">
        <section className="section">
          <div className="section-head">
            <h2>The practice</h2>
            <span className="aside">Boxes 25, 32 and 33 on the claim</span>
          </div>
          <ActionForm action={saveProfile.bind(null, slug)} reset={false}>
            <label className="field">
              Legal name
              <input name="legal_name" required defaultValue={p?.legal_name ?? ws.name} />
            </label>
            <div className="grid-3">
              <label className="field">
                Group NPI
                <input name="npi" inputMode="numeric" defaultValue={p?.npi ?? ""} />
              </label>
              <label className="field">
                Tax ID (EIN)
                <input name="tin" defaultValue={p?.tin ?? ""} placeholder="74-1234567" />
              </label>
              <label className="field">
                Taxonomy
                <input name="taxonomy" defaultValue={p?.taxonomy ?? ""} placeholder="207Q00000X" />
              </label>
            </div>
            <label className="field">
              Billing address
              <input name="address" defaultValue={p?.address ?? ""} />
            </label>
            <div className="grid-3">
              <label className="field">
                City
                <input name="city" defaultValue={p?.city ?? ""} />
              </label>
              <label className="field">
                State
                <input name="state" maxLength={2} defaultValue={p?.state ?? "TX"} />
              </label>
              <label className="field">
                ZIP+4
                <input name="zip" defaultValue={p?.zip ?? ""} placeholder="78229-3801" />
              </label>
            </div>
            <fieldset className="choice-set">
              <legend>How claims go out</legend>
              <label className="check">
                <input type="radio" name="clearinghouse" value="stedi" defaultChecked={p?.clearinghouse === "stedi"} />
                <span>
                  Straight to the clearinghouse
                  <span className="hint">StatXD sends each claim through Stedi, checks where it stands with the insurer, and posts payments each morning. No files to move.</span>
                </span>
              </label>
              <label className="check">
                <input type="radio" name="clearinghouse" value="file" defaultChecked={p?.clearinghouse !== "stedi"} />
                <span>
                  As files for your own clearinghouse
                  <span className="hint">Download each batch, upload it to them, and post the payment files they send back.</span>
                </span>
              </label>
            </fieldset>
            <div className="grid-3">
              <label className="field">
                Your clearinghouse ID
                <input name="submitter_id" defaultValue={p?.submitter_id ?? ""} />
                <span className="hint">For files: they give you this</span>
              </label>
              <label className="field">
                Clearinghouse receiver ID
                <input name="receiver_id" defaultValue={p?.receiver_id ?? ""} />
              </label>
              <label className="field">
                Clearinghouse name
                <input name="receiver_name" defaultValue={p?.receiver_name ?? ""} />
              </label>
            </div>
            <div className="grid-2">
              <label className="field">
                Billing phone
                <input name="phone" defaultValue={p?.phone ?? ws.phone ?? ""} />
              </label>
              <label className="field">
                Self-pay discount, %
                <input name="self_pay_discount" inputMode="decimal" defaultValue={String(p?.self_pay_discount ?? 0)} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="test_mode" defaultChecked={p?.test_mode ?? true} />
              <span>Send claim files marked as tests, until the clearinghouse says you&rsquo;re live</span>
            </label>
            <div className="form-foot">
              <Submit>Save</Submit>
            </div>
          </ActionForm>
        </section>

        <section className="section">
          <div className="section-head">
            <h2>Insurers</h2>
          </div>
          <ul className="lines">
            {(payers ?? []).map((py) => (
              <li key={py.id} style={{ display: "block" }}>
                <details className="fold" style={{ margin: 0 }}>
                  <summary style={{ margin: 0 }}>
                    {py.name}{" "}
                    <span className="quiet small">
                      {py.payer_code ? `payer ID ${py.payer_code}` : "no payer ID"}, {py.timely_days}-day filing limit
                    </span>
                  </summary>
                  <PayerForm action={savePayer.bind(null, slug, py.id)} payer={py} />
                </details>
              </li>
            ))}
          </ul>
          <details className="fold">
            <summary>Add an insurer</summary>
            <PayerForm action={savePayer.bind(null, slug, null)} />
          </details>
        </section>
      </div>

      <div className="cols even">
        <section className="section">
          <div className="section-head">
            <h2>Fee schedule</h2>
            <span className="aside">What the practice charges, before any contract</span>
          </div>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Description</th>
                  <th className="num">Charge</th>
                </tr>
              </thead>
              <tbody>
                {(fees ?? []).map((f) => (
                  <tr key={f.id}>
                    <td>
                      <strong>{f.code}</strong>
                    </td>
                    <td>{f.description}</td>
                    <td className="num">
                      <ActionForm action={saveFee.bind(null, slug)} className="inline-edit" reset={false}>
                        <input type="hidden" name="code" value={f.code} />
                        <input type="hidden" name="description" value={f.description} />
                        <input name="charge" defaultValue={String(f.charge)} aria-label={`Charge for ${f.code}`} inputMode="decimal" />
                        <Submit className="btn small ghost">Save</Submit>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="fold">
            <summary>Add a code</summary>
            <ActionForm action={saveFee.bind(null, slug)}>
              <div className="grid-3">
                <label className="field">
                  CPT or HCPCS code
                  <input name="code" required />
                </label>
                <label className="field">
                  Description
                  <input name="description" required />
                </label>
                <label className="field">
                  Charge
                  <input name="charge" required inputMode="decimal" />
                </label>
              </div>
              <div className="form-foot">
                <Submit>Add code</Submit>
              </div>
            </ActionForm>
          </details>
          <p className="small quiet" style={{ marginTop: 10 }}>Descriptions are yours. Official CPT descriptions need a license from the AMA.</p>
        </section>

        <section className="section">
          <div className="section-head">
            <h2>Contracted rates</h2>
            <span className="aside">So an underpayment shows up on the claim</span>
          </div>
          <nav className="actions" aria-label="Insurer" style={{ marginBottom: 12 }}>
            {(payers ?? []).map((py) => (
              <Link key={py.id} href={`${base}/claims/setup?payer=${py.id}`} className={`btn small ${py.id === payer?.id ? "" : "ghost"}`} aria-current={py.id === payer?.id ? "page" : undefined}>
                {py.name}
              </Link>
            ))}
          </nav>
          {payer ? (
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th className="num">Your charge</th>
                    <th className="num">{payer.name} allows</th>
                  </tr>
                </thead>
                <tbody>
                  {(fees ?? []).map((f) => (
                    <tr key={f.id}>
                      <td>
                        <strong>{f.code}</strong>
                      </td>
                      <td className="num">{money(f.charge)}</td>
                      <td className="num">
                        <ActionForm action={saveRate.bind(null, slug, payer.id)} className="inline-edit" reset={false}>
                          <input type="hidden" name="code" value={f.code} />
                          <input name="allowed" defaultValue={rate.has(f.code) ? String(rate.get(f.code)) : ""} aria-label={`${payer.name} rate for ${f.code}`} inputMode="decimal" placeholder="not covered" />
                          <Submit className="btn small ghost">Save</Submit>
                        </ActionForm>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">Add an insurer first.</p>
          )}
        </section>
      </div>
    </>
  );
}

function PayerForm({ action, payer }: { action: (fd: FormData) => Promise<import("@/lib/actions").Result>; payer?: { name: string; payer_code: string; kind: string; timely_days: number; phone: string | null } }) {
  return (
    <ActionForm action={action} reset={!payer}>
      <label className="field">
        Name
        <input name="name" required defaultValue={payer?.name ?? ""} />
      </label>
      <div className="grid-3">
        <label className="field">
          Electronic payer ID
          <input name="payer_code" defaultValue={payer?.payer_code ?? ""} />
        </label>
        <label className="field">
          Kind
          <select name="kind" defaultValue={payer?.kind ?? "commercial"}>
            {KINDS.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Filing limit, days
          <input name="timely_days" inputMode="numeric" defaultValue={String(payer?.timely_days ?? 90)} />
        </label>
      </div>
      <label className="field">
        Provider services phone
        <input name="phone" defaultValue={payer?.phone ?? ""} />
      </label>
      <div className="form-foot">
        <Submit>{payer ? "Save" : "Add insurer"}</Submit>
      </div>
    </ActionForm>
  );
}
