-- StatXD OS — collections: getting paid for work that's already done.
-- Everyone with a past-due balance is an account with a history: reminders,
-- calls, promises, payment plans, a pause, an agency or a write-off. Each
-- person gets one pay link for everything they owe, and paying online
-- through Stripe posts to their bills by itself.

/* ═══════════════════════ payments: write-offs and online ═══════════════════════ */

alter table public.payments drop constraint payments_method_check;
alter table public.payments add constraint payments_method_check check (method in ('card', 'cash', 'check', 'insurance', 'other', 'write_off'));
alter table public.payments add column ref text check (ref is null or length(ref) <= 120);
alter table public.payments add column note text not null default '' check (length(note) <= 300);
create unique index payments_ref on public.payments (workspace_id, ref) where ref is not null;

alter table public.invoices drop constraint invoices_status_check;
alter table public.invoices add constraint invoices_status_check check (status in ('draft', 'open', 'paid', 'void', 'accepted', 'declined', 'written_off'));

-- Texting stops for anyone who replied STOP, everywhere in the business.
alter table public.contacts add column sms_opt_out boolean not null default false;

/* ═══════════════════════ accounts, their history, plans ═══════════════════════ */

create table public.collection_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  reminders_on boolean not null default true,
  -- Days from the oldest due date when a reminder goes out (before it's due, on the day, then later).
  steps integer[] not null default '{-3,0,7,14,30,45,60}' check (cardinality(steps) between 1 and 12),
  min_balance numeric(10, 2) not null default 5 check (min_balance >= 0),
  agency_after integer not null default 90 check (agency_after between 30 and 365),
  -- Reminders count from here, so switching them on doesn't text every old balance at once.
  started_on date not null default current_date,
  updated_at timestamptz not null default now()
);

create table public.collection_accounts (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  stage text not null default 'open' check (stage in ('open', 'promised', 'plan', 'paused', 'agency', 'closed')),
  promised_amount numeric(12, 2),
  promised_on date,
  promised_at timestamptz,
  paused_until date,
  pause_reason text not null default '' check (length(pause_reason) <= 120),
  agency text not null default '' check (length(agency) <= 80),
  agency_on date,
  last_contact_at timestamptz,
  pay_token text unique,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, contact_id)
);

create table public.collection_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  kind text not null check (kind in ('call', 'text', 'email', 'letter', 'statement', 'reminder', 'promise', 'plan', 'plan_cancelled', 'paused', 'resumed', 'agency', 'write_off', 'payment', 'note')),
  outcome text not null default '' check (outcome in ('', 'no_answer', 'left_message', 'talked', 'wrong_number', 'promised', 'disputed', 'refused')),
  body text not null default '' check (length(body) <= 2000),
  amount numeric(12, 2),
  on_date date,
  by_user uuid default auth.uid(),
  by_name text not null default '' check (length(by_name) <= 80),
  created_at timestamptz not null default now()
);
create index on public.collection_events (workspace_id, contact_id, created_at desc);

