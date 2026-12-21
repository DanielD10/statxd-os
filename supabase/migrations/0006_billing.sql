-- StatXD OS — medical billing and coding.
--
-- Who the practice bills as, the insurers and what they've agreed to pay,
-- what each patient's plan covers, and claims from coding to payment: the
-- checks before a claim goes out, the batch file for the clearinghouse, the
-- insurer's answer posted line by line, and whatever the patient still owes
-- landing on their bill. Claims carry diagnoses, so they're read by billing,
-- owners, managers and providers only, and changed only through the
-- functions here, each of which leaves an entry in the claim's history.

/* ═══════════════════════ the people on a claim ═══════════════════════ */

alter table public.contacts
  add column sex text check (sex is null or sex in ('F', 'M', 'U')),
  add column city text check (city is null or length(city) <= 60),
  add column state text check (state is null or state ~ '^[A-Z]{2}$'),
  add column zip text check (zip is null or zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  -- The last visit before the practice moved to StatXD, from the old system:
  -- it decides whether the next visit is billed as a new or established patient.
  add column prior_visit_on date;

-- New patient, for billing: no visit with the practice in the three years before this one.
create or replace function app.is_new_patient(p_contact uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.encounters x where x.contact_id = p_contact and x.status = 'signed'
                        and x.started_at < p_at and x.started_at > p_at - interval '3 years')
     and coalesce((select c.prior_visit_on from public.contacts c where c.id = p_contact), '1900-01-01') <= (p_at - interval '3 years')::date
$$;

alter table public.staff
  add column npi text check (npi is null or npi ~ '^[12][0-9]{9}$'),
  add column taxonomy text check (taxonomy is null or taxonomy ~ '^[0-9A-Z]{9}X$');

-- An NPI's last digit checks the other nine (Luhn, over the prefix 80840).
create or replace function app.npi_valid(n text) returns boolean language plpgsql immutable as $$
declare s text; total integer := 0; d integer; dbl boolean := true;
begin
  if n is null or n !~ '^[12][0-9]{9}$' then return false; end if;
  s := '80840' || left(n, 9);
  for i in reverse length(s) .. 1 loop
    d := substr(s, i, 1)::integer;
    if dbl then d := d * 2; if d > 9 then d := d - 9; end if; end if;
    total := total + d;
    dbl := not dbl;
  end loop;
  return (10 - total % 10) % 10 = right(n, 1)::integer;
end $$;

create or replace function app.npi_make(base text) returns text language plpgsql immutable as $$
begin
  for d in 0 .. 9 loop
    if app.npi_valid(base || d) then return base || d; end if;
  end loop;
  return null;
end $$;

/* ═══════════════════════ the practice and its insurers ═══════════════════════ */

create table public.billing_profiles (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  legal_name text not null default '' check (length(legal_name) <= 80),
  npi text check (npi is null or npi ~ '^[12][0-9]{9}$'),
  tin text check (tin is null or tin ~ '^[0-9]{2}-?[0-9]{7}$'),
  taxonomy text check (taxonomy is null or taxonomy ~ '^[0-9A-Z]{9}X$'),
  address text not null default '' check (length(address) <= 80),
  city text not null default '' check (length(city) <= 60),
  state text not null default 'TX' check (state ~ '^[A-Z]{2}$'),
  zip text not null default '' check (zip = '' or zip ~ '^[0-9]{5}(-?[0-9]{4})?$'),
  phone text,
  -- The clearinghouse: who the practice is to them, and who they are.
  submitter_id text not null default '' check (length(submitter_id) <= 15),
  receiver_id text not null default '' check (length(receiver_id) <= 15),
  receiver_name text not null default '' check (length(receiver_name) <= 60),
  test_mode boolean not null default true,
  self_pay_discount numeric(5, 2) not null default 0 check (self_pay_discount between 0 and 90)
);

create table public.payers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(name) between 2 and 80),
  payer_code text not null default '' check (payer_code ~ '^[0-9A-Z]{0,15}$'),
  kind text not null default 'commercial' check (kind in ('commercial', 'medicare', 'medicaid', 'tricare', 'workers_comp', 'other')),
  timely_days integer not null default 90 check (timely_days between 30 and 730),
  phone text,
  active boolean not null default true,
  unique (workspace_id, name)
);

alter table public.insurance_policies
  add column payer_id uuid references public.payers (id) on delete set null,
  add column subscriber_name text not null default '',
  add column subscriber_dob date,
  add column copay numeric(10, 2) not null default 0 check (copay >= 0),
  add column coinsurance numeric(5, 2) not null default 0 check (coinsurance between 0 and 100),
  add column deductible numeric(10, 2) not null default 0 check (deductible >= 0),
  add column deductible_met numeric(10, 2) not null default 0 check (deductible_met >= 0),
  add column eligibility text not null default 'unknown' check (eligibility in ('unknown', 'active', 'inactive')),
  add column eligibility_note text not null default '',
  add column checked_at timestamptz,
  add column checked_by uuid;

-- What the practice charges, by code. Descriptions are the practice's own words.
create table public.fee_schedule (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  code text not null check (code ~ '^([0-9]{4}[0-9A-Z]|[A-V][0-9]{4})$'),
  description text not null check (length(description) between 2 and 120),
  charge numeric(10, 2) not null check (charge >= 0),
  active boolean not null default true,
  unique (workspace_id, code)
);

-- What each insurer has agreed to pay, so an underpayment shows.
create table public.payer_rates (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  payer_id uuid not null references public.payers (id) on delete cascade,
  code text not null,
  allowed numeric(10, 2) not null check (allowed >= 0),
  primary key (payer_id, code)
);

/* ═══════════════════════ claims ═══════════════════════ */

-- How a visit was billed: still to code, an insurance claim, the patient directly, or nothing.
alter table public.encounters add column billing text not null default 'pending' check (billing in ('pending', 'claim', 'self_pay', 'no_charge'));

create table public.claim_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  claim_count integer not null default 0,
  total numeric(12, 2) not null default 0,
  file text not null default ''
);
create trigger number_batch before insert on public.claim_batches for each row execute function app.number_row();

