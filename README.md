# StatXD OS

One system a small business runs on: the front desk, the schedule, records,
inventory, billing, payroll, the books, one inbox, an AI assistant and its own
public page. Built by StatXD for nine kinds of business on one shared core, so
nothing has to be wired between separate products:

- **Clinics**: charts with SOAP notes that lock when signed, refills, allergies,
  medications, problems, vitals, vaccines given from inventory lots, and
  medical billing (below).
- **Restaurants and coffee**: a register, an order rail, menu recipes that take
  ingredients off the shelf as they sell, cost and margin per item, order-ahead
  for pickup.
- **Contractors**: a job board from lead to punch list, estimates that become
  invoices, materials issued to each job, crews, estimate requests from the web.
- **Gyms, massage and studios**: a check-in desk, plans and packs, renewals,
  trainer and room bookings, online booking.
- **Salons and barbers**: the book, online booking, retail products,
  commission pay.
- **Auto repair**: work orders with the vehicle on them, parts, estimates,
  service appointments booked online.
- **Home services** (HVAC, plumbing, electrical): service calls with the
  equipment on them, parts, techs, service requests from the web.
- **Shops**: sales, products, purchase orders, customers.
- **Oil and gas**: for an operator, fields, leases and wells with a daily gauge
  sheet, rolled up into production, decline, water cut, GOR, uptime and what
  each lease's barrels are worth after royalty and Texas production tax, with
  a list of wells that dropped, went down, made more water or weren't gauged.
  For a service company, field tickets (crew hours, equipment, materials)
  signed by the company man on location and turned into net-30 invoices, and
  equipment hours, use and service due.

Each kind is the same tables with different rooms switched on
(`src/lib/industry.ts`): schedule, jobs, orders, members, clinical, production,
field. Any business can add fields of its own to customers, jobs, wells,
leases, daily readings, tickets and equipment (Settings).

## Medical billing and coding

- **Coding from the note.** A signed visit lands in the coding queue. The
  engine (`src/lib/coding`) suggests the office visit level by 2021 E/M rules
  (problems, data and risk, two of three) or by documented time, preventive and
  Medicare wellness codes by age, in-office tests (with QW for waived tests),
  vaccines and their administration (G0008 for Medicare), modifiers 25 and 95,
  Medicare's G2211 add-on, and says why in plain words. A coder reviews it.
- **Checks before a claim goes out**: practice and provider NPIs (Luhn), tax ID,
  ZIP+4, payer IDs, member IDs (Medicare MBI format), coverage checked in the
  last 30 days, patient demographics, filing limits, ICD-10 and CPT/HCPCS
  formats, diagnosis pointers, vaccine without administration, modifier 25,
  routine physicals billed to Medicare, duplicates.
- **Files**: ready claims go out as an X12 837P (5010) batch for the
  clearinghouse; 835 payment files post themselves line by line: contractual
  write-offs (CO-45), the patient's share (copay, coinsurance, deductible) billed
  to them less what they paid at the desk, denials kept open in plain words
  (CARC) until they're appealed, corrected (frequency 7) or written off.
  Underpayments against contracted rates show on the claim. A CMS-1500 prints
  for paper payers.
- **Setup**: billing profile, payers with filing limits, fee schedule, payer
  contracted rates, coverage checks recorded on the chart.
- CPT descriptions in the app are our own words. Official CPT descriptors are
  the AMA's and need a license to display.

## The front door

Every business can turn on a public page at `/p/<its-address>`: clinics,
gyms, salons and auto shops take bookings into real open times; restaurants
take orders for pickup at menu prices; contractors and home services take
estimate and service requests. The public never reads a table: four functions
take what the page sends and hand back only what the customer should see, with
a hidden bot trap and limits per phone number and per hour. A clinic books
online only once real patient data is switched on.

## Money

`/money` adds up a period for owners, managers and billing: money in (payments,
insurance, orders), cost of goods (stock used, and recipes for restaurants),
pay before taxes from the time clock (overtime past 40 a week, salaries
prorated, commission on sessions), sales tax by month for the Texas return,
unpaid bills by age. Downloads: journal entries for QuickBooks or Xero,
payments, invoices, sales tax, payroll hours and gross for Gusto or ADP,
claims. Cells that look like formulas are neutralized.

## Payroll

Payroll is done here, not in another product. Hours come from the time clock,
split into overtime by workweek. Federal income tax is withheld by IRS
Publication 15-T (Worksheet 1A, the 2026 and 2027 percentage tables, W-4s
from 2020 on, Step 2 included); Social Security stops at the year's wage base,
Medicare adds the 0.9% over $200,000, and the employer's FUTA (first $7,000)
and Texas unemployment (TWC rate, first $9,000) are figured on each check.
Pre-tax 401(k), cafeteria and HSA deductions, garnishments and loans; salary,
hourly and commission pay with a minimum wage floor; cash tips; reimbursements;
bonus runs at the flat supplemental rate; contractors on 1099s.

