import Link from "next/link";
import { DEMO_DOORS, INDUSTRY, ROLE_LABEL, type Industry, type Role } from "@/lib/industry";
import { supabaseServer } from "@/lib/supabase/server";
import { currentUser } from "@/lib/workspace";

const DOOR_BUTTON: Partial<Record<Industry, string>> = {
  clinic: "Open the clinic",
  restaurant: "Open the coffee window",
  contractor: "Open the roofing company",
  wellness: "Open the gym",
};

const DEMO_TROUBLE: Record<string, string> = {
  off: "The demos aren't switched on yet. Try again a little later.",
  busy: "That demo didn't open. Give it a minute and try again.",
  missing: "There's no demo at that address.",
};

const INSIDE = [
  { title: "The schedule", body: "Bookings by provider, chair or crew, on a day sheet everyone shares. Finishing an appointment bills it." },
  { title: "Records", body: "Patients, customers, clients or members, each with their visits, orders, jobs, messages and balance." },
  { title: "Inventory", body: "Stock that moves when you sell, use or receive it. Lots and expiry dates, low-stock reorders, purchase orders." },
  { title: "Billing", body: "Invoices, estimates, sales and payments, with your sales tax. An accepted estimate becomes the invoice." },
  { title: "Staff", body: "Hours, time off and pay rates. Roles decide who sees what, down to who can open a chart." },
  { title: "Privacy and audit", body: "Each business is walled off from every other in the database itself. Charts open through a logged door, and signed notes can't be edited." },
];

export default async function Home({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const { demo } = await searchParams;
  const user = await currentUser();
  let mine: { name: string; slug: string; industry: Industry; role: Role; is_demo: boolean }[] = [];
  let admin = false;
  if (user) {
    const supabase = await supabaseServer();
    const [{ data }, { data: pa }] = await Promise.all([supabase.rpc("my_workspaces"), supabase.from("platform_admins").select("user_id").maybeSingle()]);
    mine = (data as typeof mine | null) ?? [];
    admin = Boolean(pa);
  }
  const real = mine.filter((w) => !w.is_demo);

  return (
    <div className="door-page">
      <header className="door-top">
        <Link href="/" className="wordmark">
          StatXD <span>OS</span>
        </Link>
        {user ? (
          <form action="/auth/signout" method="post">
            <button className="linkish">Sign out</button>
          </form>
        ) : (
          <Link href="/login">Sign in</Link>
        )}
      </header>

      <main>
        {real.length || admin ? (
          <section className="mine" aria-labelledby="mine">
            <div className="section-head">
              <h2 id="mine">Your workspaces</h2>
              {admin ? <Link href="/admin" className="aside">Admin</Link> : null}
            </div>
            <ul className="lines">
              {real.map((w) => (
                <li key={w.slug}>
                  <Link href={`/w/${w.slug}`}>{w.name}</Link>
                  <span className="end quiet small">
                    {INDUSTRY[w.industry].label}, {ROLE_LABEL[w.role].toLowerCase()}
                  </span>
                </li>
              ))}
              {!real.length ? <li className="quiet">No workspaces yet. Make one from Admin.</li> : null}
            </ul>
          </section>
        ) : null}

        <section className="hero">
          <h1>The front desk, the stockroom and the books, in one system.</h1>
          <p>
            StatXD OS runs the whole day for a small business: who&apos;s booked, who they are, what&apos;s on the shelf, what&apos;s owed and who&apos;s working. Open one of the four businesses
            below. Each is a working copy with real-looking history, and anything you change resets overnight.
          </p>
        </section>

        {demo && DEMO_TROUBLE[demo] ? (
          <p className="notice" role="alert">
            {DEMO_TROUBLE[demo]}
          </p>
        ) : null}

        <section className="doors" aria-label="Demos">
          {DEMO_DOORS.map((d) => (
            <div className="door" key={d.industry}>
              <div className="door-kind">
                <b>{d.name}</b>
                {d.place}
              </div>
              <p>{d.shows}</p>
              <form action={`/demo/${d.industry}`} method="post">
                <button className="btn">{DOOR_BUTTON[d.industry]}</button>
              </form>
            </div>
          ))}
          {user ? <p className="quiet small" style={{ paddingTop: 12 }}>Opening a demo signs you out of this account first.</p> : null}
        </section>

        <section className="inside" aria-label="What's in it">
          {INSIDE.map((i) => (
            <div key={i.title}>
              <h2>{i.title}</h2>
              <p>{i.body}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="door-foot">
        <span>Set up for each business by StatXD, in San Antonio, Austin and Houston.</span>
        <span>Postgres row-level security, audited chart access, no shared logins outside the demos.</span>
      </footer>
    </div>
  );
}