create table public.claims (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  encounter_id uuid references public.encounters (id) on delete set null,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  policy_id uuid references public.insurance_policies (id) on delete set null,
  payer_id uuid references public.payers (id) on delete set null,
  provider_id uuid references public.staff (id) on delete set null,
  service_date date not null,
  place_of_service text not null default '11' check (place_of_service ~ '^[0-9]{2}$'),
  -- 1: original. 7: replaces an earlier claim the insurer already has. 8: voids one.
  frequency text not null default '1' check (frequency in ('1', '7', '8')),
  replaces_id uuid references public.claims (id) on delete set null,
  diagnoses text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'ready', 'submitted', 'accepted', 'rejected', 'paid', 'partial', 'denied', 'appealed', 'closed', 'void')),
  charge numeric(12, 2) not null default 0,
  allowed numeric(12, 2) not null default 0,
  paid numeric(12, 2) not null default 0,
  adjustment numeric(12, 2) not null default 0,
  patient_resp numeric(12, 2) not null default 0,
  issues jsonb not null default '[]',
  batch_id uuid references public.claim_batches (id) on delete set null,
  submitted_at timestamptz,
  adjudicated_at timestamptz,
  payer_claim_number text not null default '',
  denial text not null default '',
  patient_invoice_id uuid references public.invoices (id) on delete set null,
  notes text not null default '' check (length(notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger number_claim before insert on public.claims for each row execute function app.number_row();
create index on public.claims (workspace_id, status, service_date);
create unique index claims_one_per_visit on public.claims (encounter_id) where frequency = '1' and status <> 'void';

create table public.claim_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  claim_id uuid not null references public.claims (id) on delete cascade,
  line_no integer not null,
  code text not null,
  modifiers text[] not null default '{}',
  pointers integer[] not null default '{1}',
  units numeric(7, 2) not null default 1 check (units > 0),
  charge numeric(10, 2) not null default 0,
  ndc text not null default '',
  allowed numeric(10, 2),
  paid numeric(10, 2) not null default 0,
  patient_resp numeric(10, 2) not null default 0,
  adjustments jsonb not null default '[]',
  unique (claim_id, line_no)
);

create table public.claim_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  claim_id uuid not null references public.claims (id) on delete cascade,
  at timestamptz not null default now(),
  by_user uuid default auth.uid(),
  kind text not null,
  detail text not null default ''
);
create index on public.claim_events (claim_id, at);

-- An insurer's payment file (835), as posted.
create table public.remittances (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  payer_id uuid references public.payers (id) on delete set null,
  payer_name text not null default '',
  trace text not null default '',
  paid_on date,
  amount numeric(12, 2) not null default 0,
  claim_count integer not null default 0,
  file text not null default '',
  posted_at timestamptz not null default now(),
  posted_by uuid default auth.uid()
);

/* ═══════════════════════ who sees what ═══════════════════════ */

do $$
declare t text;
begin
  -- Everyone reads the insurers and the price list (the front desk quotes self-pay
  -- prices and checks coverage); billing, owners and managers change them.
  foreach t in array array['billing_profiles', 'payers', 'fee_schedule', 'payer_rates'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(workspace_id))', t || '_read', t);
    execute format('create policy %I on public.%I for all to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing}'')) with check (app.has_role(workspace_id, ''{owner,manager,billing}''))', t || '_write', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
  -- Claims carry diagnoses. Read by billing, owners, managers and providers; changed only by the functions below.
  foreach t in array array['claims', 'claim_lines', 'claim_events', 'claim_batches', 'remittances'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing,provider}''))', t || '_read', t);
  end loop;
  foreach t in array array['claims', 'claim_lines', 'claim_batches', 'remittances'] loop
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;

/* ═══════════════════════ helpers ═══════════════════════ */

create or replace function app.text_list(j jsonb, upper_case boolean default true) returns text[] language sql immutable as $$
  select case when j is null or jsonb_typeof(j) <> 'array' then null
              else coalesce(array_agg(case when upper_case then upper(trim(x)) else trim(x) end) filter (where trim(x) <> ''), '{}') end
    from jsonb_array_elements_text(case when jsonb_typeof(j) = 'array' then j else '[]' end) x
$$;

create or replace function app.int_list(j jsonb) returns integer[] language sql immutable as $$
  select case when j is null or jsonb_typeof(j) <> 'array' then null else coalesce(array_agg(x::integer) filter (where x ~ '^[0-9]+$'), '{}') end
    from jsonb_array_elements_text(case when jsonb_typeof(j) = 'array' then j else '[]' end) x
$$;

create or replace function app.claim_event(p_claim uuid, p_kind text, p_detail text) returns void
language sql security definer set search_path = '' as $$
  insert into public.claim_events (workspace_id, claim_id, kind, detail) select c.workspace_id, c.id, p_kind, p_detail from public.claims c where c.id = p_claim
$$;

-- The reason codes insurers use (CARC), in plain words with what to do next.
create or replace function app.carc(code text) returns text language sql immutable as $$
  select case regexp_replace(code, '^[A-Z]{2}-?', '')
    when '1' then 'Deductible: the patient pays this part'
    when '2' then 'Coinsurance: the patient''s share'
    when '3' then 'Copay: the patient''s share'
    when '16' then 'Missing or wrong information on the claim. Fix it and send it again'
    when '18' then 'Duplicate of a claim the insurer already has'
    when '22' then 'Another insurer may be primary. Check coordination of benefits'
    when '27' then 'Coverage had ended by the date of service'
    when '29' then 'Sent after the filing deadline'
    when '45' then 'Above the contracted rate: written off, not billed to the patient'
    when '50' then 'Not medically necessary, per the insurer. Appeal with the note if you disagree'
    when '96' then 'Not covered'
    when '97' then 'Paid as part of another service on the claim'
    when '109' then 'Not covered by this insurer. Bill the right one'
    when '151' then 'More of this service than the insurer allows'
    when '197' then 'Needed prior authorization'
    when '204' then 'Not a covered benefit of the patient''s plan'
    when '242' then 'Not from an in-network provider'
    else 'Reason ' || code end
$$;

/* ═══════════════════════ the checks before a claim goes out ═══════════════════════ */

