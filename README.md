# StatXD OS

Created by Daniel Duran, founder of StatXD.

One system a small business runs on: the front desk, the schedule, records,
inventory, billing, payroll, the books, one inbox, an AI assistant and its own
public page. Built for nine kinds of business on one shared core, so nothing
has to be wired between separate products:

- **Clinics**: charts with SOAP notes that lock when signed, refills, allergies,
  medications, problems, vitals, vaccines given from inventory lots, labs,
  e-prescribing, video visits, an AI scribe, and medical billing (below).
- **Restaurants and coffee**: a register, an order rail, menu recipes that take
  ingredients off the shelf as they sell, cost and margin per item, order-ahead
  for pickup, gift cards.
- **Contractors**: a job board from lead to punch list, estimates that become
  invoices, contracts paid in parts with retainage, change orders, job photos,
  materials issued to each job, crews, estimate requests from the web.
- **Gyms, massage and studios**: a check-in tablet by the door, plans, packs
  and packages that pay for appointments, renewals, gift cards, trainer and
  room bookings, online booking.
- **Salons and barbers**: the book, online booking, packages and clubs, gift
  cards, retail products, commission pay.
- **Auto repair**: work orders with the vehicle on them, parts, estimates,
  service appointments booked online.
- **Home services** (HVAC, plumbing, electrical): service calls with the
  equipment on them, parts, techs, service requests from the web.
- **Shops**: sales, products, purchase orders, customers.
- **Oil and gas**: for an operator, fields, leases and wells with a daily gauge
  sheet (also on a field app that works without signal), rolled up into
  production, decline, water cut, GOR, uptime and what each lease's barrels are
  worth after royalty and Texas production tax, with a list of wells that
  dropped, went down, made more water or weren't gauged, and the Railroad
  Commission's monthly Form PR. For a service company, field tickets (crew
  hours, equipment, materials) signed by the company man on location and
  turned into net-30 invoices, and equipment hours, use and service due.

Under all of them: the books, payroll filed through Check, cards and autopay,
collections, one inbox, automatic texts, an AI phone receptionist, each
customer's own page with forms and e-signatures, data brought over from the
old system, and AIDE.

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
- **The clearinghouse** (Stedi): coverage checked live from the chart, claims
  sent one by one with the acknowledgment read back, claim status asked from
  the claim, and insurers' payment files fetched and posted each morning to the
  practice they pay. A send that times out is never sent twice.
- **Setup**: billing profile, payers with filing limits, fee schedule, payer
  contracted rates, coverage checks recorded on the chart.
- CPT descriptions in the app are our own words. Official CPT descriptors are
  the AMA's and need a license to display.

## A clinic's connections

- **E-prescribing** through DoseSpot: the provider opens DoseSpot from the
  chart by single sign-on; each clinic's key is sealed by the server before
  it's stored, and DoseSpot verifies each prescriber.
- **Labs**: orders with LOINC tests, a printable requisition, results filed by
  order number from HL7 files, critical values flagged, signed off by
  providers only. The front desk sees that results came, not what they say.
- **Video visits** on Daily: a room opens around the visit's time, the link
  rides in the reminder texts and on the patient's page.

## AI at work

- **The scribe.** From the open note, the provider records the visit with the
  patient's agreement. It goes up in two-minute parts, each turned into text by
  Deepgram's medical model as it arrives; the audio is never kept. When they
  stop, AIDE drafts the SOAP note, the patient's instructions and a diagnosis
  code from the transcript and the chart (allergies, medicines, the visit's
  vitals), with a short list of what to check before signing. The provider
  ticks which parts go into the note; nothing reaches the chart until they save
  or sign, and signing deletes the transcript. Every look is logged. The demo
  can try a scripted visit without a microphone.
- **Photos into forms.** *Read the card from a photo* fills the insurance form
  (front, or front and back) and says what it couldn't read; *Read a receipt*
  fills an expense. The photo isn't kept.
- **Claims.** *Ask AIDE to look it over* gives a coder's read of a claim
  (modifiers, pointers, codes the note doesn't support, what a denial points
  to). For a denied claim, AIDE drafts a first appeal letter from the denial
  and the note, kept on the claim to edit and print on the practice's
  letterhead.