create table public.payment_plans (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  total numeric(12, 2) not null check (total > 0),
  installment numeric(12, 2) not null check (installment > 0 and installment <= total),
  every text not null check (every in ('week', '2weeks', 'month')),
  starts_on date not null,
  status text not null default 'active' check (status in ('active', 'done', 'broken', 'cancelled')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index payment_plans_one on public.payment_plans (workspace_id, contact_id) where status = 'active';

-- Online card payments go to each business's own Stripe account.
create table public.payment_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  stripe_account text check (stripe_account ~ '^acct_[A-Za-z0-9]{6,40}$'),
  charges_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Stripe's webhook signing secret, for checking that a payment event really came from Stripe.
create table app.stripe_secrets (
  id boolean primary key default true check (id),
  webhook_secret text not null check (webhook_secret ~ '^whsec_[A-Za-z0-9]{16,}$'),
  updated_at timestamptz not null default now()
);

alter table public.collection_settings enable row level security;
alter table public.collection_accounts enable row level security;
alter table public.collection_events enable row level security;
alter table public.payment_plans enable row level security;
alter table public.payment_settings enable row level security;

create policy collection_settings_read on public.collection_settings for select to authenticated using (app.is_member(workspace_id));
create policy collection_settings_add on public.collection_settings for insert to authenticated with check (app.has_role(workspace_id, '{owner,manager,billing}'));
create policy collection_settings_edit on public.collection_settings for update to authenticated
  using (app.has_role(workspace_id, '{owner,manager,billing}')) with check (app.has_role(workspace_id, '{owner,manager,billing}'));
-- Accounts, their history and plans change only through collection_action, so every change is logged the same way.
create policy collection_accounts_read on public.collection_accounts for select to authenticated using (app.has_role(workspace_id, '{owner,manager,billing,front_desk}'));
create policy collection_events_read on public.collection_events for select to authenticated using (app.has_role(workspace_id, '{owner,manager,billing,front_desk}'));
create policy payment_plans_read on public.payment_plans for select to authenticated using (app.has_role(workspace_id, '{owner,manager,billing,front_desk}'));
create policy payment_settings_read on public.payment_settings for select to authenticated using (app.is_member(workspace_id));
create policy payment_settings_add on public.payment_settings for insert to authenticated with check (app.has_role(workspace_id, '{owner}'));
create policy payment_settings_edit on public.payment_settings for update to authenticated using (app.has_role(workspace_id, '{owner}')) with check (app.has_role(workspace_id, '{owner}'));
revoke insert, update, delete on public.collection_accounts, public.collection_events, public.payment_plans from anon, authenticated;

create trigger audit after insert or update or delete on public.collection_settings for each row execute function app.audit();
create trigger audit after insert or update or delete on public.collection_accounts for each row execute function app.audit();
create trigger audit after insert or update or delete on public.payment_plans for each row execute function app.audit();
create trigger audit after insert or update or delete on public.payment_settings for each row execute function app.audit();

/* ═══════════════════════ what's owed ═══════════════════════ */

-- What each person owes on open bills (not estimates), and since when.
create or replace function app.balances(p_ws uuid)
returns table (contact_id uuid, balance numeric, oldest_due date, bills integer)
language sql stable security definer set search_path = '' as $$
  select i.contact_id, sum(i.total - i.paid), min(coalesce(i.due_on, i.issued_on)), count(*)::integer
    from public.invoices i
   where i.workspace_id = p_ws and i.status = 'open' and i.kind in ('invoice', 'sale') and i.contact_id is not null and i.total > i.paid
   group by i.contact_id
$$;

-- What this person paid themselves since a moment: not write-offs, and not their insurer.
create or replace function app.paid_since(p_ws uuid, p_contact uuid, p_since timestamptz)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce(sum(p.amount), 0) from public.payments p join public.invoices i on i.id = p.invoice_id
   where i.workspace_id = p_ws and i.contact_id = p_contact and p.method not in ('write_off', 'insurance') and p.received_at >= p_since
$$;

-- Where a payment plan stands: what's been paid on it, the next installment, and whether they're behind.
create or replace function app.plan_state(p public.payment_plans, p_today date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare paid numeric; n integer; k integer; step interval; due date; owed numeric;
begin
  if p.id is null then return null; end if;
  paid := app.paid_since(p.workspace_id, p.contact_id, p.created_at);
  n := ceil(p.total / p.installment)::integer;
  step := case p.every when 'week' then interval '7 days' when '2weeks' then interval '14 days' else interval '1 month' end;
  k := floor(paid / p.installment)::integer;
  if paid >= p.total or k >= n then
    return jsonb_build_object('id', p.id, 'paid', paid, 'left', 0, 'count', n, 'covered', n, 'done', true);
  end if;
  due := (p.starts_on + step * k)::date;
  owed := least((k + 1) * p.installment, p.total) - paid;
  return jsonb_build_object('id', p.id, 'paid', paid, 'left', p.total - paid, 'count', n, 'covered', k, 'installment', p.installment, 'every', p.every,
    'next_due', due, 'next_amount', owed, 'behind', due < p_today - 3, 'starts_on', p.starts_on, 'total', p.total, 'done', false);
end $$;

-- Keeps an account's stage true to its money: paid off closes it, a kept promise reopens it, new bills reopen a closed one.
create or replace function app.collection_refresh(p_ws uuid, p_contact uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.collection_accounts; bal numeric; today date;
begin
  select * into a from public.collection_accounts where workspace_id = p_ws and contact_id = p_contact;
  if a.workspace_id is null then return; end if;
  select coalesce(sum(total - paid), 0) into bal from public.invoices
   where workspace_id = p_ws and contact_id = p_contact and status = 'open' and kind in ('invoice', 'sale');
  if bal <= 0 then
    update public.payment_plans set status = 'done' where workspace_id = p_ws and contact_id = p_contact and status = 'active';
    if a.stage <> 'closed' then update public.collection_accounts set stage = 'closed', updated_at = now() where workspace_id = p_ws and contact_id = p_contact; end if;
    return;
  end if;
  select (now() at time zone w.timezone)::date into today from public.workspaces w where w.id = p_ws;
  if a.stage = 'closed'
     or (a.stage = 'promised' and app.paid_since(p_ws, p_contact, a.promised_at) >= a.promised_amount)
     or (a.stage = 'paused' and a.paused_until < today) then
    update public.collection_accounts set stage = 'open', updated_at = now() where workspace_id = p_ws and contact_id = p_contact;
  end if;
end $$;

-- A write-off is a payment nobody made: it settles the bill without counting as money in.
create or replace function app.payment_applied() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.invoices;
begin
  update public.invoices i
     set paid = (select coalesce(sum(amount), 0) from public.payments p where p.invoice_id = i.id)
   where i.id = new.invoice_id
  returning * into inv;
  if inv.paid >= inv.total and inv.total > 0 and inv.status in ('open', 'draft') then
    update public.invoices
       set status = case when exists (select 1 from public.payments p where p.invoice_id = inv.id and p.method = 'write_off') then 'written_off' else 'paid' end
     where id = inv.id;
    perform app.apply_sale_stock(inv.id);
  end if;
  if inv.contact_id is not null then perform app.collection_refresh(inv.workspace_id, inv.contact_id); end if;
  return new;
end $$;

create or replace function app.payment_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if app.from_api() then
    if new.ref is not null and current_setting('app.online_payment', true) is distinct from 'on' then
      raise exception 'Online payments are posted by the card processor, not by hand';
    end if;
    if new.method = 'write_off' and not app.has_role(new.workspace_id, '{owner,manager,billing}') then
      raise exception 'Only an owner, manager or billing can write off a balance';
    end if;
  end if;
  return new;
end $$;
create trigger payment_guard before insert on public.payments for each row execute function app.payment_guard();

/* ═══════════════════════ the worklist and one account ═══════════════════════ */

create or replace function public.collections(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; today date; s public.collection_settings; result jsonb;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner,manager,billing,front_desk}') then raise exception 'Your role can''t see collections'; end if;
  today := (now() at time zone w.timezone)::date;
  select * into s from public.collection_settings where workspace_id = p_ws;
  with rows as (
    select c.id, c.first_name, c.last_name, c.phone, c.email, c.sms_opt_out, b.balance, b.oldest_due, b.bills, today - b.oldest_due as late,
           case
             when a.stage = 'paused' and a.paused_until < today then 'open'
             when a.stage = 'promised' and a.promised_on < today and app.paid_since(p_ws, c.id, a.promised_at) >= a.promised_amount then 'open'
             when a.stage = 'closed' then 'open'
             else coalesce(a.stage, 'open') end as stage,
           a.promised_amount, a.promised_on, a.promised_at, a.paused_until, a.pause_reason, a.agency, a.agency_on, a.last_contact_at,
           (select jsonb_build_object('kind', e.kind, 'outcome', e.outcome, 'at', e.created_at, 'body', left(e.body, 140)) from public.collection_events e
             where e.workspace_id = p_ws and e.contact_id = c.id order by e.created_at desc limit 1) as last_event,
           (select app.plan_state(pp, today) from public.payment_plans pp where pp.workspace_id = p_ws and pp.contact_id = c.id and pp.status = 'active') as plan,
           (select min(b.oldest_due + x) from unnest(coalesce(s.steps, '{-3,0,7,14,30,45,60}'::integer[])) x where b.oldest_due + x > today) as next_step
      from app.balances(p_ws) b join public.contacts c on c.id = b.contact_id
      left join public.collection_accounts a on a.workspace_id = p_ws and a.contact_id = c.id),
  flagged as (
    select r.*,
           case
             when r.stage = 'promised' and r.promised_on < today and app.paid_since(p_ws, r.id, r.promised_at) < r.promised_amount then 'broken_promise'
             when r.stage = 'plan' and (r.plan ->> 'behind')::boolean then 'plan_behind'
             when r.stage = 'open' and r.late >= coalesce(s.agency_after, 90) then 'agency_due'
             when r.stage = 'open' and r.late >= 30 and (r.last_contact_at is null or r.last_contact_at < now() - interval '7 days') then 'call'
             when r.stage in ('promised', 'plan', 'paused', 'agency') then r.stage
             when r.late > 0 then 'late'
             else 'current' end as flag
      from rows r)
  select jsonb_build_object(
    'today', today,
    'settings', (select to_jsonb(s)),
    'total', coalesce(sum(f.balance), 0),
    'accounts', count(*),
    'late_total', coalesce(sum(f.balance) filter (where f.late > 0), 0),
    'buckets', jsonb_build_array(
      coalesce(sum(f.balance) filter (where f.late <= 0), 0), coalesce(sum(f.balance) filter (where f.late between 1 and 30), 0),
      coalesce(sum(f.balance) filter (where f.late between 31 and 60), 0), coalesce(sum(f.balance) filter (where f.late between 61 and 90), 0),
      coalesce(sum(f.balance) filter (where f.late > 90), 0)),
    'promised_week', coalesce(sum(f.promised_amount) filter (where f.stage = 'promised' and f.promised_on between today and today + 7), 0),
    'counts', jsonb_build_object(
      'work', count(*) filter (where f.flag in ('broken_promise', 'plan_behind', 'agency_due', 'call')),
      'promised', count(*) filter (where f.stage = 'promised'), 'plan', count(*) filter (where f.stage = 'plan'),
      'paused', count(*) filter (where f.stage = 'paused'), 'agency', count(*) filter (where f.stage = 'agency')),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id, 'name', trim(f.first_name || ' ' || f.last_name), 'phone', f.phone, 'email', f.email, 'opted_out', f.sms_opt_out,
        'balance', f.balance, 'oldest_due', f.oldest_due, 'late', f.late, 'bills', f.bills, 'stage', f.stage, 'flag', f.flag,
        'promised_amount', f.promised_amount, 'promised_on', f.promised_on, 'paused_until', f.paused_until, 'pause_reason', f.pause_reason,
        'agency', f.agency, 'last_contact_at', f.last_contact_at, 'last_event', f.last_event, 'plan', f.plan,
        'next_reminder', case when coalesce(s.reminders_on, false) and f.stage = 'open' and f.phone is not null and not f.sms_opt_out and f.balance >= s.min_balance then f.next_step end)
      order by array_position(array['broken_promise', 'plan_behind', 'agency_due', 'call', 'late', 'promised', 'plan', 'paused', 'current', 'agency'], f.flag),
               f.balance * greatest(f.late, 1) desc), '[]'))
  into result from flagged f;
  return result;
end $$;

create or replace function public.collection_account(p_ws uuid, p_contact uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; c public.contacts; a public.collection_accounts; today date; pp public.payment_plans;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner,manager,billing,front_desk}') then raise exception 'Your role can''t see collections'; end if;
  select * into c from public.contacts where id = p_contact and workspace_id = p_ws;
  if c.id is null then raise exception 'That person isn''t in this business'; end if;
  today := (now() at time zone w.timezone)::date;
  select * into a from public.collection_accounts where workspace_id = p_ws and contact_id = p_contact;
  select * into pp from public.payment_plans where workspace_id = p_ws and contact_id = p_contact and status = 'active';
  return jsonb_build_object(
    'today', today,
    'person', jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'phone', c.phone, 'email', c.email, 'lang', c.lang, 'opted_out', c.sms_opt_out),
    'account', case when a.workspace_id is null then jsonb_build_object('stage', 'open') else to_jsonb(a) - 'workspace_id' end,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.number, 'kind', i.kind, 'issued_on', i.issued_on, 'due_on', i.due_on,
        'total', i.total, 'paid', i.paid, 'balance', i.total - i.paid, 'late', today - coalesce(i.due_on, i.issued_on),
        'job', (select j.title from public.jobs j where j.id = i.job_id)) order by coalesce(i.due_on, i.issued_on), i.number)
      from public.invoices i where i.workspace_id = p_ws and i.contact_id = p_contact and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid), '[]'),
    'balance', (select coalesce(sum(i.total - i.paid), 0) from public.invoices i where i.workspace_id = p_ws and i.contact_id = p_contact and i.status = 'open' and i.kind in ('invoice', 'sale')),
    'plan', app.plan_state(pp, today),
    'events', coalesce((select jsonb_agg(z.x order by z.at desc) from (
        select y.x, y.at from (
          select jsonb_build_object('kind', e.kind, 'outcome', e.outcome, 'body', e.body, 'amount', e.amount, 'on_date', e.on_date, 'by', e.by_name, 'at', e.created_at) as x, e.created_at as at
            from public.collection_events e where e.workspace_id = p_ws and e.contact_id = p_contact and e.kind <> 'payment'
          union all
          select jsonb_build_object('kind', 'payment', 'outcome', '', 'body', case when p.method = 'write_off' then 'Written off' when p.ref is not null then 'Paid online' else 'Paid by ' || p.method end
                    || case when i.number is not null then ', bill ' || i.number else '' end || case when p.note <> '' and p.method = 'write_off' then ': ' || p.note else '' end,
                    'amount', p.amount, 'on_date', null, 'by', '', 'at', p.received_at) as x, p.received_at as at
            from public.payments p join public.invoices i on i.id = p.invoice_id
           where i.workspace_id = p_ws and i.contact_id = p_contact and p.received_at > now() - interval '18 months') y
        order by y.at desc limit 200) z), '[]'));
