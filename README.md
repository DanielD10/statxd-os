# StatXD OS

One system a small business runs on: the front desk, the schedule, records,
inventory, billing and staff. Built by StatXD for four kinds of business, on
one shared core:

- **Clinics**: charts with SOAP notes that lock when signed, refills, allergies,
  medications, problems, vitals, insurance, vaccines given from inventory lots.
- **Restaurants and coffee**: a register, an order rail, menu recipes that take
  ingredients off the shelf as they sell, cost and margin per item.
- **Contractors**: a job board from lead to punch list, estimates that become
  invoices, materials issued to each job, crews.
- **Gyms, massage and studios**: a check-in desk, plans and packs, renewals,
  trainer and room bookings.

## How it's built

- Next.js 16 (App Router, server components and server actions), React 19.
- Supabase: Postgres with row-level security on every table, Supabase Auth.
- No service-role key anywhere in the app. Every query runs as the signed-in
  person, and the database decides what they can see and do.

### The database is the security boundary

- Every row belongs to a workspace (one business). Policies check membership,
  and roles (owner, manager, provider, front desk, billing, staff) narrow it.
- Chart tables can't be read or written directly by anyone. Two functions,
  `get_chart` and `chart_action`, check the role and write an audit row for
  every chart opened.
- A signed note is locked by a trigger; corrections are addenda.
- Every insert, update and delete is logged with who did it.
- Guards stop a signed-in user changing what they shouldn't, even with edit
  rights: a workspace's industry, a demo's name, compliance ticks (owner only),
  removing the last owner.
- `phi_enabled` (real patient data allowed) can only be switched on by the
  owner, and only once the HIPAA checklist in Settings is complete. The
  checklist covers what software can't: BAAs with Supabase (Team plan and the
  HIPAA add-on), hosting and any vendor that touches patient data, two-step
  sign-in, a risk assessment, policies and training, tested backups.

### Accounts without email

Logins are created inside the database, so onboarding needs no SMTP and no
service key: the platform admin makes a business and gets a one-time invite
link (only its hash is stored) for the owner, who sets their own password.
Owners and managers invite their staff the same way.

### The demos

Four demo businesses are built by `supabase/migrations/0004_demo.sql`. They
reset every night and catch up to the clock every ten minutes
(`supabase/cron.sql`), so a visitor at 10 AM sees a morning's work. Each demo
door signs the visitor in with a password only the server knows.

## Running it locally

```bash
npm install
npm run devstack            # Postgres (PGlite) with the real migrations, behind
                            # a small stand-in for PostgREST and Supabase Auth
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 \
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local \
DEMO_PASSWORD=demo-password-123 npm run dev
```

The stand-in is for previews and screenshots only; it's never deployed.

## Checks

```bash
npm run verify   # types, lint, and the tests
```

`tests/db.test.ts` runs the real migrations on an in-memory Postgres and
checks the promises: tenants can't see each other, roles see what they
should, charts are only read through the logged function, stock follows its
moves (soonest-expiring lot first, never an expired one), double bookings
are refused, payments settle invoices, invites work once, demos rebuild.

After a schema change, `npm run types` regenerates `src/lib/database.types.ts`.

## Deploying

1. Supabase: apply `supabase/migrations/0001` to `0005` in order, then
   `supabase/cron.sql`. Store the hashes of the setup code and the demo
   password in `app.settings` (`setup_code_hash`, `demo_password_hash`,
   bcrypt via `extensions.crypt`).
2. Vercel: set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
   `DEMO_PASSWORD` and `SETUP_CODE`.
3. Open `/setup` once with the setup code to make the admin login, then make
   businesses from `/admin`.
