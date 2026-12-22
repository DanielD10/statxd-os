import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionForm, Submit } from "@/components/forms";
import { verifyCode } from "@/lib/act/security";
import { supabaseServer } from "@/lib/supabase/server";
import { currentUser } from "@/lib/workspace";

export const metadata: Metadata = { title: "Your code" };

export default async function Verify({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next = "/" } = await searchParams;
  const safe = next.startsWith("/") && !next.startsWith("//") ? next : "/";
  if (!(await currentUser())) redirect(`/login?next=${encodeURIComponent(safe)}`);
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.mfa.listFactors();
  if (!data?.totp?.length) redirect(`/account/security?next=${encodeURIComponent(safe)}`);
  return (
    <div className="auth">
      <div className="auth-card">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <h1>Your code</h1>
        <p className="quiet">Open your authenticator app and enter the 6-digit code for StatXD OS.</p>
        <ActionForm action={verifyCode} reset={false}>
          <input type="hidden" name="next" value={safe} />
          <label className="field">
            Code
            <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required autoFocus />
          </label>
          <div className="form-foot">
            <Submit busy="Checking…">Continue</Submit>
          </div>
        </ActionForm>
        <p className="quiet small" style={{ marginTop: 28 }}>
          Lost your phone? Ask the owner of your business to remove you and invite you again, or contact StatXD support.
        </p>
      </div>
    </div>
  );
}