Approving a run locks it and numbers the checks. Stubs print one to a page;
employees see their own under My pay. Direct deposit is a NACHA file for the
business's bank. Tax reports give the numbers for Form 941 (with deposit due
dates for monthly and semiweekly depositors), Form 940, the TWC quarterly
report, W-2 boxes (including the new 2026 box 12 codes TP and TT) and
1099-NECs. Social Security numbers and bank accounts are encrypted with AES-256-GCM
using a key only the server has (`PAYROLL_ENCRYPTION_KEY`); the database keeps
the last four digits.

## AIDE and the inbox

- **One inbox.** Every text and email with a customer, threaded by person, with
  what's waiting on a reply counted in the menu. Incoming texts arrive through
  a Twilio webhook signed with the account's token, filed under the customer by
  phone number (or as a new one). Replies go out through Twilio or Resend when
  they're connected, and are kept either way. A team board sits alongside.
- **AIDE**, the assistant (`/aide`), answers questions about the business by
  looking things up with the asking person's own permissions: today, people,
  the schedule and open times, unpaid bills, money, stock, jobs, production,
  tickets, payroll. It proposes texts, bookings, notes and team posts as cards;
  nothing happens until a person says yes.
- **Drafts and the briefing.** AIDE drafts replies in the inbox for a person to
  edit and send, and writes a short morning briefing on Today for the team.
- **Limits.** Each workspace has a daily ceiling on AI calls (lower for the
  demos). In a clinic with real patient records, AIDE and patient messaging wait
  for StatXD's own signed business associate agreements (below).

## Business associate agreements

StatXD records its own BAAs on `/admin`: database (Supabase, Team plan plus
the HIPAA add-on), hosting (Vercel's HIPAA add-on), AI (Anthropic's
HIPAA-ready API), texting (Twilio Security or Enterprise Edition) and email
(Paubox; Resend doesn't sign one). The database enforces them: no clinic can
switch on real patient data until the database and hosting agreements are
marked signed (and marking either unsigned switches every clinic back off);
AIDE won't read a live clinic's records without the AI agreement; patient
texts are held until the texting agreement is signed. Clinics then sign a BAA
with StatXD.

## How it's built

- Next.js 16 (App Router, server components and server actions), React 19.
- Supabase: Postgres with row-level security on every table, Supabase Auth.
- No service-role key anywhere in the app. Every query runs as the signed-in
  person (or as the public, on the front door), and the database decides what
  they can see and do.

### The database is the security boundary

- Every row belongs to a workspace (one business). Policies check membership,
  and roles (owner, manager, provider, front desk, billing, staff) narrow it.
- Chart tables can't be read or written directly by anyone. Two functions,
  `get_chart` and `chart_action`, check the role and write an audit row for
  every chart opened. Claims are read by billing, owners, managers and
  providers, and changed only through functions.
- A signed note is locked by a trigger; corrections are addenda.
- Every insert, update and delete is logged with who did it; so is every look
  at a chart, the coding queue, a claim, a claim file or a money report.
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

Four demo businesses are built by `supabase/migrations/0004_demo.sql`,
`0007_billing_demo.sql` and `0090_demo_build.sql`, with whole months of
history. They reset every night to their own settings and catch up to the clock
every ten minutes (`supabase/cron.sql`), so a visitor at 10 AM sees a morning's
work. Each demo door signs the visitor in with a password only the server knows.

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
`node scripts/sql.mjs "select …"` runs SQL against a fresh seeded database.

## Checks

```bash
npm run verify   # types, lint, and the tests
```

`tests/db.test.ts` runs the real migrations on an in-memory Postgres and
checks the promises: tenants can't see each other, roles see what they
should, charts and claims are only read and changed through the logged
functions, stock follows its moves, double bookings are refused, payments
settle invoices, claims are checked, sent, paid and denied the way insurers do
it, the public can book, order and ask but never read, the money report adds
up, payroll withholds what Publication 15-T says and stops at the wage bases,
pay stubs are each person's own, gauge sheets roll up into production and
flags, signed tickets can't change, AIDE's conversations are private and its
daily ceiling holds, incoming texts file under the right customer, invites
work once, demos rebuild. The coding engine, the X12 files, the report
periods, the ACH file, the tax due dates, the encryption and AIDE's tool loop
have their own tests.

After a schema change, `npm run types` regenerates `src/lib/database.types.ts`.

## Deploying

1. Supabase: apply `supabase/migrations` in order (`0001` to `0014`, then
   `0090`), then `supabase/cron.sql`. Store the hashes of the setup code and
   the demo password in `app.settings` (`setup_code_hash`,
   `demo_password_hash`, bcrypt via `extensions.crypt`).
2. Vercel: set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
   `DEMO_PASSWORD` and `SETUP_CODE`. For payroll, `PAYROLL_ENCRYPTION_KEY`
   (32 or more random characters; keep a copy somewhere safe, since stored SSNs
   and accounts can't be read without it). For AIDE, `ANTHROPIC_API_KEY`
   (and `AIDE_MODEL` to pick a model other than `claude-sonnet-5-5`). For
   messages, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`,
   `RESEND_API_KEY`, `RESEND_FROM`, and `NEXT_PUBLIC_SITE_URL` (the site's
   address, for the incoming-text webhook).
3. Open `/setup` once with the setup code to make the admin login, then make
   businesses from `/admin`.
