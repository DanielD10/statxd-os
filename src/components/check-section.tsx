import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { checkSetupLink, connectCheck, refreshCheck } from "@/lib/act/check";
import { checkReady } from "@/lib/check";
import type { Ctx } from "@/lib/workspace";

const STEP: Record<string, string> = {
  setup_parameters: "tax IDs and rates",
  filing_authorization: "the signature to file taxes",
  bank_account: "the bank account",
  company_details: "business details",
  terms_of_service: "Check's terms",
};

/** Payroll taxes deposited and filed for the business, and people paid by direct deposit, through Check. */
export async function CheckSection({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, role } = ctx;
  const { data: s } = await supabase.from("payroll_settings").select("check_company, check_status, check_steps").eq("workspace_id", ws.id).maybeSingle();
  const status = s?.check_status ?? "off";
  const owner = role === "owner";
  return (
    <section className="section" id="taxes-filed" style={{ marginTop: 34 }}>
      <div className="section-head">
        <h2>Taxes paid and filed for you</h2>
        <span className={`tag ${status === "ready" ? "ok" : status === "onboarding" ? "wait" : "off"}`}>{status === "ready" ? "On" : status === "onboarding" ? "Setting up" : "Off"}</span>
      </div>
      <p className="small" style={{ marginTop: 0, maxWidth: "70ch" }}>
        StatXD figures every run either way. With Check, an approved run also goes to Check: it takes the money from the business&rsquo;s bank, pays everyone by direct deposit on payday,
        deposits the federal and Texas payroll taxes, files the 941, 940 and TWC reports, and sends W-2s and 1099s in January.
      </p>
      {ws.is_demo ? (
        <p className="small quiet">The demo doesn&rsquo;t file taxes. A real business sets this up once, in about fifteen minutes.</p>
      ) : !checkReady() ? (
        <p className="small quiet">This switches on once StatXD connects its payroll partner, Check. Until then, the 941 and TWC numbers are on the Taxes page to file yourself.</p>
      ) : status === "off" ? (
        owner ? (
          <ActionForm action={connectCheck.bind(null, ws.slug)} reset={false} className="form tight">
            <p className="small quiet" style={{ margin: 0 }}>
              It uses the legal name and address above. Check then asks for the bank, the federal and state tax IDs, and the owner&rsquo;s signature to file.
            </p>
            <div>
              <Submit className="btn small" busy="Setting up…">
                Set up tax filing with Check
              </Submit>
            </div>
          </ActionForm>
        ) : (
          <p className="small quiet">The owner sets this up.</p>
        )
      ) : (
        <>
          {status === "onboarding" ? (
            <p className="small">
              Check still needs {s?.check_steps?.length ? s.check_steps.map((x) => STEP[x] ?? x.replace(/_/g, " ")).join(", ") : "the setup finished"}.
            </p>
          ) : (
            <p className="small">On. Add each person below and send them their setup link; once they finish it, approved runs can go to Check.</p>
          )}
          <div className="actions">
            {owner && status === "onboarding" ? (
              <ActionForm action={checkSetupLink.bind(null, ws.slug)} reset={false} className="form tight">
                <div>
                  <Submit className="btn small" busy="Opening…">
                    Continue setup with Check
                  </Submit>
                </div>
              </ActionForm>
            ) : null}
            <ActionButton action={refreshCheck.bind(null, ws.slug)} className="btn ghost small" busy="Asking Check…">
              Check where it stands
            </ActionButton>
          </div>
        </>
      )}
    </section>
  );
}
