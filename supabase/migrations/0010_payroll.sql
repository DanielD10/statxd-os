-- StatXD OS — payroll, done in house: hours from the time clock, overtime by
-- workweek, federal withholding from IRS Publication 15-T, Social Security,
-- Medicare, FUTA and Texas unemployment, deductions, pay stubs, and the
-- numbers for Forms 941, 940, the TWC quarterly report, W-2s and 1099s.
-- Texas has no state income tax. Pay amounts are computed here, in one
-- place, so the screen, the stubs and the tax reports always agree.

/* ═══════════════════════ the tax figures ═══════════════════════ */

create table app.tax_years (
  year integer primary key,
  ss_rate numeric(6, 4) not null,
  ss_base numeric(12, 2) not null,
  med_rate numeric(6, 4) not null,
  addl_med_rate numeric(6, 4) not null,
  addl_med_threshold numeric(12, 2) not null,
  futa_rate numeric(6, 4) not null,
  futa_base numeric(12, 2) not null,
  -- Publication 15-T, Worksheet 1A line 1g, when the Step 2 box isn't checked.
  line1g_mfj numeric(12, 2) not null,
  line1g_other numeric(12, 2) not null,
  -- Form 1099-NEC is due for a contractor paid at least this much in the year.
  nec_threshold numeric(12, 2) not null,
  min_wage numeric(6, 2) not null,
  -- The flat rate for bonuses paid on their own check (supplemental wages).
  supplemental_rate numeric(5, 4) not null default 0.22
);

insert into app.tax_years values
  (2026, 0.062, 184500, 0.0145, 0.009, 200000, 0.006, 7000, 12900, 8600, 2000, 7.25),
  (2027, 0.062, 192300, 0.0145, 0.009, 200000, 0.006, 7000, 12900, 8600, 2000, 7.25);

-- The annual Percentage Method Tables for Automated Payroll Systems (Forms W-4
-- from 2020 or later): each row's start (A), tentative amount (C) and rate.
create table app.fit_brackets (
  year integer not null references app.tax_years (year),
  schedule text not null check (schedule in ('standard', 'step2')),
  status text not null check (status in ('married', 'single', 'head')),
  a numeric(12, 2) not null,
  c numeric(12, 2) not null,
  rate numeric(5, 4) not null,
  primary key (year, schedule, status, a)
);

insert into app.fit_brackets (year, schedule, status, a, c, rate) values
  (2026, 'standard', 'head', 0, 0.00, 0),
  (2026, 'standard', 'head', 15550, 0.00, 0.10),
  (2026, 'standard', 'head', 33250, 1770.00, 0.12),
  (2026, 'standard', 'head', 83000, 7740.00, 0.22),
  (2026, 'standard', 'head', 121250, 16155.00, 0.24),
  (2026, 'standard', 'head', 217300, 39207.00, 0.32),
  (2026, 'standard', 'head', 271750, 56631.00, 0.35),
  (2026, 'standard', 'head', 656150, 191171.00, 0.37),
  (2026, 'standard', 'married', 0, 0.00, 0),
  (2026, 'standard', 'married', 19300, 0.00, 0.10),
  (2026, 'standard', 'married', 44100, 2480.00, 0.12),
  (2026, 'standard', 'married', 120100, 11600.00, 0.22),
  (2026, 'standard', 'married', 230700, 35932.00, 0.24),
  (2026, 'standard', 'married', 422850, 82048.00, 0.32),
  (2026, 'standard', 'married', 531750, 116896.00, 0.35),
  (2026, 'standard', 'married', 788000, 206583.50, 0.37),
  (2026, 'standard', 'single', 0, 0.00, 0),
  (2026, 'standard', 'single', 7500, 0.00, 0.10),
  (2026, 'standard', 'single', 19900, 1240.00, 0.12),
  (2026, 'standard', 'single', 57900, 5800.00, 0.22),
  (2026, 'standard', 'single', 113200, 17966.00, 0.24),
  (2026, 'standard', 'single', 209275, 41024.00, 0.32),
  (2026, 'standard', 'single', 263725, 58448.00, 0.35),
  (2026, 'standard', 'single', 648100, 192979.25, 0.37),
  (2026, 'step2', 'head', 0, 0.00, 0),
  (2026, 'step2', 'head', 12075, 0.00, 0.10),
  (2026, 'step2', 'head', 20925, 885.00, 0.12),
  (2026, 'step2', 'head', 45800, 3870.00, 0.22),
  (2026, 'step2', 'head', 64925, 8077.50, 0.24),
  (2026, 'step2', 'head', 112950, 19603.50, 0.32),
  (2026, 'step2', 'head', 140175, 28315.50, 0.35),
  (2026, 'step2', 'head', 332375, 95585.50, 0.37),
  (2026, 'step2', 'married', 0, 0.00, 0),
  (2026, 'step2', 'married', 16100, 0.00, 0.10),
  (2026, 'step2', 'married', 28500, 1240.00, 0.12),
  (2026, 'step2', 'married', 66500, 5800.00, 0.22),
  (2026, 'step2', 'married', 121800, 17966.00, 0.24),
  (2026, 'step2', 'married', 217875, 41024.00, 0.32),
  (2026, 'step2', 'married', 272325, 58448.00, 0.35),
  (2026, 'step2', 'married', 400450, 103291.75, 0.37),
  (2026, 'step2', 'single', 0, 0.00, 0),
  (2026, 'step2', 'single', 8050, 0.00, 0.10),
  (2026, 'step2', 'single', 14250, 620.00, 0.12),
  (2026, 'step2', 'single', 33250, 2900.00, 0.22),
  (2026, 'step2', 'single', 60900, 8983.00, 0.24),
  (2026, 'step2', 'single', 108938, 20512.00, 0.32),
  (2026, 'step2', 'single', 136163, 29224.00, 0.35),
  (2026, 'step2', 'single', 328350, 96489.63, 0.37),
  (2027, 'standard', 'head', 0, 0.00, 0),
  (2027, 'standard', 'head', 16325, 0.00, 0.10),
  (2027, 'standard', 'head', 34575, 1825.00, 0.12),
  (2027, 'standard', 'head', 85975, 7993.00, 0.22),
  (2027, 'standard', 'head', 125425, 16672.00, 0.24),
  (2027, 'standard', 'head', 224625, 40480.00, 0.32),
  (2027, 'standard', 'head', 280875, 58480.00, 0.35),
  (2027, 'standard', 'head', 677675, 197360.00, 0.37),
  (2027, 'standard', 'married', 0, 0.00, 0),
  (2027, 'standard', 'married', 20300, 0.00, 0.10),
  (2027, 'standard', 'married', 45900, 2560.00, 0.12),
  (2027, 'standard', 'married', 124350, 11974.00, 0.22),
  (2027, 'standard', 'married', 238550, 37098.00, 0.24),
  (2027, 'standard', 'married', 436950, 84714.00, 0.32),
  (2027, 'standard', 'married', 549400, 120698.00, 0.35),
  (2027, 'standard', 'married', 813950, 213290.50, 0.37),
  (2027, 'standard', 'single', 0, 0.00, 0),
  (2027, 'standard', 'single', 8000, 0.00, 0.10),
  (2027, 'standard', 'single', 20800, 1280.00, 0.12),
  (2027, 'standard', 'single', 60025, 5987.00, 0.22),
  (2027, 'standard', 'single', 117125, 18549.00, 0.24),
  (2027, 'standard', 'single', 216325, 42357.00, 0.32),
  (2027, 'standard', 'single', 272550, 60349.00, 0.35),
  (2027, 'standard', 'single', 669375, 199237.75, 0.37),
  (2027, 'step2', 'head', 0, 0.00, 0),
  (2027, 'step2', 'head', 12463, 0.00, 0.10),
  (2027, 'step2', 'head', 21588, 912.50, 0.12),
  (2027, 'step2', 'head', 47288, 3996.50, 0.22),
  (2027, 'step2', 'head', 67013, 8336.00, 0.24),
  (2027, 'step2', 'head', 116613, 20240.00, 0.32),
  (2027, 'step2', 'head', 144738, 29240.00, 0.35),
  (2027, 'step2', 'head', 343138, 98680.00, 0.37),
  (2027, 'step2', 'married', 0, 0.00, 0),
  (2027, 'step2', 'married', 16600, 0.00, 0.10),
  (2027, 'step2', 'married', 29400, 1280.00, 0.12),
  (2027, 'step2', 'married', 68625, 5987.00, 0.22),
  (2027, 'step2', 'married', 125725, 18549.00, 0.24),
  (2027, 'step2', 'married', 224925, 42357.00, 0.32),
  (2027, 'step2', 'married', 281150, 60349.00, 0.35),
  (2027, 'step2', 'married', 413425, 106645.25, 0.37),
  (2027, 'step2', 'single', 0, 0.00, 0),
  (2027, 'step2', 'single', 8300, 0.00, 0.10),
  (2027, 'step2', 'single', 14700, 640.00, 0.12),
  (2027, 'step2', 'single', 34313, 2993.50, 0.22),
  (2027, 'step2', 'single', 62863, 9274.50, 0.24),
  (2027, 'step2', 'single', 112463, 21178.50, 0.32),
  (2027, 'step2', 'single', 140575, 30174.50, 0.35),
  (2027, 'step2', 'single', 338988, 99618.88, 0.37);