end $$;

-- Everything done to an account, one door: logged, checked, and kept true to the money.
create or replace function public.collection_action(p_ws uuid, p_contact uuid, p_kind text, p_data jsonb default '{}')
returns text language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; c public.contacts; today date; bal numeric; who text := left(coalesce(p_data ->> 'by', ''), 80);
  note text := left(trim(coalesce(p_data ->> 'note', '')), 2000); amt numeric; d date; n integer; inv record; total_off numeric := 0; msg text;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner,manager,billing,front_desk}') then raise exception 'Your role can''t work collections'; end if;
  select * into c from public.contacts where id = p_contact and workspace_id = p_ws;
  if c.id is null then raise exception 'That person isn''t in this business'; end if;
  today := (now() at time zone w.timezone)::date;
  select coalesce(sum(total - paid), 0) into bal from public.invoices
   where workspace_id = p_ws and contact_id = p_contact and status = 'open' and kind in ('invoice', 'sale');
  insert into public.collection_accounts (workspace_id, contact_id) values (p_ws, p_contact) on conflict do nothing;

  case p_kind
  when 'call' then
    if coalesce(p_data ->> 'outcome', '') not in ('no_answer', 'left_message', 'talked', 'wrong_number', 'disputed', 'refused') then raise exception 'Pick how the call went'; end if;
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, by_name) values (p_ws, p_contact, 'call', p_data ->> 'outcome', note, who);
    update public.collection_accounts set last_contact_at = now(), updated_at = now() where workspace_id = p_ws and contact_id = p_contact;
    if p_data ->> 'outcome' = 'disputed' then
      update public.collection_accounts set stage = 'paused', paused_until = today + 30, pause_reason = 'Disputed' where workspace_id = p_ws and contact_id = p_contact;
      msg := 'Call logged. Reminders are paused 30 days while the dispute is sorted out.';
    else
      msg := 'Call logged.';
    end if;
  when 'text', 'email', 'letter', 'statement' then
    insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_name) values (p_ws, p_contact, p_kind, note, bal, who);
    update public.collection_accounts set last_contact_at = now(), updated_at = now() where workspace_id = p_ws and contact_id = p_contact;
    msg := case p_kind when 'statement' then 'Statement logged.' when 'letter' then 'Letter logged.' else 'Logged.' end;
  when 'note' then
    if note = '' then raise exception 'Write the note first'; end if;
    insert into public.collection_events (workspace_id, contact_id, kind, body, by_name) values (p_ws, p_contact, 'note', note, who);
    msg := 'Note added.';
  when 'promise' then
    amt := round((p_data ->> 'amount')::numeric, 2); d := (p_data ->> 'on_date')::date;
    if amt is null or amt <= 0 then raise exception 'Enter how much they promised'; end if;
    if amt > bal then raise exception 'That''s more than they owe (%)', to_char(bal, 'FM$999,999,990.00'); end if;
    if d is null or d < today or d > today + 60 then raise exception 'Pick a date in the next 60 days'; end if;
    update public.collection_accounts set stage = 'promised', promised_amount = amt, promised_on = d, promised_at = now(), last_contact_at = now(), updated_at = now()
     where workspace_id = p_ws and contact_id = p_contact;
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, amount, on_date, by_name) values (p_ws, p_contact, 'promise', 'promised', note, amt, d, who);
    msg := 'Promise logged. It shows up for a call if the money isn''t in by then.';
  when 'plan' then
    amt := round((p_data ->> 'installment')::numeric, 2); d := (p_data ->> 'starts_on')::date;
    if bal <= 0 then raise exception 'They don''t owe anything right now'; end if;
    if amt is null or amt <= 0 then raise exception 'Enter the payment amount'; end if;
    if amt > bal then amt := bal; end if;
    if coalesce(p_data ->> 'every', '') not in ('week', '2weeks', 'month') then raise exception 'Pick how often they pay'; end if;
    if d is null or d < today or d > today + 60 then raise exception 'Start the plan in the next 60 days'; end if;
    n := ceil(bal / amt)::integer;
    if n > 36 then raise exception 'That''s % payments. Make each one bigger so it''s paid off in 36 or fewer', n; end if;
    update public.payment_plans set status = 'cancelled' where workspace_id = p_ws and contact_id = p_contact and status = 'active';
    insert into public.payment_plans (workspace_id, contact_id, total, installment, every, starts_on) values (p_ws, p_contact, bal, amt, p_data ->> 'every', d);
    update public.collection_accounts set stage = 'plan', last_contact_at = now(), updated_at = now() where workspace_id = p_ws and contact_id = p_contact;
    insert into public.collection_events (workspace_id, contact_id, kind, body, amount, on_date, by_name)
    values (p_ws, p_contact, 'plan', n || ' payments of ' || to_char(amt, 'FM$999,990.00') || case p_data ->> 'every' when 'week' then ' a week' when '2weeks' then ' every two weeks' else ' a month' end
            || case when note <> '' then '. ' || note else '' end, bal, d, who);
    msg := 'Plan set: ' || n || ' payments. Each one gets a reminder with the pay link.';
  when 'cancel_plan' then
    update public.payment_plans set status = 'cancelled' where workspace_id = p_ws and contact_id = p_contact and status = 'active';
    if not found then raise exception 'There''s no plan to cancel'; end if;
    update public.collection_accounts set stage = 'open', updated_at = now() where workspace_id = p_ws and contact_id = p_contact;
    insert into public.collection_events (workspace_id, contact_id, kind, body, by_name) values (p_ws, p_contact, 'plan_cancelled', note, who);
    msg := 'Plan cancelled.';
  when 'pause' then
    d := (p_data ->> 'until')::date;
    if d is null or d <= today or d > today + 120 then raise exception 'Pause for up to 120 days'; end if;
    update public.collection_accounts set stage = 'paused', paused_until = d, pause_reason = left(coalesce(nullif(trim(p_data ->> 'reason'), ''), 'Paused'), 120), updated_at = now()
     where workspace_id = p_ws and contact_id = p_contact;
    insert into public.collection_events (workspace_id, contact_id, kind, body, on_date, by_name)
    values (p_ws, p_contact, 'paused', coalesce(nullif(trim(p_data ->> 'reason'), ''), 'Paused') || case when note <> '' then '. ' || note else '' end, d, who);
    msg := 'Paused. No reminders until ' || to_char(d, 'FMMon FMDD') || '.';
  when 'resume' then
    update public.collection_accounts set stage = 'open', paused_until = null, updated_at = now() where workspace_id = p_ws and contact_id = p_contact;
    insert into public.collection_events (workspace_id, contact_id, kind, body, by_name) values (p_ws, p_contact, 'resumed', note, who);
    msg := 'Back on the regular reminders.';
  when 'agency' then
    if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Only an owner, manager or billing can send an account to an agency'; end if;
    if coalesce(trim(p_data ->> 'agency'), '') = '' then raise exception 'Name the agency'; end if;
    update public.collection_accounts set stage = 'agency', agency = left(trim(p_data ->> 'agency'), 80), agency_on = today, updated_at = now()
     where workspace_id = p_ws and contact_id = p_contact;
    insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_name) values (p_ws, p_contact, 'agency', left(trim(p_data ->> 'agency'), 80) || case when note <> '' then '. ' || note else '' end, bal, who);
    msg := 'Sent to ' || left(trim(p_data ->> 'agency'), 80) || '. StatXD stops reminding them.';
  when 'write_off' then
    if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Only an owner, manager or billing can write off a balance'; end if;
    if note = '' then raise exception 'Say why it''s being written off'; end if;
    for inv in select i.id, i.total - i.paid as owed from public.invoices i
                where i.workspace_id = p_ws and i.contact_id = p_contact and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid loop
      insert into public.payments (workspace_id, invoice_id, amount, method, note) values (p_ws, inv.id, inv.owed, 'write_off', left(note, 300));
      total_off := total_off + inv.owed;
    end loop;
    if total_off = 0 then raise exception 'There''s nothing to write off'; end if;
    insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_name) values (p_ws, p_contact, 'write_off', note, total_off, who);
    msg := to_char(total_off, 'FM$999,999,990.00') || ' written off.';
  else
    raise exception 'Unknown action';
  end case;
  perform app.collection_refresh(p_ws, p_contact);
  return msg;