- **Collections and replies.** On an account, AIDE drafts a text with the
  balance, the plan and the pay link, never threatening and never saying what
  the bill was for. Inbox replies know what someone owes but bring it up only
  when their message is about money.
- **Out of the ordinary.** Today shows owners, managers and billing what's
  changed against the weeks before: money in down or up, no-shows, write-offs,
  denied claims, voided bills, stock thrown out. AIDE's briefing and answers
  see it too.

## Contractors' jobs

Photos from the site, shrunk in the browser with the location data stripped,
filed by before, during, after and problems found, and shared with the
customer one by one. Contracts paid in parts on a schedule the customer signs:
the deposit billed at signing, each draw in order with retainage held back and
released at the end. Change orders priced against the contract, so the
customer sees what it comes to before signing.

## Gyms, studios and salons

A tablet by the door where members check themselves in by phone number or the
code on their own page (first name and plan only, guesses limited). Packages
and clubs that pay for appointments as well as visits. Gift cards sold at the
desk or online through Stripe, texted to the buyer, spent against any bill by
code, and kept on the books as owed until they're used.

## Oil and gas in the field

The field app installs to a pumper's home screen and works without signal:
readings are held on the phone and sent when there's signal, saved once however
often they're sent, and never written over a newer reading. The Railroad
Commission's Form PR is worked out from the gauge sheet, balanced lease by
lease against storage and dispositions, and written as the RRC's EDI upload
file, due the last working day of the next month.

## Customers' own pages, forms and e-signatures

Each customer gets a page of their own (at clinics, gated by birth date):
bookings, bills to pay, forms to fill in, photos from their job, a check-in
code, a video visit link. Intake, consent and waiver forms are built per trade
and signed by finger or typed name with ESIGN consent, a sealed hash and a
signing record. Estimates and change orders are accepted by signature.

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

**The books** keep themselves: every bill, payment, insurer check, order,
stock move, gift card and payroll run posts to a double-entry ledger as it
happens. Expenses (typed or read from a receipt), vendor bills and the bank
feed (with matching rules and reconciliation) fill in the rest. Profit and
loss, balance sheet, trial balance, closed months that never move. For an
accountant in QuickBooks Online, each day goes over as one journal entry of
totals by account; nothing about a customer or patient leaves.

**Cards.** A card on file for autopay with recorded consent, morning charges
of what's due, desk charges, and Stripe Terminal readers at the counter. Card
numbers never touch StatXD; a payment posts only from Stripe's signed event.

**Bringing data over.** People, balances, bookings, stock and team from CSV or
Excel (QuickBooks, Jobber, Tebra, Square, Mindbody exports), with column
matching, checks, and one undo per import.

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

**Filed for you, through Check.** Once a business finishes Check's setup, an
approved run goes to Check, which takes the money from the business's bank,
pays people by direct deposit, deposits the payroll taxes, files the 941, 940
and state returns, and sends W-2s and 1099s. Each person finishes their own
setup from a link.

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
- **The phone receptionist.** The business's Twilio number rings into AIDE,
  which answers in English or Spanish, books, moves and cancels appointments,
  answers from what the business wrote down, takes messages, and hands the
  caller to a person. Every call is in the inbox with its transcript and a
  summary.
- **Limits.** Each workspace has a daily ceiling on AI calls (lower for the
  demos). In a clinic with real patient records, AIDE and patient messaging wait
  for StatXD's own signed business associate agreements (below).

## Notes and writing

- **Spelling and grammar** on every note, message and post: a medical and
  trade dictionary on top of English, the business's own words (staff,
  services, stock, the patient in front of you, and anything added with *Add
  to dictionary*), grammar fixes, and for clinics the Joint Commission
  do-not-use abbreviations (U, IU, QD, QOD, trailing and missing zeros,
  MS/MSO4, MgSO4). It runs in the browser; nothing typed is sent to be checked.
- **Shortcuts**: type `.pe` and a space and it becomes the whole normal exam.
  `___` marks a blank; the cursor lands on the first and Tab moves to the next.
  Each business keeps its own in Settings.