-- Federal income tax to withhold for one pay period: Worksheet 1A.
create or replace function app.fit_withholding(p_year integer, p_status text, p_step2 boolean, p_wages numeric, p_periods integer,
                                               p_other numeric, p_deductions numeric, p_credits numeric, p_extra numeric)
returns numeric language plpgsql stable set search_path = '' as $$
declare ty app.tax_years; adj numeric; b app.fit_brackets; tentative numeric;
begin
  -- The pay date's year; past the newest year on file, the newest tables.
  select y.* into ty from app.tax_years y where y.year <= p_year order by y.year desc limit 1;
  if ty.year is null then select y.* into ty from app.tax_years y order by y.year limit 1; end if;
  -- Lines 1a to 1i: the adjusted annual wage.
  adj := p_wages * p_periods + coalesce(p_other, 0)
         - coalesce(p_deductions, 0) - case when p_step2 then 0 when p_status = 'married' then ty.line1g_mfj else ty.line1g_other end;
  if adj <= 0 then return round(greatest(coalesce(p_extra, 0), 0), 2); end if;
  -- Lines 2a to 2h: the tentative amount from the annual table, per period.
  select f.* into b from app.fit_brackets f
   where f.year = ty.year and f.schedule = case when p_step2 then 'step2' else 'standard' end and f.status = p_status and f.a <= adj
   order by f.a desc limit 1;
  tentative := (b.c + (adj - b.a) * b.rate) / p_periods;
  -- Lines 3a to 4b: less the credits, plus any extra the employee asked for.
  return round(greatest(tentative - coalesce(p_credits, 0) / p_periods, 0) + greatest(coalesce(p_extra, 0), 0), 2);
end $$;

create or replace function app.periods_per_year(p_freq text) returns integer language sql immutable as $$
  select case p_freq when 'weekly' then 52 when 'biweekly' then 26 when 'semimonthly' then 24 else 12 end
$$;

-- The pay period that holds a day.
create or replace function app.pay_period(p_freq text, p_anchor date, p_day date)
returns table (period_start date, period_end date) language plpgsql immutable as $$
declare len integer; e date;
begin
  if p_freq in ('weekly', 'biweekly') then
    len := case p_freq when 'weekly' then 7 else 14 end;
    e := p_anchor + (ceil((p_day - p_anchor)::numeric / len))::integer * len;
    return query select e - len + 1, e;
  elsif p_freq = 'semimonthly' then
    if extract(day from p_day) <= 15 then
      return query select date_trunc('month', p_day)::date, date_trunc('month', p_day)::date + 14;
    else
      return query select date_trunc('month', p_day)::date + 15, (date_trunc('month', p_day) + interval '1 month - 1 day')::date;
    end if;
  else
    return query select date_trunc('month', p_day)::date, (date_trunc('month', p_day) + interval '1 month - 1 day')::date;
  end if;
end $$;

/* ═══════════════════════ the business and its people ═══════════════════════ */

