-- StatXD OS — payroll taxes paid and filed for the business, through Check
-- (checkhq.com), an embedded payroll provider. StatXD figures each run as
-- before; once a business has finished Check's setup, an approved run goes
-- to Check, which takes the money from the business's bank, pays people by
-- direct deposit, deposits the federal and state payroll taxes, files the
-- 941, 940 and state returns, and sends W-2s and 1099s at year end.

alter table public.payroll_settings
  add column check_company text unique check (check_company ~ '^com_[A-Za-z0-9]{6,40}$'),
  add column check_workplace text check (check_workplace ~ '^wrk_[A-Za-z0-9]{6,40}$'),
  add column check_status text not null default 'off' check (check_status in ('off', 'onboarding', 'ready')),
  -- What Check still needs from the business, in Check's words for its steps.
  add column check_steps text[] not null default '{}';

alter table public.employees
  add column check_employee text unique check (check_employee ~ '^(emp|ctr)_[A-Za-z0-9]{6,40}$'),
  add column check_onboard text not null default 'none' check (check_onboard in ('none', 'blocking', 'needs_attention', 'completed'));

alter table public.pay_runs
  add column check_payroll text unique check (check_payroll ~ '^pay_[A-Za-z0-9]{6,40}$'),
  add column check_status text check (check_status in ('draft', 'pending', 'processing', 'paid', 'partially_paid', 'failed')),
  -- What Check figured for the run: its own taxes and net pay, which are the ones paid.
  add column check_totals jsonb,
  add column check_error text check (length(check_error) <= 500),
  add column check_sent_at timestamptz;

-- The key Check signs its webhooks with, and the events already handled.
create table app.check_secrets (
  id boolean primary key default true check (id),
  webhook_key text not null check (length(webhook_key) between 20 and 200),
  updated_at timestamptz not null default now()
);
create table app.check_events (id text primary key, at timestamptz not null default now());