create or replace function app.scrub_claim(p_claim uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c public.claims; bp public.billing_profiles; pol public.insurance_policies; py public.payers; pr public.staff; pt public.contacts;
  issues jsonb := '[]'; l record; n integer; today date; has_em boolean; has_proc boolean; d text;
begin
  select * into c from public.claims where id = p_claim;
  select * into bp from public.billing_profiles where workspace_id = c.workspace_id;
  select * into pol from public.insurance_policies where id = c.policy_id;
  select * into py from public.payers where id = c.payer_id;
  select * into pr from public.staff where id = c.provider_id;
  select * into pt from public.contacts where id = c.contact_id;
  select (now() at time zone w.timezone)::date into today from public.workspaces w where w.id = c.workspace_id;

  -- The practice and the provider
  if bp.workspace_id is null or not app.npi_valid(bp.npi) then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'practice', 'message', 'The practice''s group NPI is missing or doesn''t check out. Add it in Billing setup.');
  end if;
  if coalesce(bp.tin, '') = '' then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'practice', 'message', 'The practice''s tax ID (EIN) is missing.');
  end if;
  if coalesce(bp.address, '') = '' or coalesce(bp.city, '') = '' or coalesce(bp.zip, '') = '' then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'practice', 'message', 'The practice''s billing address is incomplete.');
  elsif length(regexp_replace(bp.zip, '[^0-9]', '', 'g')) <> 9 then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'practice', 'message', 'The practice''s billing ZIP needs all 9 digits (ZIP+4) for electronic claims.');
  end if;
  if pr.id is null then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'provider', 'message', 'Pick the provider who saw the patient.');
  elsif not app.npi_valid(pr.npi) then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'provider', 'message', pr.name || ' has no valid NPI on file.');
  end if;

  -- The insurer and the plan
  if py.id is null or pol.id is null then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', 'No insurance on this claim. Add the patient''s insurance, or bill the patient instead.');
  else
    if py.payer_code = '' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', py.name || ' has no electronic payer ID. Add it in Billing setup.');
    end if;
    if coalesce(pol.member_id, '') = '' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', 'The member ID is missing from the patient''s insurance.');
    elsif py.kind = 'medicare' and upper(replace(pol.member_id, '-', '')) !~ '^[1-9][AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9][0-9][AC-HJKMNP-RT-Y][AC-HJKMNP-RT-Y0-9][0-9][AC-HJKMNP-RT-Y]{2}[0-9]{2}$' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', 'That isn''t a Medicare member ID (MBI): 11 characters like 1EG4-TE5-MK73, from the red, white and blue card.');
    end if;
    if pol.eligibility = 'inactive' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', 'Coverage was inactive at the last check. Check eligibility again before sending.');
    elsif pol.checked_at is null or pol.checked_at < now() - interval '30 days' then
      issues := issues || jsonb_build_object('level', 'warning', 'area', 'insurance', 'message', 'Coverage hasn''t been checked in the last 30 days.');
    end if;
    if pol.relationship <> 'self' and coalesce(pol.subscriber_name, '') = '' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', 'The patient isn''t the subscriber: add the subscriber''s name.');
    end if;
  end if;

  -- The patient
  if pt.dob is null then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'patient', 'message', 'The patient''s date of birth is missing.');
  end if;
  if coalesce(pt.sex, 'U') = 'U' then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'patient', 'message', 'The patient''s sex isn''t on file; most insurers match on it.');
  end if;
  if coalesce(pt.address, '') = '' or coalesce(pt.city, '') = '' or pt.state is null or pt.zip is null then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'patient', 'message', 'The patient''s address is incomplete: street, city, state and ZIP.');
  end if;

  -- Dates
  if c.service_date > today then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'dates', 'message', 'The date of service is in the future.');
  end if;
  if py.id is not null and c.service_date < today - py.timely_days then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'dates', 'message', 'Past ' || py.name || '''s ' || py.timely_days || '-day filing limit.');
  elsif py.id is not null and c.service_date < today - (py.timely_days - 15) then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'dates', 'message', 'Within 15 days of ' || py.name || '''s filing limit. Send it soon.');
  end if;

  -- Diagnoses
  if cardinality(c.diagnoses) = 0 then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'diagnoses', 'message', 'Add at least one diagnosis code.');
  elsif cardinality(c.diagnoses) > 12 then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'diagnoses', 'message', 'A claim holds 12 diagnosis codes at most.');
  end if;
  foreach d in array c.diagnoses loop
    if d !~ '^[A-TV-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'diagnoses', 'message', d || ' isn''t a valid ICD-10-CM code.');
    end if;
  end loop;

  -- Lines
  select count(*) into n from public.claim_lines where claim_id = c.id;
  if n = 0 then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'lines', 'message', 'Add at least one service line.');
  elsif n > 50 then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'lines', 'message', 'A claim holds 50 lines at most.');
  end if;
  for l in select * from public.claim_lines where claim_id = c.id order by line_no loop
    if l.code !~ '^([0-9]{4}[0-9A-Z]|[A-V][0-9]{4})$' then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'lines', 'message', 'Line ' || l.line_no || ': ' || l.code || ' isn''t a valid CPT or HCPCS code.');
    end if;
    if l.charge <= 0 then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'lines', 'message', 'Line ' || l.line_no || ' (' || l.code || ') has no charge.');
    end if;
    if cardinality(l.pointers) = 0 or cardinality(l.pointers) > 4
       or exists (select 1 from unnest(l.pointers) p where p < 1 or p > cardinality(c.diagnoses)) then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'lines', 'message', 'Line ' || l.line_no || ' (' || l.code || ') must point at one to four of the claim''s diagnoses.');
    end if;
    if cardinality(l.modifiers) > 4 or exists (select 1 from unnest(l.modifiers) m where m !~ '^[0-9A-Z]{2}$') then
      issues := issues || jsonb_build_object('level', 'error', 'area', 'lines', 'message', 'Line ' || l.line_no || ' (' || l.code || ') has a modifier that isn''t two letters or digits.');
    end if;
  end loop;

  -- Coding edits
  has_em := exists (select 1 from public.claim_lines where claim_id = c.id and code ~ '^992(0[2-5]|1[1-5])$');
  has_proc := exists (select 1 from public.claim_lines where claim_id = c.id and code in ('90460', '90471', '90472', 'G0008', 'G0009', '96372', '20610', '69210', '94640', '17110', '10060'));
  if has_em and has_proc and not exists (select 1 from public.claim_lines where claim_id = c.id and code ~ '^992' and '25' = any (modifiers)) then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'coding', 'message', 'An office visit billed with a procedure or vaccine on the same day usually needs modifier 25 on the visit.');
  end if;
  if exists (select 1 from public.claim_lines where claim_id = c.id and code ~ '^90(6[2-9][0-9]|7[0-5][0-9])$')
     and not exists (select 1 from public.claim_lines where claim_id = c.id and code in ('90460', '90461', '90471', '90472', 'G0008', 'G0009')) then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'coding', 'message', 'A vaccine is billed without its administration code.');
  end if;
  if py.kind = 'medicare' and exists (select 1 from public.claim_lines where claim_id = c.id and code ~ '^993(8[5-7]|9[5-7])$') then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'coding', 'message', 'Medicare doesn''t cover routine physicals. Bill the annual wellness visit (G0438 or G0439), or have the patient sign a notice that they''ll pay.');
  end if;
  if py.kind = 'medicare' and exists (select 1 from public.claim_lines where claim_id = c.id and code = '90471')
     and exists (select 1 from public.claim_lines where claim_id = c.id and code ~ '^906(5[3-9]|6[0-9]|7[0-9]|8[0-9])$') then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'coding', 'message', 'Medicare pays a flu shot''s administration as G0008, not 90471.');
  end if;
  if py.kind in ('medicare', 'medicaid') and exists (select 1 from public.claim_lines where claim_id = c.id and code in ('87880', '83036', '87804', '87811', '82962') and not ('QW' = any (modifiers))) then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'coding', 'message', 'A waived lab test usually needs modifier QW for ' || py.name || '.');
  end if;
  if c.place_of_service in ('02', '10') and py.kind <> 'medicare'
     and not exists (select 1 from public.claim_lines where claim_id = c.id and code ~ '^992' and '95' = any (modifiers)) then
    issues := issues || jsonb_build_object('level', 'warning', 'area', 'coding', 'message', 'Telehealth visit: check whether ' || coalesce(py.name, 'this insurer') || ' wants modifier 95 on it.');
  end if;
  if c.frequency = '1' and exists (select 1 from public.claims o where o.contact_id = c.contact_id and o.service_date = c.service_date and o.id <> c.id
                                     and o.frequency = '1' and o.status not in ('void', 'closed')) then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'dates', 'message', 'There''s already a claim for this patient on this date.');
  end if;
  if c.frequency = '7' and c.payer_claim_number = '' then
    issues := issues || jsonb_build_object('level', 'error', 'area', 'insurance', 'message', 'A corrected claim needs the insurer''s claim number from the original.');
  end if;
  return issues;
