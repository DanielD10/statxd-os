import Link from "next/link";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { setIdle, setRequireMfa } from "@/lib/act/security";
import { ROLE_LABEL, type Role } from "@/lib/industry";
import type { Ctx } from "@/lib/workspace";

/** Settings: two-step sign-in, idle sign-out, and taking all the data out. */
export async function SecuritySettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, role } = ctx;
  const { data } = await supabase.rpc("mfa_members", { p_ws: ws.id });
  const team = (data ?? []) as unknown as { user_id: string; name: string; role: Role; mfa: boolean }[];
  const without = team.filter((m) => !m.mfa);
  const owner = role === "owner";
  return (
    <section className="section" id="security">
      <div className="section-head">
        <h2>Sign-in and security</h2>
        <Link className="aside" href={`/account/security?next=${encodeURIComponent(`/w/${ws.slug}/settings#security`)}`}>
          Your two-step sign-in
        </Link>
      </div>
      <p className="small quiet" style={{ marginTop: 0 }}>
        {ws.require_mfa
          ? "Two-step sign-in is required: the database itself won't show this business to anyone who signed in with only a password."
          : "Two-step sign-in is optional. Requiring it means a stolen password alone can't open this business."}
        {ws.industry === "clinic" ? " The HIPAA checklist expects it for everyone who can open a chart." : ""}
      </p>
      <ul className="lines">
        {team.map((m) => (
          <li key={m.user_id}>
            <span>
              {m.name || "Team member"}
              <span className="sub">{ROLE_LABEL[m.role]}</span>
            </span>
            <span className={`end tag ${m.mfa ? "ok" : "off"}`}>{m.mfa ? "Two-step on" : "Password only"}</span>
          </li>
        ))}
      </ul>
      {owner && !ws.is_demo ? (
        <div className="form-foot">
          {ws.require_mfa ? (
            <ActionButton className="btn ghost" action={setRequireMfa.bind(null, ws.slug, false)} confirm="Make two-step sign-in optional again?">
              Stop requiring it
            </ActionButton>
          ) : (
            <ActionButton
              className="btn"
              action={setRequireMfa.bind(null, ws.slug, true)}
              confirm={without.length ? `${without.length} of the team will be asked to set it up the next time they open the business. Require it now?` : "Require two-step sign-in for everyone?"}
            >
              Require two-step sign-in
            </ActionButton>
          )}
        </div>
      ) : null}
      <ActionForm action={setIdle.bind(null, ws.slug)} reset={false}>
        <label className="field" style={{ maxWidth: 360 }}>
          Sign people out when they walk away
          <select name="idle" defaultValue={ws.idle_minutes ? String(ws.idle_minutes) : ""}>
            {ws.industry !== "clinic" ? <option value="">Never</option> : null}
            {[5, 10, 15, 30, ...(ws.industry === "clinic" ? [] : [60, 120])].map((m) => (
              <option key={m} value={m}>
                After {m} idle minutes
              </option>
            ))}
          </select>
        </label>
        <div className="form-foot">
          <Submit className="btn ghost">Save</Submit>
        </div>
      </ActionForm>
      {owner ? (
        <p className="small">
          <a href={`/w/${ws.slug}/settings/export`} download>
            Download everything
          </a>
          <span className="quiet">: every record this business has in StatXD, as spreadsheets in one zip file. It&apos;s yours; the download is logged.</span>
        </p>
      ) : null}
    </section>
  );
}