create or replace function public.set_check_webhook_key(p_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_platform_admin() then raise exception 'Only StatXD can set this'; end if;
  insert into app.check_secrets (id, webhook_key) values (true, trim(p_key))
  on conflict (id) do update set webhook_key = excluded.webhook_key, updated_at = now();
end $$;

-- Check's onboard status, in StatXD's terms: completed or needs_attention can run payroll; blocking can't.
create or replace function app.check_ready(p_status text) returns text
language sql immutable as $$
  select case when p_status in ('completed', 'needs_attention') then 'ready' else 'onboarding' end
$$;

/* ═══════════════════════ the owner's side ═══════════════════════ */

create or replace function public.check_connect(p_ws uuid, p_company text, p_workplace text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner sets up tax filing'; end if;
  if (select is_demo from public.workspaces where id = p_ws) then raise exception 'The demo doesn''t file taxes'; end if;
  insert into public.payroll_settings (workspace_id, check_company, check_workplace, check_status)
  values (p_ws, p_company, p_workplace, 'onboarding')
  on conflict (workspace_id) do update set check_company = excluded.check_company, check_workplace = excluded.check_workplace,
    check_status = case when payroll_settings.check_company = excluded.check_company then payroll_settings.check_status else 'onboarding' end;
end $$;

-- What Check says about the business when someone asks it: whether payroll can run, and what's left.
create or replace function public.check_company_status(p_ws uuid, p_onboard text, p_steps text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only owners and managers run payroll'; end if;
  update public.payroll_settings set check_status = app.check_ready(p_onboard), check_steps = coalesce(p_steps, '{}')
   where workspace_id = p_ws and check_company is not null;
end $$;

create or replace function public.check_employee_set(p_ws uuid, p_staff uuid, p_check text, p_onboard text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only owners and managers run payroll'; end if;
  update public.employees set check_employee = coalesce(p_check, check_employee),
         check_onboard = coalesce(nullif(p_onboard, ''), check_onboard)
   where workspace_id = p_ws and staff_id = p_staff;
  if not found then raise exception 'Add them to payroll first'; end if;
end $$;

-- A run on its way to Check. Only Check's own word (its webhook, or a fresh look) moves it past pending.
create or replace function public.check_run_set(p_run uuid, p_payroll text, p_status text, p_totals jsonb, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.pay_runs;
begin
  select * into r from public.pay_runs where id = p_run;
  if r.id is null or not app.has_role(r.workspace_id, '{owner,manager}') then raise exception 'Only owners and managers run payroll'; end if;
  if r.status not in ('approved', 'paid') then raise exception 'Approve the run first'; end if;
  if r.check_status in ('pending', 'processing', 'paid', 'partially_paid') and p_status in ('draft', 'failed') then return; end if;
  if p_status is not null and p_status not in ('draft', 'pending', 'processing', 'paid', 'partially_paid', 'failed') then raise exception 'Not a status Check uses'; end if;
  update public.pay_runs
     set check_payroll = coalesce(p_payroll, check_payroll), check_status = coalesce(p_status, check_status),
         check_totals = coalesce(p_totals, check_totals), check_error = nullif(left(p_error, 500), ''),
         check_sent_at = case when p_status = 'pending' then now() else check_sent_at end,
         status = case when p_status = 'paid' and status = 'approved' then 'paid' else status end,
         paid_at = case when p_status = 'paid' and paid_at is null then now() else paid_at end
   where id = r.id;
end $$;

/* ═══════════════════════ Check's word ═══════════════════════ */

-- The status Check reports for a payroll, a company or a person, applied where it belongs.
create or replace function app.check_apply(obj jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare v_id text := obj ->> 'id'; st text; r public.pay_runs;
begin
  if v_id is null then return 'ignored'; end if;
  if v_id like 'pay\_%' then
    st := obj ->> 'status';
    if st not in ('draft', 'pending', 'processing', 'paid', 'partially_paid', 'failed') then return 'ignored'; end if;
    update public.pay_runs set check_status = st,
           -- Check paid everyone: the run is paid here too.
           status = case when st = 'paid' and status = 'approved' then 'paid' else status end,
           paid_at = case when st = 'paid' and paid_at is null then now() else paid_at end
     where check_payroll = v_id returning * into r;
    return case when r.id is null then 'unknown' else 'payroll ' || st end;
  elsif v_id like 'com\_%' then
    update public.payroll_settings set check_status = app.check_ready(obj -> 'onboard' ->> 'status'),
           check_steps = coalesce(array(select jsonb_array_elements_text(obj -> 'onboard' -> 'remaining_steps')), '{}')
     where check_company = v_id and obj -> 'onboard' is not null;
    return 'company';
  elsif v_id like 'emp\_%' or v_id like 'ctr\_%' then
    update public.employees set check_onboard = coalesce(obj -> 'onboard' ->> 'status', check_onboard)
     where check_employee = v_id and obj -> 'onboard' ->> 'status' in ('blocking', 'needs_attention', 'completed');
    return 'person';
  end if;
  return 'ignored';
end $$;

-- Check's webhook: signed with HMAC-SHA256 over the exact body, checked here before anything changes.
create or replace function public.check_event(p_body text, p_signature text, p_event_id text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare k text; ev jsonb; obj jsonb;
begin
  select webhook_key into k from app.check_secrets;
  if k is null then raise exception 'Check isn''t set up'; end if;
  if p_signature is null or lower(trim(p_signature)) <> encode(extensions.hmac(convert_to(p_body, 'UTF8'), convert_to(k, 'UTF8'), 'sha256'), 'hex') then
    raise exception 'Bad signature';
  end if;
  if p_event_id is not null and p_event_id <> '' then
    insert into app.check_events (id) values (left(p_event_id, 100)) on conflict do nothing;
    if not found then return 'duplicate'; end if;
    delete from app.check_events where at < now() - interval '30 days';
  end if;
  ev := p_body::jsonb;
  obj := coalesce(ev -> 'data' -> 'object', ev -> 'data', ev);
  if jsonb_typeof(obj) <> 'object' then return 'ignored'; end if;
  return app.check_apply(obj);
end $$;

grant execute on function public.check_event(text, text, text) to anon, authenticated;
revoke all on function public.set_check_webhook_key(text), public.check_connect(uuid, text, text), public.check_company_status(uuid, text, text[]),
  public.check_employee_set(uuid, uuid, text, text), public.check_run_set(uuid, text, text, jsonb, text) from public, anon;
grant execute on function public.set_check_webhook_key(text), public.check_connect(uuid, text, text), public.check_company_status(uuid, text, text[]),
  public.check_employee_set(uuid, uuid, text, text), public.check_run_set(uuid, text, text, jsonb, text) to authenticated;