end $$;

-- Totals and checks, after any change.
create or replace function app.claim_refresh(p_claim uuid) returns void
language sql security definer set search_path = '' as $$
  update public.claims set
    charge = coalesce((select sum(l.charge) from public.claim_lines l where l.claim_id = p_claim), 0),
    issues = app.scrub_claim(p_claim),
    updated_at = now()
   where id = p_claim
$$;

/* ═══════════════════════ coding ═══════════════════════ */

-- Signed visits that haven't been billed yet: the coder's to-do list.
create or replace function public.coding_queue(p_ws uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if not app.has_role(p_ws, '{owner,manager,billing,provider}') then raise exception 'Your role can''t see coding'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'encounter_id', e.id, 'contact_id', e.contact_id, 'patient', trim(c.first_name || ' ' || c.last_name), 'visit_type', e.visit_type,
           'started_at', e.started_at, 'provider', s.name,
           'payer', (select p.payer from public.insurance_policies p where p.contact_id = e.contact_id and p.active order by p.id limit 1),
           'code', (select n.codes -> 0 ->> 'code' from public.clinical_notes n where n.encounter_id = e.id))
         order by e.started_at), '[]')
    into result
    from public.encounters e join public.contacts c on c.id = e.contact_id left join public.staff s on s.id = e.provider_id
   where e.workspace_id = p_ws and e.status = 'signed' and e.billing = 'pending' and e.started_at > now() - interval '120 days';
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), 'view', 'coding_queue', null, null);
  return result;
end $$;