- **Clean up with AIDE**: a proofread of the whole note, shown beside the
  original to accept or ignore. It never adds or removes facts, and in a clinic
  it never changes a drug, dose, side, number or negation.
- **Before you sign**: a visit note shows what a reviewer or payer would look
  for (history, exam, assessment, a plan for each problem, a follow-up, a code)
  as it's written.

## Collections

- **The worklist** (`/collections`): everyone who owes, aged 0/30/60/90+, with
  what to do next on top: promises that slipped, plans that fell behind,
  accounts past the agency line, and people nobody has reached.
- **Each account**: its bills, its whole history (reminders, calls, promises,
  payments, write-offs), and one door for everything done to it: log a call,
  a promise, a payment plan, a pause, an agency, a write-off (owners, managers
  and billing only; a write-off settles the bill without counting as money in).
- **One pay link per person** for everything they owe, texted, printed on a
  statement with a QR code, or put in reminders. Paying by card goes through
  Stripe straight into the business's own Stripe account; Stripe's event is
  checked against its signature inside the database before the payment posts
  to their bills, oldest first. Card statements say who was paid, never what for.
- **Reminders** go out on the days the business picks (3 days before, the due
  date, 7, 14, 30, 45, 60 days late by default), only on the day a step is
  reached, and stop for a promise, a plan, a pause or an agency. Plans get a
  reminder the day before and the day each payment is due.

## Automatic texts

One outbox (Inbox, *Going out*) holds every text that goes out on its own, where
anyone can see it and cancel it first: a confirmation when someone books, a
reminder the day before and a couple of hours before, *we missed you* after a
no-show, an opening for the first person on the waitlist when a spot frees up,
and the collections reminders. Replies work: C confirms (a plain *yes* counts
only as an answer to our own question), R asks for a new time and waits in the
inbox for a person, STOP turns texts off for good and START back on. Nothing
goes out at night, Spanish speakers get Spanish, a clinic's texts never say what
the visit is for, and a clinic's texts wait for StatXD's texting agreement.

## Business associate agreements

StatXD records its own BAAs on `/admin`: database (Supabase, Team plan plus
the HIPAA add-on), hosting (Vercel's HIPAA add-on), AI (Anthropic's
HIPAA-ready API), texting (Twilio Security or Enterprise Edition), email
(Paubox; Resend doesn't sign one), the clearinghouse (Stedi, on a paid plan),
e-prescribing (DoseSpot's partner contract), video (Daily's healthcare
add-on) and speech to text for the scribe (Deepgram, through its sales team).
The database enforces them: no clinic can switch on real patient data until the
database and hosting agreements are marked signed (and marking either unsigned
switches every clinic back off); AIDE won't read a live clinic's records
without the AI agreement; patient texts are held until the texting agreement is
signed; claims, prescriptions, video and recordings wait for their own vendor's.
Clinics then sign a BAA with StatXD.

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

Five demo businesses are built by `supabase/migrations/0004_demo.sql`,
`0007_billing_demo.sql`, the seed parts of later migrations and
`0090_demo_build.sql`, with whole months of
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

The stand-in is for previews and screenshots only; it's never deployed. To try
AIDE or the scribe without real keys, point `ANTHROPIC_BASE_URL` and
`DEEPGRAM_BASE_URL` at a local stand-in that answers like the real APIs.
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
daily ceiling holds, incoming texts file under the right customer, each
business's dictionary and shortcuts stay its own, collections logs every step
and write-offs never count as money in, a Stripe payment posts only with
Stripe's signature and only once, bookings line up the right texts (and moving
or cancelling one calls them off), C, STOP and START replies work, reminders
go out once on the day they're due, invites work once, demos rebuild, the
scribe's transcripts stay behind the chart's door and are deleted at signing,
gift cards stay owed until spent, the kiosk limits guesses, field readings
save once, Form PR balances, claims are never sent twice on a timeout. The
coding engine, the X12 files, the report periods, the ACH file, the tax due
dates, the encryption, the spelling and grammar check, the sender's rules,
AIDE's tool loop, the HL7 and RRC files, Stedi's acknowledgments, and the
scribe's and photo readers' parsing have their own tests.