create table public.payroll_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  legal_name text not null default '' check (length(legal_name) <= 80),
  ein text check (ein is null or ein ~ '^[0-9]{2}-?[0-9]{7}$'),
  address text not null default '',
  city text not null default '',
  state text not null default 'TX' check (state ~ '^[A-Z]{2}$'),
  zip text not null default '',
  -- Texas Workforce Commission: the account number and this employer's rate (2.7% for most new employers).
  twc_account text not null default '',
  suta_rate numeric(6, 4) not null default 0.027 check (suta_rate between 0 and 0.1),
  suta_base numeric(12, 2) not null default 9000,
  deposit_schedule text not null default 'monthly' check (deposit_schedule in ('monthly', 'semiweekly')),
  frequency text not null default 'biweekly' check (frequency in ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  -- The last day of any one pay period, for weekly and every-other-week pay.
  period_anchor date,
  pay_delay integer not null default 4 check (pay_delay between 0 and 14),
  workweek_start integer not null default 0 check (workweek_start between 0 and 6),
  next_check integer not null default 1001,
  -- Direct deposit goes out through the business's own bank, as an ACH file. The account
  -- number is encrypted by the app before it's stored; only the last four are readable here.
  bank_name text not null default '',
  bank_routing text check (bank_routing is null or bank_routing ~ '^[0-9]{9}$'),
  bank_account_enc text,
  bank_account_last4 text,
  bank_type text not null default 'checking' check (bank_type in ('checking', 'savings')),
  ach_company_id text not null default '',
  -- Some banks want the file to carry its own offsetting debit.
  ach_balanced boolean not null default false
);

create table public.employees (
  staff_id uuid primary key references public.staff (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null default 'w2' check (kind in ('w2', '1099')),
  legal_name text not null default '' check (length(legal_name) <= 80),
  hire_date date,
  end_date date,
  -- Salaried managers and professionals are exempt from overtime; everyone else isn't.
  exempt boolean not null default false,
  -- Form W-4 (2020 or later).
  w4_on_file boolean not null default false,
  filing_status text not null default 'single' check (filing_status in ('single', 'married', 'head')),
  step2 boolean not null default false,
  credits numeric(10, 2) not null default 0 check (credits >= 0),
  other_income numeric(12, 2) not null default 0 check (other_income >= 0),
  deductions numeric(12, 2) not null default 0 check (deductions >= 0),
  extra_withholding numeric(10, 2) not null default 0 check (extra_withholding >= 0),
  no_fit boolean not null default false,
  address text not null default '',
  city text not null default '',
  state text not null default 'TX',
  zip text not null default '',
  -- Social Security number (or a contractor's tax ID), encrypted by the app. Only the last four are readable.
  ssn_enc text,
  ssn_last4 text check (ssn_last4 is null or ssn_last4 ~ '^[0-9]{4}$'),
  pay_method text not null default 'check' check (pay_method in ('check', 'direct_deposit')),
  bank_routing text check (bank_routing is null or bank_routing ~ '^[0-9]{9}$'),
  bank_account_enc text,
  bank_account_last4 text,
  bank_type text not null default 'checking' check (bank_type in ('checking', 'savings')),
  -- Treasury tipped occupation code, for box 14b of the W-2.
  tip_code text not null default ''
);

create table public.payroll_deductions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  staff_id uuid not null references public.staff (id) on delete cascade,
  kind text not null check (kind in ('401k', 'roth_401k', 'section125', 'hsa', 'garnishment', 'loan', 'other')),
  label text not null default '',
  amount numeric(10, 2) not null default 0 check (amount >= 0),
  percent numeric(5, 2) not null default 0 check (percent between 0 and 100),
  active boolean not null default true
);

create table public.pay_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  period_start date not null,
  period_end date not null,
  pay_date date not null,
  -- A regular run pays a period off the clock; an off-cycle run pays only what's added to it, like a bonus.
  kind text not null default 'regular' check (kind in ('regular', 'off_cycle')),
  status text not null default 'draft' check (status in ('draft', 'approved', 'paid', 'void')),
  gross numeric(12, 2) not null default 0,
  employee_taxes numeric(12, 2) not null default 0,
  deductions numeric(12, 2) not null default 0,
  net numeric(12, 2) not null default 0,
  employer_taxes numeric(12, 2) not null default 0,
  warnings jsonb not null default '[]',
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid,
  paid_at timestamptz,
  check (period_end >= period_start)
);
create trigger number_run before insert on public.pay_runs for each row execute function app.number_row();
create unique index pay_runs_one_per_period on public.pay_runs (workspace_id, period_start, period_end) where status <> 'void' and kind = 'regular';

-- What a person adds to a run before approving it: a bonus, cash tips, hours the clock missed, a reimbursement.
create table public.pay_run_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  run_id uuid not null references public.pay_runs (id) on delete cascade,
  staff_id uuid not null references public.staff (id) on delete cascade,
  kind text not null check (kind in ('bonus', 'tips', 'hours', 'reimbursement', 'commission', 'other')),
  hours numeric(8, 2) not null default 0,
  amount numeric(12, 2) not null default 0,
  note text not null default '' check (length(note) <= 200)
);

create table public.pay_stubs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  run_id uuid not null references public.pay_runs (id) on delete cascade,
  staff_id uuid not null references public.staff (id) on delete cascade,
  kind text not null default 'w2',
  pay_type text not null default 'hourly',
  rate numeric(12, 2) not null default 0,
  regular_hours numeric(8, 2) not null default 0,
  overtime_hours numeric(8, 2) not null default 0,
  earnings jsonb not null default '[]',
  gross numeric(12, 2) not null default 0,
  overtime_premium numeric(12, 2) not null default 0,
  tips numeric(12, 2) not null default 0,
  reimbursements numeric(12, 2) not null default 0,
  fit_wages numeric(12, 2) not null default 0,
  ss_wages numeric(12, 2) not null default 0,
  medicare_wages numeric(12, 2) not null default 0,
  futa_wages numeric(12, 2) not null default 0,
  suta_wages numeric(12, 2) not null default 0,
  fit numeric(12, 2) not null default 0,
  ss numeric(12, 2) not null default 0,
  medicare numeric(12, 2) not null default 0,
  addl_medicare numeric(12, 2) not null default 0,
  deductions jsonb not null default '[]',
  pretax numeric(12, 2) not null default 0,
  post_tax numeric(12, 2) not null default 0,
  net numeric(12, 2) not null default 0,
  employer_ss numeric(12, 2) not null default 0,
  employer_medicare numeric(12, 2) not null default 0,
  futa numeric(12, 2) not null default 0,
  suta numeric(12, 2) not null default 0,
  pay_method text not null default 'check',
  check_number integer,
  notes jsonb not null default '[]',
  unique (run_id, staff_id)
);
create index on public.pay_stubs (staff_id);

/* ═══════════════════════ who sees what ═══════════════════════ */