end $$;

/* ═══════════════════════ the pay link ═══════════════════════ */

-- One link per person for everything they owe. Made once, kept.
create or replace function public.pay_link(p_ws uuid, p_contact uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  if not app.has_role(p_ws, '{owner,manager,billing,front_desk}') then raise exception 'Your role can''t make pay links'; end if;
  if not exists (select 1 from public.contacts where id = p_contact and workspace_id = p_ws) then raise exception 'That person isn''t in this business'; end if;
  insert into public.collection_accounts (workspace_id, contact_id) values (p_ws, p_contact) on conflict do nothing;
  select pay_token into t from public.collection_accounts where workspace_id = p_ws and contact_id = p_contact;
  if t is null then
    t := translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
    update public.collection_accounts set pay_token = t where workspace_id = p_ws and contact_id = p_contact;
  end if;
  return t;
end $$;

-- What the person with the link sees: who they owe, what for, how much. For a clinic, visit dates only, never what was done.
create or replace function public.pay_view(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.collection_accounts; w public.workspaces; c public.contacts; ps public.payment_settings; pp public.payment_plans; today date;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then return null; end if;
  select * into a from public.collection_accounts where pay_token = p_token;
  if a.workspace_id is null then return null; end if;
  select * into w from public.workspaces where id = a.workspace_id;
  select * into c from public.contacts where id = a.contact_id;
  select * into ps from public.payment_settings where workspace_id = w.id;
  select * into pp from public.payment_plans where workspace_id = w.id and contact_id = c.id and status = 'active';
  today := (now() at time zone w.timezone)::date;
  return jsonb_build_object(
    'workspace_id', w.id, 'contact_id', c.id,
    'business', jsonb_build_object('name', w.name, 'phone', w.phone, 'address', w.address, 'industry', w.industry, 'demo', w.is_demo),
    'first_name', c.first_name,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('number', i.number, 'issued_on', i.issued_on, 'due_on', i.due_on, 'balance', i.total - i.paid,
        'label', case when w.industry = 'clinic' then 'Visit' else coalesce((select j.title from public.jobs j where j.id = i.job_id),
                  (select l.description from public.invoice_lines l where l.invoice_id = i.id limit 1), 'Invoice') end)
        order by coalesce(i.due_on, i.issued_on), i.number)
      from public.invoices i where i.workspace_id = w.id and i.contact_id = c.id and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid), '[]'),
    'balance', (select coalesce(sum(i.total - i.paid), 0) from public.invoices i
                 where i.workspace_id = w.id and i.contact_id = c.id and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid),
    'plan', case when pp.id is null then null else app.plan_state(pp, today) end,
    'stripe_account', case when ps.charges_enabled then ps.stripe_account end);