After a schema change, `npm run types` regenerates `src/lib/database.types.ts`.

## Deploying

1. **Supabase**: apply `supabase/migrations` in order (`0001` to `0031`, then
   `0090`), then `supabase/cron.sql` (fill in the site address and sending key
   first; see step 4). Store the hashes of the setup code and the demo password
   in `app.settings` (`setup_code_hash`, `demo_password_hash`, bcrypt via
   `extensions.crypt`).
2. **Vercel**: set the environment variables below. Deploys go from GitHub.
3. Open `/setup` once with the setup code to make the admin login, then make
   businesses from `/admin`.
4. On `/admin`, under *Automatic texts and online payments*: make the sending
   key and set it as `STATXD_CRON_KEY` (and in `supabase/cron.sql`). Then the
   webhooks below.

### Environment variables

| What | Variables |
| --- | --- |
| Always | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SITE_URL` (the site's address, for links, webhooks and Stripe), `DEMO_PASSWORD`, `SETUP_CODE` (kept here so it can be found; the database checks its hash) |
| Scheduled jobs | `STATXD_CRON_KEY` from `/admin` (or `CRON_SECRET` if Vercel Cron calls the jobs) |
| Payroll | `PAYROLL_ENCRYPTION_KEY` (32+ random characters; keep a copy, since stored SSNs and accounts can't be read without it); `CHECK_API_KEY`, `CHECK_ENV` (`production`, else sandbox) |
| AIDE | `ANTHROPIC_API_KEY`; `AIDE_MODEL` (default `claude-sonnet-5-5`); `VOICE_MODEL` for the phone receptionist (default `claude-haiku-5-5`) |
| The scribe | `DEEPGRAM_API_KEY`; `DEEPGRAM_MODEL` (default `nova-3-medical`) |
| Texts and email | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `RESEND_API_KEY`, `RESEND_FROM` |
| Cards | `STRIPE_SECRET_KEY` (StatXD's own Stripe account, with Connect on) |
| QuickBooks | `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_TOKEN_KEY` (seals the tokens), `QBO_ENV` (`sandbox`, else production) |
| Clinic connections | `STEDI_API_KEY`; `DOSESPOT_ENV` (`production`, else staging); `DAILY_API_KEY` and `DAILY_DOMAIN` (the domain is read at build time, for the video page's camera permission) |

### Scheduled jobs

`supabase/cron.sql` calls these with the sending key: `/api/cron/outbox`
every five minutes (texts, collections reminders, and tidying away scribe
transcripts nobody finished), `/api/cron/autopay` each morning (renewals and
card-on-file charges), `/api/cron/clearinghouse` each morning (insurers'
payment files). The demos reset nightly and catch up every ten minutes.

### Webhooks

- **Stripe**, listening to events on connected accounts, at
  `/api/stripe/webhook`: `checkout.session.completed` (bills, pay links and gift
  cards), `checkout.session.async_payment_succeeded`, `setup_intent.succeeded`,
  `payment_method.attached`, `payment_method.updated`,
  `payment_method.automatically_updated`, `payment_intent.succeeded`,
  `payment_intent.payment_failed`, `payment_intent.canceled`. Paste its signing
  secret on `/admin`; the database checks every event's signature.
- **Check**, at `/api/check/webhook`.
- **Twilio**: each business's owner connects their number from the inbox, which
  shows the three addresses to paste (incoming texts, incoming calls, call
  status).
- **QuickBooks**: add `/api/qbo/callback` as the app's redirect address.

### Backups

Supabase takes daily backups; turn on point-in-time recovery for any project
holding real patient data. Each week, also keep a logical dump
(`supabase db dump`) in encrypted storage outside Supabase. Each quarter,
restore the latest into a scratch project, open a chart and a claim, and record
the test in the HIPAA checklist. A business's owner can also download all of
its data from Settings.

## Ownership

StatXD OS was created by Daniel Duran. Copyright © 2026 Daniel Duran. All
rights reserved; see `LICENSE`.
