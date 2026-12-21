import type { Metadata } from "next";
import Link from "next/link";
import { acceptInvite } from "@/app/actions/auth";
import { ActionForm, Submit } from "@/components/forms";
import { ROLE_LABEL, type Role } from "@/lib/industry";
import { supabaseServer } from "@/lib/supabase/server";
import { currentUser } from "@/lib/workspace";

export const metadata: Metadata = { title: "Join", referrer: "no-referrer" };

type Info = { workspace: string; industry: string; email: string; role: Role; valid: boolean; has_account: boolean } | null;

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = await supabaseServer();
  const [{ data }, user] = await Promise.all([supabase.rpc("invite_info", { p_token: token }), currentUser()]);
  const info = data as Info;
  const here = `/invite/${token}`;

  let body: React.ReactNode;
  if (!info || !info.valid) {
    body = (
      <>
        <h1>This link has run out</h1>
        <p>Invite links work once and last 7 days. Ask whoever sent it for a new one.</p>
      </>
    );
  } else if (user && user.email.toLowerCase() !== info.email) {
    body = (
      <>
        <h1>Join {info.workspace}</h1>
        <p>
          This invite is for {info.email}, and you&apos;re signed in as {user.email}. Sign out, then open the link again.
        </p>
        <form action="/auth/signout" method="post">
          <button className="btn ghost">Sign out</button>
        </form>
      </>
    );
  } else if (user) {
    body = (
      <>
        <h1>Join {info.workspace}</h1>
        <p>You&apos;ll join as {ROLE_LABEL[info.role].toLowerCase()}.</p>
        <ActionForm action={acceptInvite.bind(null, token)} reset={false}>
          <Submit busy="Joining…">Join {info.workspace}</Submit>
        </ActionForm>
      </>
    );
  } else if (info.has_account) {
    body = (
      <>
        <h1>Join {info.workspace}</h1>
        <p>{info.email} already has a login. Sign in with it, and this page will let you join.</p>
        <Link className="btn" href={`/login?next=${encodeURIComponent(here)}`}>
          Sign in as {info.email}
        </Link>
      </>
    );
  } else {
    body = (
      <>
        <h1>Join {info.workspace}</h1>
        <p>
          You&apos;re joining as {ROLE_LABEL[info.role].toLowerCase()}. Choose a password for {info.email}.
        </p>
        <ActionForm action={acceptInvite.bind(null, token)} reset={false}>
          <label className="field">
            Your name
            <input name="name" autoComplete="name" required />
          </label>
          <label className="field">
            Password
            <input name="password" type="password" autoComplete="new-password" minLength={10} required />
            <span className="hint">At least 10 characters.</span>
          </label>
          <label className="field">
            Password again
            <input name="confirm" type="password" autoComplete="new-password" minLength={10} required />
          </label>
          <div className="form-foot">
            <Submit busy="Setting up…">Set password and join</Submit>
          </div>
        </ActionForm>
      </>
    );
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        {body}
      </div>
    </div>
  );
}
