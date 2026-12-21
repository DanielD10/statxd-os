import type { Metadata } from "next";
import Link from "next/link";
import { bootstrap } from "@/app/actions/auth";
import { ActionForm, Submit } from "@/components/forms";
import { supabaseServer } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Set up" };

export default async function Setup() {
  const supabase = await supabaseServer();
  const { data: open } = await supabase.rpc("setup_open");
  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        {open ? (
          <>
            <h1>Make the admin login</h1>
            <p>This happens once. The setup code is in the project&apos;s settings on Vercel, under SETUP_CODE.</p>
            <ActionForm action={bootstrap} reset={false}>
              <label className="field">
                Setup code
                <input name="code" autoComplete="off" required />
              </label>
              <label className="field">
                Your name
                <input name="name" autoComplete="name" required />
              </label>
              <label className="field">
                Email
                <input name="email" type="email" autoComplete="email" required />
              </label>
              <label className="field">
                Password
                <input name="password" type="password" autoComplete="new-password" minLength={10} required />
                <span className="hint">At least 10 characters.</span>
              </label>
              <div className="form-foot">
                <Submit busy="Setting up…">Make admin login</Submit>
              </div>
            </ActionForm>
          </>
        ) : (
          <>
            <h1>Setup is done</h1>
            <p>The admin login already exists.</p>
            <Link className="btn" href="/login">
              Sign in
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