-- Everything a coder needs for one visit: the note, the patient, the plan, the prices. Logged.
create or replace function public.coding_context(p_encounter uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e public.encounters; pt public.contacts; tz text; dos date; pol public.insurance_policies; py public.payers; result jsonb;
begin
  select * into e from public.encounters where id = p_encounter;
  if e.id is null then raise exception 'Not found'; end if;
  if not app.has_role(e.workspace_id, '{owner,manager,billing,provider}') then raise exception 'Your role can''t see coding'; end if;
  select * into pt from public.contacts where id = e.contact_id;
  select w.timezone into tz from public.workspaces w where w.id = e.workspace_id;
  dos := (e.started_at at time zone tz)::date;
  select * into pol from public.insurance_policies p where p.contact_id = e.contact_id and p.active order by p.id limit 1;
  select * into py from public.payers where id = pol.payer_id;
  result := jsonb_build_object(
    'encounter', jsonb_build_object('id', e.id, 'visit_type', e.visit_type, 'reason', e.reason, 'status', e.status, 'billing', e.billing,
                                    'started_at', e.started_at, 'service_date', dos, 'provider_id', e.provider_id,
                                    'provider', (select jsonb_build_object('name', s.name, 'npi', s.npi) from public.staff s where s.id = e.provider_id)),
    'note', (select to_jsonb(n) - 'workspace_id' from public.clinical_notes n where n.encounter_id = e.id),
    'patient', jsonb_build_object('id', pt.id, 'name', trim(pt.first_name || ' ' || pt.last_name), 'dob', pt.dob, 'sex', pt.sex,
                                  'age', case when pt.dob is null then null else extract(year from age(dos, pt.dob))::integer end,
                                  'new_patient', app.is_new_patient(e.contact_id, e.started_at)),
    'problems', coalesce((select jsonb_agg(jsonb_build_object('icd10', p.icd10, 'description', p.description, 'status', p.status)) from public.problems p where p.contact_id = e.contact_id), '[]'),
    'medications', coalesce((select jsonb_agg(jsonb_build_object('name', m.name, 'dose', m.dose, 'status', m.status)) from public.medications m where m.contact_id = e.contact_id), '[]'),
    'immunizations', coalesce((select jsonb_agg(jsonb_build_object('vaccine', i.vaccine, 'sku', it.sku)) from public.immunizations i left join public.items it on it.id = i.item_id
                                where i.contact_id = e.contact_id and (i.given_at at time zone tz)::date = dos), '[]'),
    'policy', case when pol.id is null then null else jsonb_build_object('id', pol.id, 'payer', pol.payer, 'payer_id', pol.payer_id, 'kind', coalesce(py.kind, 'commercial'),
                                                                         'member_id', pol.member_id, 'copay', pol.copay, 'eligibility', pol.eligibility, 'checked_at', pol.checked_at) end,
    'fees', coalesce((select jsonb_object_agg(f.code, jsonb_build_object('charge', f.charge, 'description', f.description)) from public.fee_schedule f where f.workspace_id = e.workspace_id and f.active), '{}'),
    'rates', coalesce((select jsonb_object_agg(r.code, r.allowed) from public.payer_rates r where r.payer_id = pol.payer_id), '{}'),
    'claim_id', (select c.id from public.claims c where c.encounter_id = e.id and c.status <> 'void' order by c.created_at desc limit 1));
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (e.workspace_id, auth.uid(), 'view', 'coding', e.id::text, null);
  return result;
end $$;

/* ═══════════════════════ making and changing claims ═══════════════════════ */

-- Create a claim from a coded visit, or change one that hasn't gone out.
create or replace function public.claim_save(p_claim uuid, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.claims; e public.encounters; ws uuid; pol public.insurance_policies; l jsonb; i integer := 0; tz text; v_code text; v_units numeric;
begin
  if p_claim is null then
    select * into e from public.encounters where id = (p_data ->> 'encounter_id')::uuid;
    if e.id is null then raise exception 'No such visit'; end if;
    if e.status <> 'signed' then raise exception 'Sign the note before it''s billed'; end if;
    ws := e.workspace_id;
  else
    select * into c from public.claims where id = p_claim for update;
    if c.id is null then raise exception 'No such claim'; end if;
    ws := c.workspace_id;
    if c.status not in ('draft', 'ready', 'rejected', 'denied') then
      raise exception 'This claim is with the insurer. Send a corrected claim instead';
    end if;
  end if;
  if not app.has_role(ws, '{owner,manager,billing}') then raise exception 'Only billing can change claims'; end if;
  select w.timezone into tz from public.workspaces w where w.id = ws;

  select * into pol from public.insurance_policies p where p.id = nullif(p_data ->> 'policy_id', '')::uuid and p.workspace_id = ws;
  if pol.id is null then
    select * into pol from public.insurance_policies p where p.contact_id = coalesce(c.contact_id, e.contact_id) and p.active order by p.id limit 1;
  end if;

  if p_claim is null then
    insert into public.claims (workspace_id, encounter_id, contact_id, policy_id, payer_id, provider_id, service_date, place_of_service, diagnoses, notes)
    values (ws, e.id, e.contact_id, pol.id, pol.payer_id, coalesce(nullif(p_data ->> 'provider_id', '')::uuid, e.provider_id),
            (e.started_at at time zone tz)::date, coalesce(nullif(p_data ->> 'pos', ''), '11'),
            coalesce(app.text_list(p_data -> 'diagnoses'), '{}'), coalesce(p_data ->> 'notes', ''))
    returning * into c;
    update public.encounters set billing = 'claim' where id = e.id;
    perform app.claim_event(c.id, 'created', 'Coded from the ' || lower(e.visit_type) || ' note');
  else
    update public.claims set
      policy_id = coalesce(pol.id, policy_id), payer_id = coalesce(pol.payer_id, payer_id),
      provider_id = coalesce(nullif(p_data ->> 'provider_id', '')::uuid, provider_id),
      place_of_service = coalesce(nullif(p_data ->> 'pos', ''), place_of_service),
      diagnoses = coalesce(app.text_list(p_data -> 'diagnoses'), diagnoses),
      notes = coalesce(p_data ->> 'notes', notes),
      status = case when status = 'ready' then 'draft' else status end
     where id = c.id
    returning * into c;
    perform app.claim_event(c.id, 'edited', 'Changed before sending');
  end if;

  if jsonb_typeof(p_data -> 'lines') = 'array' then
    delete from public.claim_lines where claim_id = c.id;
    for l in select * from jsonb_array_elements(p_data -> 'lines') loop
      v_code := upper(trim(coalesce(l ->> 'code', '')));
      continue when v_code = '';
      i := i + 1;
      v_units := coalesce(nullif(l ->> 'units', '')::numeric, 1);
      insert into public.claim_lines (workspace_id, claim_id, line_no, code, modifiers, pointers, units, charge, ndc)
      values (ws, c.id, i, v_code, coalesce(app.text_list(l -> 'modifiers'), '{}'), coalesce(app.int_list(l -> 'pointers'), '{1}'), v_units,
              coalesce(nullif(l ->> 'charge', '')::numeric, (select f.charge * v_units from public.fee_schedule f where f.workspace_id = ws and f.code = v_code), 0),
              coalesce(l ->> 'ndc', ''));
    end loop;
  end if;
  perform app.claim_refresh(c.id);
  return c.id;
end $$;

-- What the insurer said, line by line, posted onto the claim. The patient's
-- share, less any copay already collected for the visit, goes on their bill.
create or replace function app.post_claim(p_claim uuid, p_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.claims; pl jsonb; ln public.claim_lines; adj jsonb; co numeric; pr numeric; first_denial text; status_code text := coalesce(p_data ->> 'status_code', '1');
begin
  select * into c from public.claims where id = p_claim for update;
  for pl in select * from jsonb_array_elements(coalesce(p_data -> 'lines', '[]')) loop
    select * into ln from public.claim_lines l
     where l.claim_id = c.id and (l.line_no = nullif(pl ->> 'line_no', '')::integer or (pl ->> 'line_no' is null and l.code = upper(pl ->> 'code')))
     order by l.line_no limit 1;
    continue when ln.id is null;
    co := 0; pr := 0;
    for adj in select * from jsonb_array_elements(coalesce(pl -> 'adjustments', '[]')) loop
      if adj ->> 'group' = 'PR' then pr := pr + (adj ->> 'amount')::numeric; else co := co + (adj ->> 'amount')::numeric; end if;
      if first_denial is null and adj ->> 'group' in ('CO', 'OA', 'PI') and adj ->> 'reason' not in ('45', '253', '94')
         and coalesce(nullif(pl ->> 'paid', '')::numeric, 0) = 0 then
        first_denial := (adj ->> 'group') || '-' || (adj ->> 'reason');
      end if;
    end loop;
    update public.claim_lines set
      paid = coalesce(nullif(pl ->> 'paid', '')::numeric, 0),
      allowed = coalesce(nullif(pl ->> 'allowed', '')::numeric, greatest(ln.charge - co, 0)),
      patient_resp = pr,
      adjustments = coalesce(pl -> 'adjustments', '[]')
     where id = ln.id;
  end loop;
  -- Only contractual reductions are written off: above the contracted rate (45),
  -- Medicare's sequestration cut (253), over the charge (94). A denial stays
  -- open until it's appealed, corrected or written off by a person.
  co := coalesce((select sum((a ->> 'amount')::numeric) from jsonb_array_elements(coalesce(p_data -> 'adjustments', '[]')) a
                   where a ->> 'group' <> 'PR' and a ->> 'reason' in ('45', '253', '94')), 0);
  update public.claims set
    paid = (select coalesce(sum(l.paid), 0) from public.claim_lines l where l.claim_id = c.id),
    patient_resp = (select coalesce(sum(l.patient_resp), 0) from public.claim_lines l where l.claim_id = c.id),
    allowed = (select coalesce(sum(coalesce(l.allowed, 0)), 0) from public.claim_lines l where l.claim_id = c.id),
    adjustment = co + (select coalesce(sum(x.amount), 0) from public.claim_lines l
                        cross join lateral (select (a ->> 'amount')::numeric as amount from jsonb_array_elements(l.adjustments) a
                                            where a ->> 'group' <> 'PR' and a ->> 'reason' in ('45', '253', '94')) x
                       where l.claim_id = c.id),
    payer_claim_number = coalesce(nullif(p_data ->> 'payer_claim_number', ''), payer_claim_number),
    adjudicated_at = coalesce(nullif(p_data ->> 'adjudicated_at', '')::timestamptz, now()),
    denial = coalesce(first_denial, ''),
    status = case
      when status_code = '4' then 'denied'
      when (select coalesce(sum(l.paid), 0) from public.claim_lines l where l.claim_id = c.id) = 0
           and (select coalesce(sum(l.patient_resp), 0) from public.claim_lines l where l.claim_id = c.id) = 0 then 'denied'
      when exists (select 1 from public.claim_lines l where l.claim_id = c.id and l.paid = 0 and l.patient_resp = 0) then 'partial'
      else 'paid' end
   where id = c.id
  returning * into c;
  if c.status = 'denied' then
    perform app.claim_event(c.id, 'denied', 'Denied: ' || coalesce(nullif(c.denial, ''), 'no reason given') || case when c.denial <> '' then '. ' || app.carc(c.denial) else '' end);
  else
    perform app.claim_event(c.id, c.status, 'Insurer paid ' || to_char(c.paid, 'FM$999,990.00') || '; patient''s share ' || to_char(c.patient_resp, 'FM$999,990.00')
                                             || case when c.status = 'partial' then '. Some lines weren''t paid: ' || coalesce(nullif(c.denial, ''), 'see the lines') else '' end);
    perform app.bill_patient(c.id);
  end if;
end $$;

-- The patient's share after insurance, minus what they paid at the desk that day.
create or replace function app.bill_patient(p_claim uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.claims; collected numeric; owed numeric; inv uuid; payer_name text; tz text;
begin
  select * into c from public.claims where id = p_claim;
  if c.patient_invoice_id is not null or c.patient_resp <= 0 then return c.patient_invoice_id; end if;
  select w.timezone into tz from public.workspaces w where w.id = c.workspace_id;
  select coalesce(sum(p.amount), 0) into collected
    from public.invoices i join public.invoice_lines il on il.invoice_id = i.id join public.payments p on p.invoice_id = i.id
   where i.contact_id = c.contact_id and i.issued_on = c.service_date and il.description like 'Copay%';
  owed := c.patient_resp - collected;
  if owed <= 0 then
    perform app.claim_event(c.id, 'patient', 'The patient''s share was covered by the copay collected at the visit');
    return null;
  end if;
  select coalesce(py.name, 'insurance') into payer_name from public.payers py where py.id = c.payer_id;
  insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on, due_on, notes)
  values (c.workspace_id, 'invoice', c.contact_id, 'open', 0, (now() at time zone tz)::date, (now() at time zone tz)::date + 21, 'Claim ' || c.number)
  returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
  values (c.workspace_id, inv, 'service', 'Balance after ' || coalesce(payer_name, 'insurance') || ', visit ' || to_char(c.service_date, 'Mon FMDD'), 1, owed);
  update public.claims set patient_invoice_id = inv where id = c.id;
  perform app.claim_event(c.id, 'patient', 'Billed the patient ' || to_char(owed, 'FM$999,990.00') || ' (invoice ' || (select number from public.invoices where id = inv) || ')');
  return inv;
end $$;

create or replace function public.claim_action(p_claim uuid, p_kind text, p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.claims; errs text[]; new_id uuid; amt numeric;
begin
  select * into c from public.claims where id = p_claim for update;
  if c.id is null then raise exception 'No such claim'; end if;
  if not app.has_role(c.workspace_id, '{owner,manager,billing}') then raise exception 'Only billing can change claims'; end if;
  case p_kind
    when 'ready' then
      if c.status not in ('draft', 'rejected') then raise exception 'Only a draft or rejected claim can be made ready'; end if;
      perform app.claim_refresh(c.id);
      select array_agg(x ->> 'message') into errs from public.claims cl cross join lateral jsonb_array_elements(cl.issues) x where cl.id = c.id and x ->> 'level' = 'error';
      if errs is not null then raise exception 'Fix this first: %', errs[1]; end if;
      update public.claims set status = 'ready' where id = c.id;
      perform app.claim_event(c.id, 'ready', 'Passed the checks; ready to send');
    when 'draft' then
      if c.status <> 'ready' then raise exception 'Only a ready claim goes back to draft'; end if;
      update public.claims set status = 'draft' where id = c.id;
      perform app.claim_event(c.id, 'draft', 'Back to draft');
    when 'accepted' then
      if c.status <> 'submitted' then raise exception 'Only a sent claim can be accepted'; end if;
      update public.claims set status = 'accepted' where id = c.id;
      perform app.claim_event(c.id, 'accepted', 'The clearinghouse accepted it and passed it to the insurer');
    when 'rejected' then
      if c.status not in ('submitted', 'accepted') then raise exception 'Only a sent claim can be rejected'; end if;
      update public.claims set status = 'rejected', denial = coalesce(p_data ->> 'reason', '') where id = c.id;
      perform app.claim_event(c.id, 'rejected', 'Rejected before reaching the insurer: ' || coalesce(p_data ->> 'reason', 'no reason given') || '. Fix it and send it again');
    when 'post' then
      if c.status not in ('submitted', 'accepted', 'appealed', 'denied', 'partial') then raise exception 'Post payments on claims that have been sent'; end if;
      perform app.post_claim(c.id, p_data);
    when 'appeal' then
      if c.status not in ('denied', 'partial') then raise exception 'Only a denied or partly paid claim can be appealed'; end if;
      update public.claims set status = 'appealed' where id = c.id;
      perform app.claim_event(c.id, 'appealed', 'Appealed: ' || coalesce(nullif(p_data ->> 'note', ''), 'see notes'));
    when 'replace' then
      -- A corrected claim (frequency 7) the insurer matches to the original by its claim number.
      if c.status not in ('paid', 'partial', 'denied', 'accepted', 'appealed') then raise exception 'Correct a claim the insurer already has; fix a draft directly'; end if;
      insert into public.claims (workspace_id, encounter_id, contact_id, policy_id, payer_id, provider_id, service_date, place_of_service, frequency, replaces_id,
                                 diagnoses, payer_claim_number, notes)
      values (c.workspace_id, c.encounter_id, c.contact_id, c.policy_id, c.payer_id, c.provider_id, c.service_date, c.place_of_service, '7', c.id,
              c.diagnoses, c.payer_claim_number, 'Corrects claim ' || c.number)
      returning id into new_id;
      insert into public.claim_lines (workspace_id, claim_id, line_no, code, modifiers, pointers, units, charge, ndc)
      select workspace_id, new_id, line_no, code, modifiers, pointers, units, charge, ndc from public.claim_lines where claim_id = c.id;
      perform app.claim_refresh(new_id);
      update public.claims set status = 'closed' where id = c.id;
      perform app.claim_event(c.id, 'closed', 'Replaced by a corrected claim');
      perform app.claim_event(new_id, 'created', 'Corrected claim for claim ' || c.number);
    when 'write_off' then
      if c.status in ('closed', 'void', 'draft', 'ready') then raise exception 'Nothing to write off'; end if;
      amt := greatest(c.charge - c.paid - c.patient_resp - c.adjustment, 0);
      update public.claims set adjustment = adjustment + amt, status = 'closed' where id = c.id;
      perform app.claim_event(c.id, 'closed', 'Wrote off ' || to_char(amt, 'FM$999,990.00') || ': ' || coalesce(nullif(p_data ->> 'note', ''), 'no reason given'));
    when 'void' then
      if c.status not in ('draft', 'ready', 'rejected') then raise exception 'Only an unsent claim can be voided'; end if;
      update public.claims set status = 'void' where id = c.id;
      update public.encounters set billing = 'pending' where id = c.encounter_id and c.frequency = '1';
      perform app.claim_event(c.id, 'void', 'Voided; the visit is back in the coding queue');
    when 'bill_patient' then
      perform app.bill_patient(c.id);
    when 'note' then
      perform app.claim_event(c.id, 'note', coalesce(p_data ->> 'note', ''));
    else
      raise exception 'Unknown claim action %', p_kind;
  end case;
  return jsonb_build_object('id', coalesce(new_id, c.id));
end $$;

-- Ready claims into a batch for the clearinghouse. The file itself is written
-- by the app from claim_export and stored with batch_file.
create or replace function public.claims_submit(p_ws uuid, p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.claim_batches; n integer; v_total numeric; cid uuid;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Only billing sends claims'; end if;
  foreach cid in array coalesce(p_ids, '{}') loop perform app.claim_refresh(cid); end loop;
  select count(*), coalesce(sum(charge), 0) into n, v_total from public.claims
   where workspace_id = p_ws and id = any (p_ids) and status = 'ready'
     and not exists (select 1 from jsonb_array_elements(issues) x where x ->> 'level' = 'error');
  if n = 0 then raise exception 'No ready claims to send'; end if;
  insert into public.claim_batches (workspace_id, claim_count, total) values (p_ws, n, v_total) returning * into b;
  update public.claims set status = 'submitted', batch_id = b.id, submitted_at = now()
   where workspace_id = p_ws and id = any (p_ids) and status = 'ready'
     and not exists (select 1 from jsonb_array_elements(issues) x where x ->> 'level' = 'error');
  insert into public.claim_events (workspace_id, claim_id, kind, detail)
  select p_ws, id, 'submitted', 'Sent in batch ' || b.number from public.claims where batch_id = b.id;
  return jsonb_build_object('id', b.id, 'number', b.number, 'count', n, 'total', v_total);
end $$;

create or replace function public.batch_file(p_batch uuid, p_file text)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.claim_batches;
begin
  select * into b from public.claim_batches where id = p_batch;
  if b.id is null or not app.has_role(b.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  update public.claim_batches set file = p_file where id = p_batch;
end $$;

-- Everything the 837 file needs for a batch: practice, insurers, patients, lines. Logged.
create or replace function public.claim_export(p_batch uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.claim_batches; result jsonb;
begin
  select * into b from public.claim_batches where id = p_batch;
  if b.id is null or not app.has_role(b.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  select jsonb_build_object(
    'batch', jsonb_build_object('id', b.id, 'number', b.number, 'created_at', b.created_at),
    'practice', (select to_jsonb(bp) - 'workspace_id' from public.billing_profiles bp where bp.workspace_id = b.workspace_id),
    'claims', coalesce((
      select jsonb_agg(jsonb_build_object(
        'number', c.number, 'service_date', c.service_date, 'pos', c.place_of_service, 'frequency', c.frequency, 'payer_claim_number', c.payer_claim_number,
        'diagnoses', to_jsonb(c.diagnoses), 'charge', c.charge,
        'payer', jsonb_build_object('name', py.name, 'code', py.payer_code, 'kind', py.kind),
        'policy', jsonb_build_object('member_id', pol.member_id, 'group_no', pol.group_no, 'relationship', pol.relationship,
                                     'subscriber_name', pol.subscriber_name, 'subscriber_dob', pol.subscriber_dob),
        'patient', jsonb_build_object('first_name', pt.first_name, 'last_name', pt.last_name, 'dob', pt.dob, 'sex', coalesce(pt.sex, 'U'),
                                      'address', pt.address, 'city', pt.city, 'state', pt.state, 'zip', pt.zip, 'phone', pt.phone),
        'provider', jsonb_build_object('name', s.name, 'npi', s.npi, 'taxonomy', s.taxonomy),
        'lines', (select jsonb_agg(jsonb_build_object('line_no', l.line_no, 'code', l.code, 'modifiers', to_jsonb(l.modifiers), 'pointers', to_jsonb(l.pointers),
                                                      'units', l.units, 'charge', l.charge, 'ndc', l.ndc) order by l.line_no)
                    from public.claim_lines l where l.claim_id = c.id))
        order by c.number)
        from public.claims c
        left join public.payers py on py.id = c.payer_id
        left join public.insurance_policies pol on pol.id = c.policy_id
        join public.contacts pt on pt.id = c.contact_id
        left join public.staff s on s.id = c.provider_id
       where c.batch_id = b.id), '[]'))
  into result;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (b.workspace_id, auth.uid(), 'view', 'claim_export', b.id::text, null);
  return result;
end $$;

-- An 835 the app has read, posted claim by claim. Unmatched claims come back for a person to look at.
create or replace function public.remit_post(p_ws uuid, p_remit jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.remittances; cl jsonb; c public.claims; posted integer := 0; unmatched jsonb := '[]'; py uuid;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Only billing posts payments'; end if;
  select id into py from public.payers where workspace_id = p_ws and (payer_code = coalesce(p_remit ->> 'payer_code', '#') or name = p_remit ->> 'payer_name') limit 1;
  insert into public.remittances (workspace_id, payer_id, payer_name, trace, paid_on, amount, file)
  values (p_ws, py, coalesce((select p.name from public.payers p where p.id = py), p_remit ->> 'payer_name', ''), coalesce(p_remit ->> 'trace', ''), nullif(p_remit ->> 'paid_on', '')::date,
          coalesce(nullif(p_remit ->> 'amount', '')::numeric, 0), coalesce(p_remit ->> 'file', ''))
  returning * into r;
  for cl in select * from jsonb_array_elements(coalesce(p_remit -> 'claims', '[]')) loop
    select * into c from public.claims where workspace_id = p_ws and number::text = cl ->> 'claim_number'
       and status in ('submitted', 'accepted', 'appealed', 'denied', 'partial') order by created_at desc limit 1;
    if c.id is null then
      unmatched := unmatched || jsonb_build_object('claim_number', cl ->> 'claim_number', 'paid', cl ->> 'paid');
      continue;
    end if;
    perform app.post_claim(c.id, cl || jsonb_build_object('adjudicated_at', coalesce(p_remit ->> 'paid_on', now()::text)));
    perform app.claim_event(c.id, 'remit', 'Posted from ' || coalesce(nullif(r.payer_name, ''), 'the insurer') || '''s payment ' || coalesce(p_remit ->> 'trace', ''));
    posted := posted + 1;
  end loop;
  update public.remittances set claim_count = posted where id = r.id;
  return jsonb_build_object('id', r.id, 'posted', posted, 'unmatched', unmatched, 'payer', r.payer_name);
end $$;

-- A visit with no insurance: billed to the patient at the practice's prices, less the self-pay discount.
create or replace function public.bill_self_pay(p_encounter uuid, p_codes text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare e public.encounters; inv uuid; disc numeric; tz text;
begin
  select * into e from public.encounters where id = p_encounter;
  if e.id is null or not app.has_role(e.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  if e.billing <> 'pending' then raise exception 'This visit is already billed'; end if;
  select coalesce(self_pay_discount, 0) into disc from public.billing_profiles where workspace_id = e.workspace_id;
  select w.timezone into tz from public.workspaces w where w.id = e.workspace_id;
  insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on, due_on, notes)
  values (e.workspace_id, 'invoice', e.contact_id, 'open', 0, (e.started_at at time zone tz)::date, (now() at time zone tz)::date + 21, 'Self-pay visit')
  returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
  select e.workspace_id, inv, 'service', f.description, 1, round(f.charge * (1 - coalesce(disc, 0) / 100), 2)
    from public.fee_schedule f where f.workspace_id = e.workspace_id and f.code = any (p_codes);
  if not exists (select 1 from public.invoice_lines where invoice_id = inv) then raise exception 'None of those codes are on the fee schedule'; end if;
  update public.encounters set billing = 'self_pay' where id = e.id;
  return inv;
end $$;

create or replace function public.mark_no_charge(p_encounter uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare e public.encounters;
begin
  select * into e from public.encounters where id = p_encounter;
  if e.id is null or not app.has_role(e.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  update public.encounters set billing = 'no_charge' where id = e.id and billing = 'pending';
end $$;

-- One claim with everything on it, for its page. Logged like a chart opening.
create or replace function public.claim_view(p_claim uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.claims; result jsonb;
begin
  select * into c from public.claims where id = p_claim;
  if c.id is null or not app.has_role(c.workspace_id, '{owner,manager,billing,provider}') then raise exception 'Not found'; end if;
  select to_jsonb(c) || jsonb_build_object(
    'patient', (select jsonb_build_object('id', pt.id, 'name', trim(pt.first_name || ' ' || pt.last_name), 'dob', pt.dob, 'sex', pt.sex,
                                          'address', pt.address, 'city', pt.city, 'state', pt.state, 'zip', pt.zip, 'phone', pt.phone) from public.contacts pt where pt.id = c.contact_id),
    'payer', (select to_jsonb(py) from public.payers py where py.id = c.payer_id),
    'policy', (select to_jsonb(pol) - 'workspace_id' from public.insurance_policies pol where pol.id = c.policy_id),
    'provider', (select jsonb_build_object('name', s.name, 'npi', s.npi, 'taxonomy', s.taxonomy) from public.staff s where s.id = c.provider_id),
    'practice', (select to_jsonb(bp) - 'workspace_id' from public.billing_profiles bp where bp.workspace_id = c.workspace_id),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) - 'workspace_id' order by l.line_no) from public.claim_lines l where l.claim_id = c.id), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('at', ev.at, 'kind', ev.kind, 'detail', ev.detail,
                                                            'by', (select m.name from public.members m where m.user_id = ev.by_user and m.workspace_id = c.workspace_id)) order by ev.at, ev.id)
                        from public.claim_events ev where ev.claim_id = c.id), '[]'),
    'rates', coalesce((select jsonb_object_agg(r.code, r.allowed) from public.payer_rates r where r.payer_id = c.payer_id), '{}'),
    'batch_number', (select b.number from public.claim_batches b where b.id = c.batch_id),
    'invoice_number', (select i.number from public.invoices i where i.id = c.patient_invoice_id),
    'replaces_number', (select o.number from public.claims o where o.id = c.replaces_id),
    'visit', (select jsonb_build_object('id', e.id, 'visit_type', e.visit_type) from public.encounters e where e.id = c.encounter_id))
  into result;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (c.workspace_id, auth.uid(), 'view', 'claim', c.id::text, null);
  return result;
end $$;

/* ═══════════════════════ copays at the desk ═══════════════════════ */

-- Finishing a clinic visit collects what the desk collects: the copay for an
-- insured patient (the rest waits on the claim), or the self-pay price.
create or replace function public.complete_appointment(p_appt uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare a public.appointments; inv uuid; svc public.services; w public.workspaces; pol public.insurance_policies; disc numeric;
begin
  select * into a from public.appointments where id = p_appt for update;
  if a.id is null or not app.is_member(a.workspace_id) then raise exception 'Not allowed'; end if;
  if a.invoice_id is not null then return a.invoice_id; end if;
  select * into svc from public.services where id = a.service_id;
  select * into w from public.workspaces where id = a.workspace_id;
  if w.industry = 'clinic' then
    select * into pol from public.insurance_policies p where p.contact_id = a.contact_id and p.active order by p.id limit 1;
    if pol.id is not null then
      if pol.copay > 0 then
        insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, due_on)
        values (a.workspace_id, 'invoice', a.contact_id, 'open', 0, current_date) returning id into inv;
        insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
        values (a.workspace_id, inv, 'service', 'Copay, ' || pol.payer, 1, pol.copay);
      end if;
      update public.appointments set status = 'completed', invoice_id = inv where id = p_appt;
      return inv;
    end if;
    select coalesce(self_pay_discount, 0) into disc from public.billing_profiles where workspace_id = a.workspace_id;
  end if;
  -- Nothing to charge (a free intro session): finished, no bill.
  if coalesce(a.price, 0) <= 0 then
    update public.appointments set status = 'completed' where id = p_appt;
    return null;
  end if;
  insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, due_on)
  values (a.workspace_id, 'invoice', a.contact_id, 'open', 0, current_date) returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
  values (a.workspace_id, inv, 'service', coalesce(svc.name, nullif(a.title, ''), 'Visit'), 1, round(a.price * (1 - coalesce(disc, 0) / 100), 2));
  update public.appointments set status = 'completed', invoice_id = inv where id = p_appt;
  return inv;
end $$;

-- Badges: how many visits wait to be coded and how many claims need a person.
create or replace function public.billing_counts(p_ws uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when app.has_role(p_ws, '{owner,manager,billing,provider}') then jsonb_build_object(
    'to_code', (select count(*) from public.encounters e where e.workspace_id = p_ws and e.status = 'signed' and e.billing = 'pending' and e.started_at > now() - interval '120 days'),
    'attention', (select count(*) from public.claims c where c.workspace_id = p_ws and (c.status in ('rejected', 'denied')
                     or (c.status = 'draft' and exists (select 1 from jsonb_array_elements(c.issues) x where x ->> 'level' = 'error')))),
    'ready', (select count(*) from public.claims c where c.workspace_id = p_ws and c.status = 'ready'))
  else '{}'::jsonb end
$$;