do $$
declare t text;
begin
  -- Owners and managers run payroll and set it up.
  foreach t in array array['payroll_settings', 'employees', 'payroll_deductions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (app.has_role(workspace_id, ''{owner,manager}'')) with check (app.has_role(workspace_id, ''{owner,manager}''))', t || '_leads', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
  -- Runs and stubs change only through the functions below.
  foreach t in array array['pay_runs', 'pay_run_items', 'pay_stubs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;
create policy pay_runs_read on public.pay_runs for select to authenticated using (app.has_role(workspace_id, '{owner,manager}'));
create policy pay_run_items_read on public.pay_run_items for select to authenticated using (app.has_role(workspace_id, '{owner,manager}'));
-- Everyone sees their own pay stubs, once the run is approved. (The run itself stays
-- hidden from them, so the check runs with the function owner's rights.)
create or replace function app.own_stub(p_staff uuid, p_run uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff s where s.id = p_staff and s.user_id = auth.uid())
     and exists (select 1 from public.pay_runs r where r.id = p_run and r.status in ('approved', 'paid'))
$$;
create policy pay_stubs_read on public.pay_stubs for select to authenticated using (
  app.has_role(workspace_id, '{owner,manager}') or app.own_stub(staff_id, run_id));

/* ═══════════════════════ hours and pay ═══════════════════════ */

-- Hours on the time clock in a period, split by workweek: past 40 in a week is overtime.
-- Days earlier in a workweek that started in the last period count toward its 40.
create or replace function app.period_hours(p_staff uuid, p_from date, p_to date, p_tz text, p_week_start integer)
returns table (regular numeric, overtime numeric) language plpgsql stable security definer set search_path = '' as $$
declare d record; cur date; wk date; cum numeric := 0; reg numeric := 0; ot numeric := 0;
begin
  for d in
    select (e.clock_in at time zone p_tz)::date as day, sum(extract(epoch from (e.clock_out - e.clock_in)) / 3600.0) as hrs
      from public.time_entries e
     where e.staff_id = p_staff and e.clock_out is not null and (e.clock_in at time zone p_tz)::date between p_from - 6 and p_to
     group by 1 order by 1
  loop
    wk := d.day - ((extract(dow from d.day)::integer - p_week_start + 7) % 7);
    if cur is distinct from wk then cur := wk; cum := 0; end if;
    if d.day >= p_from then
      reg := reg + greatest(least(d.hrs, 40 - cum), 0);
      ot := ot + greatest(d.hrs - greatest(40 - cum, 0), 0);
    end if;
    cum := cum + d.hrs;
  end loop;
  return query select round(reg, 2), round(ot, 2);
end $$;

-- Everything on one pay run, figured again from the clock, pay rates, W-4s,
-- deductions and what's been added by hand. Only while it's a draft.
create or replace function app.pay_run_calc(p_run uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r public.pay_runs; w public.workspaces; ps public.payroll_settings; ty app.tax_years; periods integer; yr integer;
  e record; h record; d record; ytd record; it record;
  earn jsonb; ded jsonb; notes jsonb; gross numeric; ot_premium numeric; tips numeric; reimb numeric; comm numeric; base_pay numeric;
  pre_fit numeric; pre_fica numeric; post numeric; amt numeric;
  fit_w numeric; fica_w numeric; v_fit numeric; v_ss numeric; v_med numeric; v_addl numeric;
  ss_w numeric; futa_w numeric; suta_w numeric; v_net numeric; run_warn jsonb := '[]';
begin
  select * into r from public.pay_runs where id = p_run for update;
  if r.status <> 'draft' then raise exception 'Only a draft run can be figured again'; end if;
  select * into w from public.workspaces where id = r.workspace_id;
  select * into ps from public.payroll_settings where workspace_id = r.workspace_id;
  yr := extract(year from r.pay_date)::integer;
  select y.* into ty from app.tax_years y where y.year <= yr order by y.year desc limit 1;
  periods := app.periods_per_year(coalesce(ps.frequency, 'biweekly'));
  delete from public.pay_stubs where run_id = r.id;

  for e in
    select s.id, s.name, s.title, sp.pay_type, sp.rate, em.*
      from public.employees em join public.staff s on s.id = em.staff_id
      left join public.staff_pay sp on sp.staff_id = s.id
     where em.workspace_id = r.workspace_id and s.active
       and (em.hire_date is null or em.hire_date <= r.period_end) and (em.end_date is null or em.end_date >= r.period_start)
     order by s.name
  loop
    earn := '[]'; ded := '[]'; notes := '[]';
    gross := 0; ot_premium := 0; tips := 0; reimb := 0; comm := 0; base_pay := 0;
    amt := coalesce((select sum(i.hours) from public.pay_run_items i where i.run_id = r.id and i.staff_id = e.id and i.kind = 'hours'), 0);
    if r.kind = 'off_cycle' then
      select amt as regular, 0::numeric as overtime into h;
    else
      select * into h from app.period_hours(e.id, r.period_start, r.period_end, w.timezone, coalesce(ps.workweek_start, 0));
      h.regular := h.regular + amt;
    end if;
    -- Exempt employees and contractors don't earn overtime: their hours are just hours.
    if e.exempt or e.kind = '1099' then h.regular := h.regular + h.overtime; h.overtime := 0; end if;

    if e.pay_type is null then
      notes := notes || to_jsonb('No pay rate on file. Set one on the Team page.'::text);
    elsif e.pay_type = 'hourly' then
      if h.regular > 0 then
        earn := earn || jsonb_build_object('label', 'Regular', 'kind', 'regular', 'hours', h.regular, 'rate', e.rate, 'amount', round(h.regular * e.rate, 2));
        base_pay := round(h.regular * e.rate, 2);
      end if;
      if h.overtime > 0 then
        earn := earn || jsonb_build_object('label', 'Overtime', 'kind', 'overtime', 'hours', h.overtime, 'rate', round(e.rate * 1.5, 2), 'amount', round(h.overtime * e.rate * 1.5, 2));
        base_pay := base_pay + round(h.overtime * e.rate * 1.5, 2);
        -- The half-time premium is what counts as qualified overtime (W-2 box 12, code TT).
        ot_premium := round(h.overtime * e.rate * 0.5, 2);
      end if;
    elsif e.pay_type = 'salary' then
      if r.kind = 'regular' then
        base_pay := round(e.rate / periods, 2);
        earn := earn || jsonb_build_object('label', 'Salary', 'kind', 'salary', 'hours', null, 'rate', null, 'amount', base_pay);
        -- Salaried but not exempt: the salary covers 40 hours a week; past that is time and a half.
        if h.overtime > 0 then
          amt := round(h.overtime * e.rate / 2080 * 1.5, 2);
          earn := earn || jsonb_build_object('label', 'Overtime', 'kind', 'overtime', 'hours', h.overtime, 'rate', round(e.rate / 2080 * 1.5, 2), 'amount', amt);
          base_pay := base_pay + amt;
          ot_premium := round(h.overtime * e.rate / 2080 * 0.5, 2);
        end if;
      end if;
    elsif r.kind = 'regular' then
      -- Commission: a share of the sessions they did, never below minimum wage for their hours.
      select coalesce(sum(a.price), 0) into amt from public.appointments a
       where a.staff_id = e.id and a.status = 'completed'
         and (a.starts_at at time zone w.timezone)::date between r.period_start and r.period_end;
      comm := round(amt * e.rate / 100, 2);
      earn := earn || jsonb_build_object('label', 'Commission, ' || rtrim(rtrim(e.rate::text, '0'), '.') || '% of ' || to_char(amt, 'FM$999,990.00'), 'kind', 'commission', 'hours', null, 'rate', null, 'amount', comm);
      base_pay := comm;
      if e.kind = 'w2' and not e.exempt and comm < round((h.regular + h.overtime) * ty.min_wage, 2) then
        amt := round((h.regular + h.overtime) * ty.min_wage, 2) - comm;
        earn := earn || jsonb_build_object('label', 'Minimum wage make-up', 'kind', 'regular', 'hours', h.regular + h.overtime, 'rate', ty.min_wage, 'amount', amt);
        base_pay := base_pay + amt;
      end if;
      -- Overtime on commission: half the week's regular rate (pay over hours) for each hour past 40.
      if h.overtime > 0 and base_pay > 0 then
        amt := round(base_pay / (h.regular + h.overtime) * 0.5 * h.overtime, 2);
        earn := earn || jsonb_build_object('label', 'Overtime premium', 'kind', 'overtime', 'hours', h.overtime, 'rate', round(base_pay / (h.regular + h.overtime) * 0.5, 2), 'amount', amt);
        base_pay := base_pay + amt;
        ot_premium := amt;
      end if;
    end if;

    for it in select * from public.pay_run_items i where i.run_id = r.id and i.staff_id = e.id and i.kind <> 'hours' order by i.kind loop
      -- What the owner typed is the line's name on the stub; without a note, the kind of pay.
      earn := earn || jsonb_build_object('label', coalesce(nullif(it.note, ''), case it.kind when 'tips' then 'Cash tips' when 'reimbursement' then 'Reimbursement'
                                                   when 'commission' then 'Commission' when 'bonus' then 'Bonus' else 'Other pay' end),
                                         'kind', it.kind, 'hours', null, 'rate', null, 'amount', it.amount);
      if it.kind = 'tips' then tips := tips + it.amount;
      elsif it.kind = 'reimbursement' then reimb := reimb + it.amount;
      else base_pay := base_pay + it.amount; end if;
    end loop;
    -- Reported cash tips are wages: taxed, but the employee already has the cash.
    gross := base_pay + tips;

    if e.pay_type is null and r.kind = 'regular' then run_warn := run_warn || to_jsonb((e.name || ' has no pay rate on file.')::text); end if;
    if gross <= 0 and reimb <= 0 then continue; end if;
    -- Contractors are paid what they're owed, with nothing withheld; they get a 1099-NEC.
    if e.kind = '1099' then
      insert into public.pay_stubs (workspace_id, run_id, staff_id, kind, pay_type, rate, regular_hours, overtime_hours, earnings, gross, reimbursements, net, pay_method, notes)
      values (r.workspace_id, r.id, e.id, '1099', coalesce(e.pay_type, 'hourly'), coalesce(e.rate, 0), h.regular, h.overtime, earn, gross, reimb, gross + reimb, e.pay_method, notes);
      continue;
    end if;

    -- Deductions: 401(k) comes out before income tax; cafeteria plans and HSAs before every tax.
    pre_fit := 0; pre_fica := 0; post := 0;
    for d in select * from public.payroll_deductions x where x.staff_id = e.id and x.active order by x.kind loop
      amt := round(least(d.amount + base_pay * d.percent / 100, greatest(base_pay - pre_fit - post, 0)), 2);
      continue when amt <= 0;
      ded := ded || jsonb_build_object('label', coalesce(nullif(d.label, ''), d.kind), 'kind', d.kind, 'amount', amt, 'pretax', d.kind in ('401k', 'section125', 'hsa'));
      if d.kind = '401k' then pre_fit := pre_fit + amt;
      elsif d.kind in ('section125', 'hsa') then pre_fit := pre_fit + amt; pre_fica := pre_fica + amt;
      else post := post + amt; end if;
    end loop;

    -- Year to date, from runs already approved this calendar year (by pay date).
    select coalesce(sum(s.ss_wages), 0) as ss, coalesce(sum(s.medicare_wages), 0) as med, coalesce(sum(s.futa_wages), 0) as futa,
           coalesce(sum(s.suta_wages), 0) as suta into ytd
      from public.pay_stubs s join public.pay_runs x on x.id = s.run_id
     where s.staff_id = e.id and x.status in ('approved', 'paid') and x.id <> r.id
       and extract(year from x.pay_date) = yr and x.pay_date <= r.pay_date;

    fit_w := greatest(gross - pre_fit, 0);
    fica_w := greatest(gross - pre_fica, 0);
    if e.no_fit then
      v_fit := 0;
    elsif r.kind = 'off_cycle' then
      -- A bonus on its own check: the IRS's flat supplemental rate.
      v_fit := round(fit_w * ty.supplemental_rate, 2);
    else
      if not e.w4_on_file then notes := notes || to_jsonb('No W-4 on file: withheld as single, with no adjustments.'::text); end if;
      v_fit := app.fit_withholding(yr, case when e.w4_on_file then e.filing_status else 'single' end, e.w4_on_file and e.step2, fit_w, periods,
                                   case when e.w4_on_file then e.other_income else 0 end, case when e.w4_on_file then e.deductions else 0 end,
                                   case when e.w4_on_file then e.credits else 0 end, case when e.w4_on_file then e.extra_withholding else 0 end);
    end if;
    ss_w := greatest(least(fica_w, ty.ss_base - ytd.ss), 0);
    v_ss := round(ss_w * ty.ss_rate, 2);
    v_med := round(fica_w * ty.med_rate, 2);
    v_addl := round(greatest(ytd.med + fica_w - greatest(ty.addl_med_threshold, ytd.med), 0) * ty.addl_med_rate, 2);
    futa_w := greatest(least(fica_w, ty.futa_base - ytd.futa), 0);
    suta_w := greatest(least(fica_w, coalesce(ps.suta_base, 9000) - ytd.suta), 0);
    -- Every pre-tax deduction is in pre_fit (cafeteria plans count against FICA too, through fica_w).
    v_net := round(gross - tips - pre_fit - v_fit - v_ss - v_med - v_addl - post + reimb, 2);
    if v_net < 0 then
      notes := notes || to_jsonb(('Taxes on reported tips are more than this check by ' || to_char(-v_net, 'FM$999,990.00') || '. Collect it from the employee or carry it to the next run.')::text);
      run_warn := run_warn || to_jsonb((e.name || ': taxes on tips are more than the check.')::text);
    end if;

    insert into public.pay_stubs (workspace_id, run_id, staff_id, kind, pay_type, rate, regular_hours, overtime_hours, earnings, gross, overtime_premium, tips,
                                  reimbursements, fit_wages, ss_wages, medicare_wages, futa_wages, suta_wages, fit, ss, medicare, addl_medicare, deductions,
                                  pretax, post_tax, net, employer_ss, employer_medicare, futa, suta, pay_method, notes)
    values (r.workspace_id, r.id, e.id, 'w2', coalesce(e.pay_type, 'hourly'), coalesce(e.rate, 0), h.regular, h.overtime, earn, gross, ot_premium, tips,
            reimb, fit_w, ss_w, fica_w, futa_w, suta_w, v_fit, v_ss, v_med, v_addl, ded,
            pre_fit, post, greatest(v_net, 0), v_ss, v_med, round(futa_w * ty.futa_rate, 2), round(suta_w * coalesce(ps.suta_rate, 0.027), 2), e.pay_method, notes);
    if not e.w4_on_file and not e.no_fit then run_warn := run_warn || to_jsonb((e.name || ' has no W-4 on file.')::text); end if;
  end loop;

  update public.pay_runs set
    gross = coalesce((select sum(s.gross) from public.pay_stubs s where s.run_id = r.id), 0),
    employee_taxes = coalesce((select sum(s.fit + s.ss + s.medicare + s.addl_medicare) from public.pay_stubs s where s.run_id = r.id), 0),
    deductions = coalesce((select sum(s.pretax + s.post_tax) from public.pay_stubs s where s.run_id = r.id), 0),
    net = coalesce((select sum(s.net) from public.pay_stubs s where s.run_id = r.id), 0),
    employer_taxes = coalesce((select sum(s.employer_ss + s.employer_medicare + s.futa + s.suta) from public.pay_stubs s where s.run_id = r.id), 0),
    warnings = run_warn || case when ps.workspace_id is null or coalesce(ps.ein, '') = '' then '["Add the business''s EIN in payroll setup before the first tax report."]'::jsonb else '[]'::jsonb end
   where id = r.id;
end $$;

/* ═══════════════════════ running payroll ═══════════════════════ */

-- A payday: the period's last day plus the business's delay, moved back to Friday if it lands on a weekend.
create or replace function app.payday(p_end date, p_delay integer) returns date language sql immutable as $$
  select case extract(dow from p_end + p_delay)::integer when 6 then p_end + p_delay - 1 when 0 then p_end + p_delay - 2 else p_end + p_delay end
$$;

-- Starts the run for the latest pay period that has ended and hasn't been run,
-- or an off-cycle run (a bonus, a final check) paid on the day given.
create or replace function public.pay_run_start(p_ws uuid, p_kind text default 'regular', p_pay_date date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare ps public.payroll_settings; w public.workspaces; today date; p record; v_id uuid;
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only owners and managers run payroll'; end if;
  select * into w from public.workspaces where id = p_ws;
  select * into ps from public.payroll_settings where workspace_id = p_ws;
  if ps.workspace_id is null then raise exception 'Set up payroll first: pay schedule and the business''s tax numbers'; end if;
  if not exists (select 1 from public.employees where workspace_id = p_ws) then raise exception 'Add the people you pay first'; end if;
  today := (now() at time zone w.timezone)::date;
  if p_kind = 'off_cycle' then
    if coalesce(p_pay_date, today) < today then raise exception 'Pick a pay date from today on'; end if;
    insert into public.pay_runs (workspace_id, kind, period_start, period_end, pay_date)
    values (p_ws, 'off_cycle', coalesce(p_pay_date, today), coalesce(p_pay_date, today), coalesce(p_pay_date, today))
    returning id into v_id;
    perform app.pay_run_calc(v_id);
    return v_id;
  end if;
  select * into p from app.pay_period(ps.frequency, coalesce(ps.period_anchor, today), today);
  -- The current period is still running: pay the one before it.
  if p.period_end >= today then select * into p from app.pay_period(ps.frequency, coalesce(ps.period_anchor, today), p.period_start - 1); end if;
  if exists (select 1 from public.pay_runs x where x.workspace_id = p_ws and x.kind = 'regular' and x.period_start = p.period_start and x.status <> 'void') then
    raise exception 'The period ending % already has a run. The next one ends %', to_char(p.period_end, 'Mon FMDD'),
      to_char((select x.period_end from app.pay_period(ps.frequency, coalesce(ps.period_anchor, today), today) x), 'Mon FMDD');
  end if;
  insert into public.pay_runs (workspace_id, period_start, period_end, pay_date)
  values (p_ws, p.period_start, p.period_end, greatest(app.payday(p.period_end, ps.pay_delay), today))
  returning id into v_id;
  perform app.pay_run_calc(v_id);
  return v_id;
end $$;

-- The pay period a business would run next, for the payroll page.
create or replace function public.pay_next(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare ps public.payroll_settings; w public.workspaces; today date; p record; run uuid;
begin
  if not app.has_role(p_ws, '{owner,manager}') then return null; end if;
  select * into w from public.workspaces where id = p_ws;
  select * into ps from public.payroll_settings where workspace_id = p_ws;
  if ps.workspace_id is null then return null; end if;
  today := (now() at time zone w.timezone)::date;
  select * into p from app.pay_period(ps.frequency, coalesce(ps.period_anchor, today), today);
  if p.period_end >= today then select * into p from app.pay_period(ps.frequency, coalesce(ps.period_anchor, today), p.period_start - 1); end if;
  select x.id into run from public.pay_runs x where x.workspace_id = p_ws and x.kind = 'regular' and x.period_start = p.period_start and x.status <> 'void';
  return jsonb_build_object('period_start', p.period_start, 'period_end', p.period_end, 'pay_date', greatest(app.payday(p.period_end, ps.pay_delay), today),
                            'run_id', run, 'frequency', ps.frequency);
end $$;

create or replace function public.pay_run_change(p_run uuid, p_kind text, p_data jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare r public.pay_runs; ps public.payroll_settings; s record; n integer;
begin
  select * into r from public.pay_runs where id = p_run for update;
  if r.id is null or not app.has_role(r.workspace_id, '{owner,manager}') then raise exception 'Only owners and managers run payroll'; end if;
  case p_kind
    when 'add' then
      if r.status <> 'draft' then raise exception 'This run is approved. Void it to change it'; end if;
      if not exists (select 1 from public.employees em where em.staff_id = (p_data ->> 'staff_id')::uuid and em.workspace_id = r.workspace_id) then
        raise exception 'That person isn''t set up for payroll';
      end if;
      insert into public.pay_run_items (workspace_id, run_id, staff_id, kind, hours, amount, note)
      values (r.workspace_id, r.id, (p_data ->> 'staff_id')::uuid, p_data ->> 'kind', coalesce(nullif(p_data ->> 'hours', '')::numeric, 0),
              coalesce(nullif(p_data ->> 'amount', '')::numeric, 0), left(coalesce(p_data ->> 'note', ''), 200));
      perform app.pay_run_calc(r.id);
    when 'remove' then
      if r.status <> 'draft' then raise exception 'This run is approved. Void it to change it'; end if;
      delete from public.pay_run_items where id = (p_data ->> 'item_id')::uuid and run_id = r.id;
      perform app.pay_run_calc(r.id);
    when 'refresh' then
      perform app.pay_run_calc(r.id);
    when 'pay_date' then
      if r.status <> 'draft' then raise exception 'This run is approved. Void it to change it'; end if;
      update public.pay_runs set pay_date = (p_data ->> 'pay_date')::date where id = r.id;
      perform app.pay_run_calc(r.id);
    when 'approve' then
      if r.status <> 'draft' then raise exception 'Only a draft run can be approved'; end if;
      if not exists (select 1 from public.pay_stubs where run_id = r.id) then raise exception 'Nobody is on this run'; end if;
      -- Refigured once more, then locked, with check numbers for anyone paid by check.
      perform app.pay_run_calc(r.id);
      select * into ps from public.payroll_settings where workspace_id = r.workspace_id for update;
      n := ps.next_check;
      for s in select st.id from public.pay_stubs st join public.staff sf on sf.id = st.staff_id where st.run_id = r.id and st.pay_method = 'check' and st.net > 0 order by sf.name loop
        update public.pay_stubs set check_number = n where id = s.id;
        n := n + 1;
      end loop;
      update public.payroll_settings set next_check = n where workspace_id = r.workspace_id;
      update public.pay_runs set status = 'approved', approved_at = now(), approved_by = auth.uid() where id = r.id;
    when 'paid' then
      if r.status <> 'approved' then raise exception 'Approve the run first'; end if;
      update public.pay_runs set status = 'paid', paid_at = now() where id = r.id;
    when 'void' then
      if r.status = 'paid' then raise exception 'This run has been paid. Fix it on the next run instead'; end if;
      update public.pay_runs set status = 'void' where id = r.id;
    else
      raise exception 'Unknown payroll action %', p_kind;
  end case;
  return r.id;
end $$;

/* ═══════════════════════ the tax reports ═══════════════════════ */

-- The numbers for Form 941 and the TWC quarterly report (a quarter), or for Form 940,
-- the W-2s and the 1099s (a year), from approved and paid runs, by pay date.
create or replace function public.payroll_report(p_ws uuid, p_year integer, p_quarter integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d0 date; d1 date; ps public.payroll_settings; ty app.tax_years; result jsonb;
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only owners and managers see payroll reports'; end if;
  select * into ps from public.payroll_settings where workspace_id = p_ws;
  select y.* into ty from app.tax_years y where y.year <= p_year order by y.year desc limit 1;
  d0 := make_date(p_year, coalesce((p_quarter - 1) * 3 + 1, 1), 1);
  d1 := case when p_quarter is null then make_date(p_year, 12, 31) else (make_date(p_year, p_quarter * 3, 1) + interval '1 month - 1 day')::date end;
  with s as (
    select st.*, x.pay_date, sf.name from public.pay_stubs st join public.pay_runs x on x.id = st.run_id join public.staff sf on sf.id = st.staff_id
     where st.workspace_id = p_ws and x.status in ('approved', 'paid') and x.pay_date between d0 and d1),
  w2 as (select * from s where kind = 'w2')
  select jsonb_build_object(
    'from', d0, 'to', d1, 'year', p_year, 'quarter', p_quarter,
    'business', jsonb_build_object('legal_name', ps.legal_name, 'ein', ps.ein, 'twc_account', ps.twc_account, 'suta_rate', ps.suta_rate,
                                   'deposit_schedule', ps.deposit_schedule),
    -- Form 941 lines.
    'f941', jsonb_build_object(
      -- Line 1: people paid for the pay period that includes the 12th of the quarter's last month.
      'employees', (select count(distinct s2.staff_id) from w2 s2 join public.pay_runs x on x.id = s2.run_id
                     where make_date(p_year, coalesce(p_quarter, 4) * 3, 12) between x.period_start and x.period_end),
      'wages', coalesce((select sum(gross) from w2), 0),
      'fit', coalesce((select sum(fit) from w2), 0),
      'ss_wages', coalesce((select sum(ss_wages - least(tips, ss_wages)) from w2), 0),
      'ss_tips', coalesce((select sum(least(tips, ss_wages)) from w2), 0),
      'medicare_wages', coalesce((select sum(medicare_wages) from w2), 0),
      'addl_medicare_wages', coalesce((select sum(addl_medicare / ty.addl_med_rate) from w2), 0),
      'ss_tax', round(coalesce((select sum(ss_wages) from w2), 0) * ty.ss_rate * 2, 2),
      'medicare_tax', round(coalesce((select sum(medicare_wages) from w2), 0) * ty.med_rate * 2, 2),
      'addl_medicare_tax', coalesce((select sum(addl_medicare) from w2), 0),
      -- What was actually withheld and owed, to the cent: line 7 squares the rounding.
      'actual', coalesce((select sum(fit + ss + employer_ss + medicare + employer_medicare + addl_medicare) from w2), 0)),
    -- Tax liability by month, for the deposit schedule (941 Part 2, or Schedule B by day).
    'months', coalesce((select jsonb_agg(jsonb_build_object('month', m.month, 'liability', m.amount) order by m.month)
                          from (select date_trunc('month', pay_date)::date as month, sum(fit + ss + employer_ss + medicare + employer_medicare + addl_medicare) as amount
                                  from w2 group by 1) m), '[]'),
    'paydays', coalesce((select jsonb_agg(jsonb_build_object('pay_date', p.pay_date, 'liability', p.amount) order by p.pay_date)
                           from (select pay_date, sum(fit + ss + employer_ss + medicare + employer_medicare + addl_medicare) as amount from w2 group by 1) p), '[]'),
    'futa', jsonb_build_object('wages', coalesce((select sum(gross) from w2), 0), 'taxable', coalesce((select sum(futa_wages) from w2), 0),
                               'tax', coalesce((select sum(futa) from w2), 0)),
    'twc', jsonb_build_object('wages', coalesce((select sum(gross) from w2), 0), 'taxable', coalesce((select sum(suta_wages) from w2), 0),
                              'tax', coalesce((select sum(suta) from w2), 0),
                              'people', coalesce((select jsonb_agg(jsonb_build_object('staff_id', t.staff_id, 'name', t.name, 'wages', t.wages, 'taxable', t.taxable) order by t.name)
                                                    from (select staff_id, name, sum(gross) as wages, sum(suta_wages) as taxable from w2 group by 1, 2) t), '[]')),
    -- W-2 boxes, per person.
    'w2', coalesce((select jsonb_agg(jsonb_build_object(
              'staff_id', t.staff_id, 'name', t.name, 'box1', t.box1, 'box2', t.box2, 'box3', t.box3, 'box4', t.box4, 'box5', t.box5, 'box6', t.box6,
              'box7', t.box7, 'd', t.d, 'w', t.hsa, 'tp', t.tp, 'tt', t.tt) order by t.name)
             from (select staff_id, name, sum(fit_wages) as box1, sum(fit) as box2, sum(ss_wages - least(tips, ss_wages)) as box3, sum(ss) as box4,
                          sum(medicare_wages) as box5, sum(medicare + addl_medicare) as box6, sum(least(tips, ss_wages)) as box7, sum(tips) as tp,
                          sum(overtime_premium) as tt,
                          sum(coalesce((select sum((x ->> 'amount')::numeric) from jsonb_array_elements(deductions) x where x ->> 'kind' = '401k'), 0)) as d,
                          sum(coalesce((select sum((x ->> 'amount')::numeric) from jsonb_array_elements(deductions) x where x ->> 'kind' = 'hsa'), 0)) as hsa
                     from w2 group by 1, 2) t), '[]'),
    'nec', coalesce((select jsonb_agg(jsonb_build_object('staff_id', t.staff_id, 'name', t.name, 'paid', t.paid, 'file', t.paid >= ty.nec_threshold) order by t.name)
                       from (select staff_id, name, sum(gross) as paid from s where kind = '1099' group by 1, 2) t), '[]'),
    'nec_threshold', ty.nec_threshold)
  into result;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), 'view', 'payroll_report', null, null);
  return result;
end $$;

/* ═══════════════════════ pay stubs ═══════════════════════ */

-- One stub, with the business, the person and the year to date, for the screen
-- and for printing. Owners and managers see any; everyone else, only their own.
create or replace function public.pay_stub_view(p_stub uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare st public.pay_stubs; r public.pay_runs; ps public.payroll_settings; em public.employees; sf public.staff; ytd jsonb;
begin
  select * into st from public.pay_stubs where id = p_stub;
  if st.id is null or not (app.has_role(st.workspace_id, '{owner,manager}') or app.own_stub(st.staff_id, st.run_id)) then return null; end if;
  select * into r from public.pay_runs where id = st.run_id;
  select * into ps from public.payroll_settings where workspace_id = st.workspace_id;
  select * into em from public.employees where staff_id = st.staff_id;
  select * into sf from public.staff where id = st.staff_id;
  select jsonb_build_object('gross', coalesce(sum(s.gross), 0), 'fit', coalesce(sum(s.fit), 0), 'ss', coalesce(sum(s.ss), 0),
                            'medicare', coalesce(sum(s.medicare + s.addl_medicare), 0), 'pretax', coalesce(sum(s.pretax), 0),
                            'post_tax', coalesce(sum(s.post_tax), 0), 'net', coalesce(sum(s.net), 0), 'tips', coalesce(sum(s.tips), 0))
    into ytd
    from public.pay_stubs s join public.pay_runs x on x.id = s.run_id
   where s.staff_id = st.staff_id and x.status <> 'void' and (x.id = r.id or x.status in ('approved', 'paid'))
     and extract(year from x.pay_date) = extract(year from r.pay_date) and x.pay_date <= r.pay_date;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (st.workspace_id, auth.uid(), 'view', 'pay_stubs', st.id, null);
  return jsonb_build_object(
    'stub', to_jsonb(st),
    'run', jsonb_build_object('id', r.id, 'number', r.number, 'kind', r.kind, 'status', r.status, 'period_start', r.period_start, 'period_end', r.period_end, 'pay_date', r.pay_date),
    'business', jsonb_build_object('legal_name', coalesce(nullif(ps.legal_name, ''), (select name from public.workspaces where id = st.workspace_id)),
                                   'address', ps.address, 'city', ps.city, 'state', ps.state, 'zip', ps.zip, 'ein', ps.ein),
    'employee', jsonb_build_object('name', sf.name, 'legal_name', coalesce(nullif(em.legal_name, ''), sf.name), 'title', sf.title,
                                   'address', em.address, 'city', em.city, 'state', em.state, 'zip', em.zip,
                                   'ssn_last4', em.ssn_last4, 'bank_last4', em.bank_account_last4, 'filing_status', em.filing_status, 'w4_on_file', em.w4_on_file),
    'ytd', ytd);
end $$;

-- A person's own approved pay, newest first.
create or replace function public.my_pay(p_ws uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'pay_date', x.pay_date, 'period_start', x.period_start, 'period_end', x.period_end,
                                               'kind', x.kind, 'gross', s.gross, 'net', s.net, 'check_number', s.check_number) order by x.pay_date desc, x.number desc), '[]')
    from public.pay_stubs s join public.pay_runs x on x.id = s.run_id join public.staff sf on sf.id = s.staff_id
   where s.workspace_id = p_ws and sf.user_id = auth.uid() and x.status in ('approved', 'paid')
$$;
