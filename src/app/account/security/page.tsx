import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton } from "@/components/forms";
import { TotpSetup } from "@/components/totp-setup";
import { removeFactor } from "@/lib/act/security";
import { supabaseServer } from "@/lib/supabase/server";
import { currentUser } from "@/lib/workspace";

export const metadata: Metadata = { title: "Two-step sign-in" };

export default async function Security({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next = "" } = await searchParams;
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/account/security")}`);
  const supabase = await supabaseServer();
  const [{ data: factors }, { data: aal }] = await Promise.all([supabase.auth.mfa.listFactors(), supabase.auth.mfa.getAuthenticatorAssuranceLevel()]);
  const apps = factors?.totp ?? [];
  const safe = next.startsWith("/") && !next.startsWith("//") ? next : "";

  return (
    <div className="auth">
      <div className="auth-card wide">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <h1>Two-step sign-in</h1>
        <p className="quiet">
          {user.email}. With two-step sign-in, a password alone can&apos;t open your businesses: signing in also takes the code your phone shows.
        </p>
        {safe && !apps.length ? (
          <p className="notice">
            <strong>This business requires it.</strong> Set it up here, then you&apos;re straight back in.
          </p>
        ) : null}
        {apps.length ? (
          <section className="section">
            <div className="section-head">
              <h2>On</h2>
              <span className="aside">{aal?.currentLevel === "aal2" ? "Signed in with your code" : "Signed in with your password only"}</span>
            </div>
            <ul className="lines">
              {apps.map((f) => (
                <li key={f.id}>
                  <span>
                    {f.friendly_name || "Authenticator app"}
                    <span className="sub">Added {new Date(f.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
                  </span>
                  <span className="end">
                    <ActionButton className="btn ghost small" action={removeFactor.bind(null, f.id)} confirm="Remove this authenticator? Businesses that require two-step sign-in will ask you to set it up again." busy="Removing">
                      Remove
                    </ActionButton>
                  </span>
                </li>
              ))}
            </ul>
            {aal?.currentLevel !== "aal2" ? (
              <p className="small">
                <Link href={`/verify?next=${encodeURIComponent(safe || "/account/security")}`}>Enter your code now</Link> to finish signing in with it.
              </p>
            ) : safe ? (
              <p>
                <Link className="btn" href={safe}>
                  Continue
                </Link>
              </p>
            ) : null}
          </section>
        ) : (
          <section className="section">
            <TotpSetup next={safe} />
          </section>
        )}
        <p className="small quiet" style={{ marginTop: 24 }}>
          <Link href="/">All workspaces</Link>
        </p>
      </div>
    </div>
  );
}