end $$;

/* ═══════════════════════ Stripe posts the payment ═══════════════════════ */

create or replace function public.set_stripe_webhook_secret(p_secret text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_platform_admin() then raise exception 'Only StatXD can set this'; end if;
  insert into app.stripe_secrets (id, webhook_secret) values (true, trim(p_secret))
  on conflict (id) do update set webhook_secret = excluded.webhook_secret, updated_at = now();
end $$;

create or replace function public.stripe_ready()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.stripe_secrets)
$$;

-- Stripe's event, checked against its signature here in the database, then
-- posted to the person's bills oldest first. Replays and other events are ignored.
create or replace function public.stripe_event(p_body text, p_signature text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  secret text; t text; sigs text[]; expected text; ev jsonb; obj jsonb; ws uuid; who uuid; acct text; v_amount numeric; v_ref text;
  left_over numeric; part numeric; n integer := 0; inv record; last_inv uuid; tok text;
begin
  select webhook_secret into secret from app.stripe_secrets;
  if secret is null then raise exception 'Stripe isn''t set up'; end if;
  t := substring(p_signature from 't=([0-9]+)');
  sigs := array(select m[1] from regexp_matches(coalesce(p_signature, ''), 'v1=([0-9a-f]{64})', 'g') as m);
  if t is null or cardinality(sigs) = 0 then raise exception 'Bad signature'; end if;
  expected := encode(extensions.hmac(convert_to(t || '.' || p_body, 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex');
  if not (expected = any (sigs)) then raise exception 'Bad signature'; end if;
  if abs(extract(epoch from now()) - t::bigint) > 300 then raise exception 'Too old'; end if;

  ev := p_body::jsonb;
  if ev ->> 'type' not in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then return 'ignored'; end if;
  obj := ev -> 'data' -> 'object';
  if obj ->> 'payment_status' <> 'paid' then return 'waiting'; end if;
  ws := (obj -> 'metadata' ->> 'workspace_id')::uuid;
  who := (obj -> 'metadata' ->> 'contact_id')::uuid;
  tok := obj -> 'metadata' ->> 'token';
  -- The session must be ours, for this person, on this business's own Stripe account.
  if ws is null or who is null or not exists (select 1 from public.collection_accounts where workspace_id = ws and contact_id = who and pay_token = tok) then
    raise exception 'Not one of ours';
  end if;
  select stripe_account into acct from public.payment_settings where workspace_id = ws;
  if acct is null or coalesce(ev ->> 'account', '') <> acct then raise exception 'Wrong account'; end if;
  v_ref := left(obj ->> 'id', 100);
  if exists (select 1 from public.payments p where p.workspace_id = ws and p.ref like v_ref || ':%') then return 'duplicate'; end if;
  v_amount := round((obj ->> 'amount_total')::numeric / 100, 2);
  if v_amount is null or v_amount <= 0 then return 'ignored'; end if;

  perform set_config('app.online_payment', 'on', true);
  left_over := v_amount;
  for inv in select i.id, i.total - i.paid as owed from public.invoices i
              where i.workspace_id = ws and i.contact_id = who and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid
              order by coalesce(i.due_on, i.issued_on), i.number loop
    exit when left_over <= 0;
    part := least(left_over, inv.owed);
    n := n + 1;
    insert into public.payments (workspace_id, invoice_id, amount, method, ref, note) values (ws, inv.id, part, 'card', v_ref || ':' || n, 'Paid online');
    left_over := left_over - part;
  end loop;
  -- Paid more than they owed: it's kept on their newest bill as a credit.
  if left_over > 0 then
    select id into last_inv from public.invoices where workspace_id = ws and contact_id = who and kind in ('invoice', 'sale') and status <> 'void'
     order by issued_on desc, number desc nulls last limit 1;
    if last_inv is not null then
      n := n + 1;
      insert into public.payments (workspace_id, invoice_id, amount, method, ref, note) values (ws, last_inv, left_over, 'card', v_ref || ':' || n, 'Paid online, more than the balance');
    end if;
  end if;
  perform set_config('app.online_payment', 'off', true);
  insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_user, by_name) values (ws, who, 'payment', 'Paid online', v_amount, null, 'Stripe');
  return 'recorded';
end $$;

/* ═══════════════════════ grants ═══════════════════════ */

revoke all on function app.balances(uuid), app.paid_since(uuid, uuid, timestamptz), app.plan_state(public.payment_plans, date), app.collection_refresh(uuid, uuid) from public, anon, authenticated;
revoke all on function public.set_stripe_webhook_secret(text), public.stripe_ready() from public, anon;
grant execute on function public.set_stripe_webhook_secret(text), public.stripe_ready() to authenticated;
revoke all on function public.collections(uuid), public.collection_account(uuid, uuid), public.collection_action(uuid, uuid, text, jsonb), public.pay_link(uuid, uuid) from public, anon;
grant execute on function public.collections(uuid), public.collection_account(uuid, uuid), public.collection_action(uuid, uuid, text, jsonb), public.pay_link(uuid, uuid) to authenticated;
grant execute on function public.pay_view(text), public.stripe_event(text, text) to anon, authenticated;

/* ═══════════════════════ the demos ═══════════════════════ */

-- A few accounts in every state, with the calls and texts that got them there.
create or replace function app.seed_collections(ws uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; today date; r record; used uuid[] := '{}'; first_bill uuid; who text; amt numeric;
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  insert into public.collection_settings (workspace_id, started_on) values (ws, today - 120) on conflict do nothing;
  who := coalesce((select s.name from public.staff s where s.workspace_id = ws and s.title ilike any (array['%billing%', '%front%', '%office%', '%manager%']) order by s.name limit 1), 'Front desk');

  -- The reminders the longest-owing dozen have already had.
  for r in select b.contact_id, b.balance, b.oldest_due from app.balances(ws) b order by b.oldest_due, b.balance desc limit 12 loop
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_user, by_name, created_at)
    select ws, r.contact_id, 'reminder', 'Reminder text with the pay link', r.balance, null, 'StatXD', ((r.oldest_due + st)::timestamp + time '10:05') at time zone w.timezone
      from unnest(array[0, 14, 30, 60]) st where r.oldest_due + st < today;
  end loop;

  -- Over 60 days late, no answer, a final notice, and now an agency.
  select b.contact_id, b.balance into r from app.balances(ws) b where today - b.oldest_due > 60 order by b.oldest_due limit 1;
  if r.contact_id is not null then
    used := used || r.contact_id;
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, by_user, by_name, created_at) values
      (ws, r.contact_id, 'call', 'no_answer', '', null, who, now() - interval '40 days'),
      (ws, r.contact_id, 'letter', '', 'Final notice mailed', null, who, now() - interval '25 days'),
      (ws, r.contact_id, 'agency', '', 'Lone Star Recovery Services', null, who, now() - interval '6 days');
    update public.collection_accounts set stage = 'agency', agency = 'Lone Star Recovery Services', agency_on = today - 6, last_contact_at = now() - interval '25 days'
     where workspace_id = ws and contact_id = r.contact_id;
  end if;

  -- A promise that slipped: they haven't paid anything themselves since they made it.
  select b.contact_id, b.balance into r from app.balances(ws) b
   where b.contact_id <> all (used) and today - b.oldest_due > 14 and app.paid_since(ws, b.contact_id, now() - interval '10 days') = 0
   order by b.oldest_due limit 1;
  if r.contact_id is not null then
    used := used || r.contact_id;
    amt := least(r.balance, 60);
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, amount, on_date, by_user, by_name, created_at) values
      (ws, r.contact_id, 'call', 'talked', 'Said payday is Friday.', null, null, null, who, now() - interval '9 days'),
      (ws, r.contact_id, 'promise', 'promised', '', amt, today - 3, null, who, now() - interval '9 days');
    update public.collection_accounts set stage = 'promised', promised_amount = amt, promised_on = today - 3, promised_at = now() - interval '9 days',
           last_contact_at = now() - interval '9 days' where workspace_id = ws and contact_id = r.contact_id;
  end if;

  -- On a plan, one payment in.
  select b.contact_id, b.balance into r from app.balances(ws) b where b.contact_id <> all (used) and b.balance >= 40 order by b.oldest_due limit 1;
  if r.contact_id is not null then
    used := used || r.contact_id;
    amt := greatest(round(r.balance / 4, 0), 1);
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.payment_plans (workspace_id, contact_id, total, installment, every, starts_on, created_by, created_at)
    values (ws, r.contact_id, r.balance, amt, 'month', today - 26, null, now() - interval '27 days');
    select id into first_bill from public.invoices where workspace_id = ws and contact_id = r.contact_id and status = 'open' and kind in ('invoice', 'sale') and total > paid
     order by coalesce(due_on, issued_on) limit 1;
    insert into public.payments (workspace_id, invoice_id, amount, method, received_at) values (ws, first_bill, amt, 'card', now() - interval '26 days');
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, amount, on_date, by_user, by_name, created_at) values
      (ws, r.contact_id, 'call', 'talked', 'Asked to split it up.', null, null, null, who, now() - interval '27 days'),
      (ws, r.contact_id, 'plan', '', '4 payments of ' || to_char(amt, 'FM$999,990.00') || ' a month', r.balance, today - 26, null, who, now() - interval '27 days');
    update public.collection_accounts set stage = 'plan', last_contact_at = now() - interval '27 days' where workspace_id = ws and contact_id = r.contact_id;
  end if;

  -- Paused while something outside them is sorted out.
  select b.contact_id into r from app.balances(ws) b where b.contact_id <> all (used) order by b.oldest_due limit 1;
  if r.contact_id is not null then
    used := used || r.contact_id;
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.collection_events (workspace_id, contact_id, kind, body, on_date, by_user, by_name, created_at) values
      (ws, r.contact_id, 'paused', case when w.industry = 'clinic' then 'Insurance is reprocessing the claim' else 'Waiting on their accounts payable' end, today + 12, null, who, now() - interval '3 days');
    update public.collection_accounts set stage = 'paused', paused_until = today + 12,
           pause_reason = case when w.industry = 'clinic' then 'Insurance is reprocessing the claim' else 'Waiting on their accounts payable' end,
           last_contact_at = now() - interval '3 days' where workspace_id = ws and contact_id = r.contact_id;
  end if;

  -- A promise that's still good.
  select b.contact_id, b.balance into r from app.balances(ws) b where b.contact_id <> all (used) order by b.oldest_due limit 1;
  if r.contact_id is not null then
    used := used || r.contact_id;
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, amount, on_date, by_user, by_name, created_at) values
      (ws, r.contact_id, 'call', 'talked', 'Paying the whole balance next week.', null, null, null, who, now() - interval '1 day'),
      (ws, r.contact_id, 'promise', 'promised', '', r.balance, today + 5, null, who, now() - interval '1 day');
    update public.collection_accounts set stage = 'promised', promised_amount = r.balance, promised_on = today + 5, promised_at = now() - interval '1 day',
           last_contact_at = now() - interval '1 day' where workspace_id = ws and contact_id = r.contact_id;
  end if;

  -- Two calls that didn't get through.
  for r in select b.contact_id from app.balances(ws) b where b.contact_id <> all (used) order by b.oldest_due limit 2 loop
    insert into public.collection_accounts (workspace_id, contact_id) values (ws, r.contact_id) on conflict do nothing;
    insert into public.collection_events (workspace_id, contact_id, kind, outcome, body, by_user, by_name, created_at)
    values (ws, r.contact_id, 'call', case when cardinality(used) % 2 = 0 then 'left_message' else 'no_answer' end, '', null, who, now() - interval '12 days');
    update public.collection_accounts set last_contact_at = now() - interval '12 days' where workspace_id = ws and contact_id = r.contact_id;
    used := used || r.contact_id;
  end loop;
end $$;
