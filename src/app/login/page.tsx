import type { Metadata } from "next";
import Link from "next/link";
import { signIn } from "@/app/actions/auth";
import { ActionForm, Submit } from "@/components/forms";

export const metadata: Metadata = { title: "Sign in" };

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; idle?: string }> }) {
  const { next = "/", idle } = await searchParams;
  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <h1>Sign in</h1>
        {idle ? <p className="notice">You were signed out after a while with no activity, to keep the screen private.</p> : null}
        <ActionForm action={signIn} reset={false}>
          <input type="hidden" name="next" value={next} />
          <label className="field">
            Email
            <input name="email" type="email" autoComplete="email" required autoFocus />
          </label>
          <label className="field">
            Password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          <div className="form-foot">
            <Submit busy="Signing in…">Sign in</Submit>
          </div>
        </ActionForm>
        <p className="quiet small" style={{ marginTop: 28 }}>
          New here? Your invite link sets up your login. Lost your password? Ask the owner of your workspace for a new invite.
        </p>
      </div>
    </div>
  );
}
