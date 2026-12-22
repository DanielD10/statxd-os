import type { Metadata } from "next";
import Link from "next/link";
import { aideReady } from "@/lib/aide/claude";
import { nowMs } from "@/lib/format";
import { stripeReady } from "@/lib/stripe";
import { supabasePublic } from "@/lib/supabase/public";

export const metadata: Metadata = { title: "Status" };
export const dynamic = "force-dynamic";

type Check = { name: string; state: "up" | "slow" | "down" | "off"; note: string };

const LABEL: Record<Check["state"], string> = { up: "Working", slow: "Slow", down: "Down", off: "Not switched on" };
const TONE: Record<Check["state"], string> = { up: "ok", slow: "wait", down: "bad", off: "off" };

/** Is StatXD working right now: checked live each time this page loads. */
export default async function Status() {
  const checks: Check[] = [{ name: "The app", state: "up", note: "This page loaded." }];
  const t0 = nowMs();
  const { data, error } = await supabasePublic().rpc("status_ping");
  const ms = nowMs() - t0;
  checks.push(
    error
      ? { name: "The database", state: "down", note: "It didn't answer. Records can't be read or saved right now." }
      : { name: "The database", state: ms > 1500 ? "slow" : "up", note: `Answered in ${ms.toLocaleString()} ms.` },
  );
  const waiting = Number((data as { outbox_waiting?: number } | null)?.outbox_waiting ?? 0);
  checks.push(
    !process.env.TWILIO_AUTH_TOKEN
      ? { name: "Texts and calls", state: "off", note: "Twilio isn't connected." }
      : { name: "Texts and calls", state: waiting > 20 ? "slow" : "up", note: waiting ? `${waiting} texts are late going out.` : "Texts are going out on time." },
  );
  checks.push(aideReady() ? { name: "AIDE", state: "up", note: "The AI assistant is switched on." } : { name: "AIDE", state: "off", note: "The AI assistant isn't switched on." });
  checks.push(stripeReady() ? { name: "Card payments", state: "up", note: "Stripe is connected." } : { name: "Card payments", state: "off", note: "Stripe isn't connected." });
  const worst = checks.some((c) => c.state === "down") ? "down" : checks.some((c) => c.state === "slow") ? "slow" : "up";

  return (
    <div className="auth">
      <div className="auth-card wide">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        <h1>{worst === "up" ? "Everything is working" : worst === "slow" ? "Some things are slow" : "Something is down"}</h1>
        <p className="quiet">Checked {new Date().toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" })} Central. Reload to check again.</p>
        <ul className="lines">
          {checks.map((c) => (
            <li key={c.name}>
              <span>
                {c.name}
                <span className="sub">{c.note}</span>
              </span>
              <span className={`end tag ${TONE[c.state]}`}>{LABEL[c.state]}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
