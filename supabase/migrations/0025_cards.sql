-- StatXD OS — cards: a card kept on file for automatic payments, charges to
-- it from the desk, and card readers at the counter. Card numbers never touch
-- StatXD: Stripe keeps them on the business's own account, and StatXD keeps
-- Stripe's ids, the brand and the last four. A payment is posted only when
-- Stripe's signed event says it went through.

alter table public.payment_settings
  add column autopay_on boolean not null default true,
  add column autopay_cap numeric(10, 2) not null default 2500 check (autopay_cap between 1 and 100000),
  add column terminal_location text check (terminal_location ~ '^tml_[A-Za-z0-9]{6,40}$');

alter table public.outbox drop constraint outbox_kind_check;
alter table public.outbox add constraint outbox_kind_check check (kind in ('confirm', 'moved', 'reminder', 'soon', 'no_show', 'waitlist', 'reply', 'dunning', 'promise', 'plan', 'form', 'autopay'));

alter table public.collection_events drop constraint collection_events_kind_check;
alter table public.collection_events add constraint collection_events_kind_check check (kind in ('call', 'text', 'email', 'letter', 'statement', 'reminder', 'promise', 'plan', 'plan_cancelled',
  'paused', 'resumed', 'agency', 'write_off', 'payment', 'note', 'autopay'));

/* ═══════════════════════ cards on file ═══════════════════════ */

-- What the person agreed to when they saved a card, word for word, and where they agreed from.
create table public.autopay_consents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  terms text not null check (length(terms) <= 2000),
  ip text check (length(ip) <= 80),
  agent text check (length(agent) <= 400),
  at timestamptz not null default now()
);

create table public.saved_cards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  stripe_customer text not null check (stripe_customer ~ '^cus_[A-Za-z0-9]{6,60}$'),
  payment_method text not null unique check (payment_method ~ '^pm_[A-Za-z0-9]{6,80}$'),
  brand text check (length(brand) <= 30),
  last4 text check (last4 ~ '^[0-9]{4}$'),
  exp_month smallint check (exp_month between 1 and 12),
  exp_year smallint check (exp_year between 2000 and 2100),
  -- Charged on its own when bills come due. Off, it's still there for the desk to charge with the person's OK.
  autopay boolean not null default true,
  status text not null default 'active' check (status in ('active', 'failing', 'removed')),
  failures smallint not null default 0,
  last_error text check (length(last_error) <= 300),
  consent_id uuid references public.autopay_consents (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One card per person at a time: a new one replaces the old.
create unique index saved_cards_one on public.saved_cards (contact_id) where status in ('active', 'failing');

-- A card's details, when Stripe's word about them comes before its word that the card was saved.
create table app.card_details (
  payment_method text primary key,
  brand text, last4 text, exp_month smallint, exp_year smallint,
  at timestamptz not null default now()
);

create table public.card_readers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  label text not null check (length(label) between 1 and 60),
  stripe_reader text not null unique check (stripe_reader ~ '^tmr_[A-Za-z0-9]{6,60}$'),
  device_type text not null default '' check (length(device_type) <= 60),
  serial text not null default '' check (length(serial) <= 80),
  simulated boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Every charge StatXD asks Stripe for: automatic, from the desk on a card on file, or on a reader.
create table public.card_charges (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  kind text not null check (kind in ('autopay', 'card_on_file', 'reader')),
  card_id uuid references public.saved_cards (id) on delete set null,
  reader_id uuid references public.card_readers (id) on delete set null,
  invoice_id uuid references public.invoices (id) on delete set null,
  amount numeric(12, 2) not null check (amount >= 0.5),
  payment_intent text unique check (payment_intent ~ '^pi_[A-Za-z0-9_]{6,80}$'),
  status text not null default 'pending' check (status in ('pending', 'processing', 'succeeded', 'failed', 'cancelled')),
  error text check (length(error) <= 300),
  run_on date,
  by_user uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index card_charges_daily on public.card_charges (contact_id, run_on) where kind = 'autopay';
create index card_charges_recent on public.card_charges (workspace_id, created_at desc);

alter table public.autopay_consents enable row level security;
alter table public.saved_cards enable row level security;
alter table public.card_readers enable row level security;
alter table public.card_charges enable row level security;
create policy autopay_consents_read on public.autopay_consents for select to authenticated using (app.has_role(workspace_id, '{owner,manager,billing,front_desk}'));
create policy saved_cards_read on public.saved_cards for select to authenticated using (app.has_role(workspace_id, '{owner,manager,billing,front_desk}'));
create policy card_readers_read on public.card_readers for select to authenticated using (app.is_member(workspace_id));
create policy card_charges_read on public.card_charges for select to authenticated using (app.has_role(workspace_id, '{owner,manager,billing,front_desk}'));
revoke insert, update, delete on public.autopay_consents, public.saved_cards, public.card_readers, public.card_charges from anon, authenticated;
create trigger audit after insert or update or delete on public.saved_cards for each row execute function app.audit();
create trigger audit after insert or update or delete on public.card_readers for each row execute function app.audit();
create trigger audit after insert or update or delete on public.card_charges for each row execute function app.audit();

/* ═══════════════════════ posting a card payment ═══════════════════════ */

-- A card payment goes on the bill it was for, if any, then on the person's bills oldest first; anything
-- over what they owe stays on their newest bill as a credit.
create or replace function app.apply_card_payment(p_ws uuid, p_contact uuid, p_amount numeric, p_ref text, p_note text, p_invoice uuid default null, p_by text default 'Stripe')
returns integer language plpgsql security definer set search_path = '' as $$
declare left_over numeric := round(p_amount, 2); part numeric; n integer := 0; inv record; last_inv uuid;
begin
  perform set_config('app.online_payment', 'on', true);
  for inv in select i.id, i.total - i.paid as owed from public.invoices i
              where i.workspace_id = p_ws and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid
                and (i.id = p_invoice or (p_contact is not null and i.contact_id = p_contact))
              order by i.id = p_invoice desc, coalesce(i.due_on, i.issued_on), i.number loop
    exit when left_over <= 0;
    part := least(left_over, inv.owed);
    n := n + 1;
    insert into public.payments (workspace_id, invoice_id, amount, method, ref, note) values (p_ws, inv.id, part, 'card', p_ref || ':' || n, p_note);
    left_over := left_over - part;
  end loop;
  if left_over > 0 then
    select id into last_inv from public.invoices
     where workspace_id = p_ws and kind in ('invoice', 'sale') and status <> 'void' and (id = p_invoice or (p_contact is not null and contact_id = p_contact))
     order by id = p_invoice desc, issued_on desc, number desc nulls last limit 1;
    if last_inv is not null then
      n := n + 1;
      insert into public.payments (workspace_id, invoice_id, amount, method, ref, note) values (p_ws, last_inv, left_over, 'card', p_ref || ':' || n, p_note || ', more than the balance');
    end if;
  end if;
  perform set_config('app.online_payment', 'off', true);
  if p_contact is not null then
    insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_user, by_name) values (p_ws, p_contact, 'payment', p_note, round(p_amount, 2), null, p_by);
  end if;
  return n;
end $$;

-- A charge that didn't go through. A card on file that fails twice, or needs the person there to
-- approve it, stops being charged on its own, and they get a text with their pay link.
create or replace function app.charge_failed(p_charge uuid, p_message text, p_code text)
returns void language plpgsql security definer set search_path = '' as $$
declare ch public.card_charges; k public.saved_cards; w public.workspaces; c public.contacts; tok text; stop boolean;
begin
  update public.card_charges set status = 'failed', error = left(coalesce(nullif(p_message, ''), 'Declined'), 300), updated_at = now()
   where id = p_charge and status in ('pending', 'processing') returning * into ch;
  if ch.id is null or ch.kind = 'reader' or ch.card_id is null then return; end if;
  update public.saved_cards set failures = failures + 1, last_error = left(coalesce(nullif(p_message, ''), 'Declined'), 300), updated_at = now()
   where id = ch.card_id returning * into k;
  stop := k.failures >= 2 or coalesce(p_code, '') in ('authentication_required', 'expired_card', 'incorrect_number', 'card_not_supported', 'invalid_account');
  if stop then update public.saved_cards set status = 'failing', updated_at = now() where id = k.id and status = 'active'; end if;
  insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_user, by_name)
  values (ch.workspace_id, ch.contact_id, 'autopay',
          case when ch.kind = 'autopay' then 'Autopay didn''t go through' else 'The card on file didn''t go through' end || ': ' || left(coalesce(nullif(p_message, ''), 'declined'), 200)
          || case when stop then '. Autopay is stopped until the card is updated.' else '.' end,
          ch.amount, null, case when ch.kind = 'autopay' then 'Autopay' else 'Card on file' end);
  -- Only an automatic charge texts them; at the desk, someone is already talking to them.
  if ch.kind = 'autopay' then
    select * into w from public.workspaces where id = ch.workspace_id;
    select * into c from public.contacts where id = ch.contact_id;
    if c.phone is not null and not c.sms_opt_out then
      insert into public.collection_accounts (workspace_id, contact_id) values (w.id, c.id) on conflict do nothing;
      select pay_token into tok from public.collection_accounts where workspace_id = w.id and contact_id = c.id;
      if tok is null then
        tok := app.new_token();
        update public.collection_accounts set pay_token = tok where workspace_id = w.id and contact_id = c.id;
      end if;
      perform app.enqueue(w.id, c.id, null, 'autopay',
        w.name || ': ' || case when c.lang = 'es' then 'su tarjeta guardada no pasó para ' || to_char(ch.amount, 'FM$999,990.00') || '. Pague o cambie la tarjeta aquí: {link}'
                               else 'your card on file didn''t go through for ' || to_char(ch.amount, 'FM$999,990.00') || '. Pay or update your card here: {link}' end,
        app.send_time(now(), w.timezone, (app.texts_for(w.id)).quiet_start, (app.texts_for(w.id)).quiet_end), 'autopay:' || ch.id, tok);
    end if;
  end if;
end $$;

/* ═══════════════════════ Stripe's word ═══════════════════════ */

create or replace function app.stripe_account_ok(p_ws uuid, ev jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payment_settings s where s.workspace_id = p_ws and s.stripe_account is not null and s.stripe_account = coalesce(ev ->> 'account', ''))
$$;

-- A Checkout payment from a pay link: on the person's bills, oldest first.
create or replace function app.stripe_checkout(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; ws uuid; who uuid; tok text; v_ref text; v_amount numeric;
begin
  if obj ->> 'mode' = 'setup' then return 'ignored'; end if;
  if obj ->> 'payment_status' <> 'paid' then return 'waiting'; end if;
  ws := (obj -> 'metadata' ->> 'workspace_id')::uuid;
  who := (obj -> 'metadata' ->> 'contact_id')::uuid;
  tok := obj -> 'metadata' ->> 'token';
  -- The session must be ours, for this person, on this business's own Stripe account.
  if ws is null or who is null or not exists (select 1 from public.collection_accounts where workspace_id = ws and contact_id = who and pay_token = tok) then
    raise exception 'Not one of ours';
  end if;
  if not app.stripe_account_ok(ws, ev) then raise exception 'Wrong account'; end if;
  v_ref := left(obj ->> 'id', 100);
  if exists (select 1 from public.payments p where p.workspace_id = ws and p.ref like v_ref || ':%') then return 'duplicate'; end if;
  v_amount := round((obj ->> 'amount_total')::numeric / 100, 2);
  if v_amount is null or v_amount <= 0 then return 'ignored'; end if;
  perform app.apply_card_payment(ws, who, v_amount, v_ref, 'Paid online');
  return 'recorded';
end $$;

-- A card saved through a pay link (Checkout in setup mode): it becomes the person's card on file.
create or replace function app.stripe_card_saved(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; ws uuid; who uuid; tok text; pm text; cus text; consent uuid; d app.card_details; k public.saved_cards;
begin
  if coalesce(obj -> 'metadata' ->> 'purpose', '') <> 'autopay' then return 'ignored'; end if;
  ws := (obj -> 'metadata' ->> 'workspace_id')::uuid;
  who := (obj -> 'metadata' ->> 'contact_id')::uuid;
  tok := obj -> 'metadata' ->> 'token';
  if ws is null or who is null or not exists (select 1 from public.collection_accounts where workspace_id = ws and contact_id = who and pay_token = tok) then
    raise exception 'Not one of ours';
  end if;
  if not app.stripe_account_ok(ws, ev) then raise exception 'Wrong account'; end if;
  if obj ->> 'status' <> 'succeeded' then return 'waiting'; end if;
  pm := obj ->> 'payment_method';
  cus := obj ->> 'customer';
  if pm is null or cus is null then raise exception 'No card in it'; end if;
  if exists (select 1 from public.saved_cards where payment_method = pm) then return 'duplicate'; end if;
  consent := (select c.id from public.autopay_consents c where c.id = nullif(obj -> 'metadata' ->> 'consent', '')::uuid and c.contact_id = who);
  update public.saved_cards set status = 'removed', autopay = false, updated_at = now() where contact_id = who and status in ('active', 'failing');
  select * into d from app.card_details where payment_method = pm;
  insert into public.saved_cards (workspace_id, contact_id, stripe_customer, payment_method, brand, last4, exp_month, exp_year, consent_id)
  values (ws, who, cus, pm, d.brand, d.last4, d.exp_month, d.exp_year, consent) returning * into k;
  delete from app.card_details where payment_method = pm;
  insert into public.collection_events (workspace_id, contact_id, kind, body, by_user, by_name)
  values (ws, who, 'autopay', 'Saved a card and turned on autopay', null, 'Stripe');
  return 'saved';
end $$;

-- A card's brand, last four and expiry, as Stripe reports them (including a new expiry from the bank).
create or replace function app.stripe_card_details(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; pm text := obj ->> 'id'; k public.saved_cards;
begin
  if pm is null or pm !~ '^pm_' or obj -> 'card' is null then return 'ignored'; end if;
  select * into k from public.saved_cards where payment_method = pm;
  if k.id is not null then
    if not app.stripe_account_ok(k.workspace_id, ev) then raise exception 'Wrong account'; end if;
    update public.saved_cards
       set brand = left(obj -> 'card' ->> 'brand', 30), last4 = obj -> 'card' ->> 'last4',
           exp_month = (obj -> 'card' ->> 'exp_month')::smallint, exp_year = (obj -> 'card' ->> 'exp_year')::smallint,
           -- A card the bank renewed starts fresh.
           status = case when ev ->> 'type' = 'payment_method.automatically_updated' and status = 'failing' then 'active' else status end,
           failures = case when ev ->> 'type' = 'payment_method.automatically_updated' then 0 else failures end,
           updated_at = now()
     where id = k.id;
    return 'updated';
  end if;
  if ev ->> 'type' <> 'payment_method.attached' then return 'ignored'; end if;
  insert into app.card_details (payment_method, brand, last4, exp_month, exp_year)
  values (pm, left(obj -> 'card' ->> 'brand', 30), obj -> 'card' ->> 'last4', (obj -> 'card' ->> 'exp_month')::smallint, (obj -> 'card' ->> 'exp_year')::smallint)
  on conflict (payment_method) do update set brand = excluded.brand, last4 = excluded.last4, exp_month = excluded.exp_month, exp_year = excluded.exp_year, at = now();
  delete from app.card_details where at < now() - interval '2 days';
  return 'kept';
end $$;

-- A charge StatXD asked for went through: post it.
create or replace function app.stripe_charge_succeeded(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; ch public.card_charges; v_amount numeric; note text;
begin
  select * into ch from public.card_charges where id = nullif(obj -> 'metadata' ->> 'charge', '')::uuid;
  if ch.id is null or (obj -> 'metadata' ->> 'workspace_id') is distinct from ch.workspace_id::text then raise exception 'Not one of ours'; end if;
  if not app.stripe_account_ok(ch.workspace_id, ev) then raise exception 'Wrong account'; end if;
  if ch.payment_intent is not null and ch.payment_intent <> obj ->> 'id' then raise exception 'Not one of ours'; end if;
  if ch.status = 'succeeded' then return 'duplicate'; end if;
  v_amount := round(coalesce((obj ->> 'amount_received')::numeric, (obj ->> 'amount')::numeric) / 100, 2);
  if v_amount is null or v_amount <= 0 then return 'ignored'; end if;
  update public.card_charges set status = 'succeeded', payment_intent = obj ->> 'id', error = null, updated_at = now() where id = ch.id;
  note := case ch.kind when 'autopay' then 'Paid by autopay' when 'card_on_file' then 'Charged to the card on file' else 'Paid on the card reader' end;
  perform app.apply_card_payment(ch.workspace_id, ch.contact_id, v_amount, left(obj ->> 'id', 100), note, ch.invoice_id);
  if ch.card_id is not null then update public.saved_cards set failures = 0, last_error = null, updated_at = now() where id = ch.card_id; end if;
  return 'recorded';
end $$;

create or replace function app.stripe_charge_failed(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; ch public.card_charges;
begin
  select * into ch from public.card_charges where id = nullif(obj -> 'metadata' ->> 'charge', '')::uuid;
  if ch.id is null or (obj -> 'metadata' ->> 'workspace_id') is distinct from ch.workspace_id::text then raise exception 'Not one of ours'; end if;
  if not app.stripe_account_ok(ch.workspace_id, ev) then raise exception 'Wrong account'; end if;
  if ch.status = 'succeeded' then return 'ignored'; end if;
  if ev ->> 'type' = 'payment_intent.canceled' then
    update public.card_charges set status = 'cancelled', updated_at = now() where id = ch.id and status in ('pending', 'processing', 'failed');
    return 'cancelled';
  end if;
  update public.card_charges set payment_intent = coalesce(payment_intent, obj ->> 'id') where id = ch.id;
  perform app.charge_failed(ch.id, obj -> 'last_payment_error' ->> 'message', coalesce(obj -> 'last_payment_error' ->> 'decline_code', obj -> 'last_payment_error' ->> 'code'));
  return 'failed';
end $$;

-- Stripe's event, checked against its signature here in the database before anything is posted.
create or replace function public.stripe_event(p_body text, p_signature text)
returns text language plpgsql security definer set search_path = '' as $$
declare secret text; t text; sigs text[]; expected text; ev jsonb;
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
  return case ev ->> 'type'
    when 'checkout.session.completed' then app.stripe_checkout(ev)
    when 'checkout.session.async_payment_succeeded' then app.stripe_checkout(ev)
    when 'setup_intent.succeeded' then app.stripe_card_saved(ev)
    when 'payment_method.attached' then app.stripe_card_details(ev)
    when 'payment_method.updated' then app.stripe_card_details(ev)
    when 'payment_method.automatically_updated' then app.stripe_card_details(ev)
    when 'payment_intent.succeeded' then app.stripe_charge_succeeded(ev)
    when 'payment_intent.payment_failed' then app.stripe_charge_failed(ev)
    when 'payment_intent.canceled' then app.stripe_charge_failed(ev)
    else 'ignored' end;
end $$;

/* ═══════════════════════ the person, on their pay link ═══════════════════════ */

create or replace function app.autopay_terms(w public.workspaces, s public.payment_settings) returns text
language sql stable set search_path = '' as $$
  select 'I authorize ' || w.name || ' to charge the card I save today for my bills from ' || w.name || ' on or after their due date, '
      || 'and for payment plan installments I agree to, until I turn autopay off. No single automatic charge will be over '
      || to_char(coalesce(s.autopay_cap, 2500), 'FM$999,990.00') || '. I can turn autopay off at any time on this page'
      || coalesce(' or by calling ' || app.phone_text(w.phone), '') || '.'
$$;

-- What the customer's own page shows about paying automatically (portal_view uses it).
create or replace function app.portal_autopay(p_ws uuid, p_contact uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'offered', coalesce(s.autopay_on, true) and (w.is_demo or (coalesce(s.charges_enabled, false) and s.stripe_account is not null)),
    'card', (select jsonb_build_object('brand', k.brand, 'last4', k.last4, 'autopay', k.autopay, 'failing', k.status = 'failing')
               from public.saved_cards k where k.contact_id = p_contact and k.status in ('active', 'failing')))
    from public.workspaces w left join public.payment_settings s on s.workspace_id = w.id where w.id = p_ws
$$;

create or replace function public.autopay_view(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.collection_accounts; w public.workspaces; s public.payment_settings; k public.saved_cards;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then return null; end if;
  select * into a from public.collection_accounts where pay_token = p_token;
  if a.workspace_id is null then return null; end if;
  select * into w from public.workspaces where id = a.workspace_id;
  select * into s from public.payment_settings where workspace_id = w.id;
  select * into k from public.saved_cards where contact_id = a.contact_id and status in ('active', 'failing');
  return jsonb_build_object(
    'offered', coalesce(s.autopay_on, true) and (w.is_demo or (s.charges_enabled and s.stripe_account is not null)),
    'terms', app.autopay_terms(w, s),
    'card', case when k.id is not null then jsonb_build_object('brand', k.brand, 'last4', k.last4, 'exp_month', k.exp_month, 'exp_year', k.exp_year,
                                                              'autopay', k.autopay, 'failing', k.status = 'failing') end);
end $$;

-- The person agrees to the terms before Stripe's page opens; the agreement is kept with the card it saves.
create or replace function public.autopay_consent(p_token text, p_ip text, p_agent text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare a public.collection_accounts; w public.workspaces; s public.payment_settings; v_id uuid;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then raise exception 'That link isn''t right'; end if;
  select * into a from public.collection_accounts where pay_token = p_token;
  if a.workspace_id is null then raise exception 'That link isn''t right'; end if;
  if (select count(*) from public.autopay_consents c where c.contact_id = a.contact_id and c.at > now() - interval '1 hour') >= 10 then
    raise exception 'That''s a lot of tries. Please call instead';
  end if;
  select * into w from public.workspaces where id = a.workspace_id;
  select * into s from public.payment_settings where workspace_id = w.id;
  insert into public.autopay_consents (workspace_id, contact_id, terms, ip, agent)
  values (w.id, a.contact_id, app.autopay_terms(w, s), nullif(left(coalesce(p_ip, ''), 80), ''), nullif(left(coalesce(p_agent, ''), 400), ''))
  returning autopay_consents.id into v_id;
  return v_id;
end $$;

create or replace function public.autopay_stop(p_token text)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.collection_accounts;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then raise exception 'That link isn''t right'; end if;
  select * into a from public.collection_accounts where pay_token = p_token;
  if a.workspace_id is null then raise exception 'That link isn''t right'; end if;
  update public.saved_cards set autopay = false, updated_at = now() where contact_id = a.contact_id and status in ('active', 'failing') and autopay;
  if found then
    insert into public.collection_events (workspace_id, contact_id, kind, body, by_user, by_name) values (a.workspace_id, a.contact_id, 'autopay', 'Turned autopay off from their pay link', null, 'Them');
  end if;
end $$;

/* ═══════════════════════ the desk ═══════════════════════ */

create or replace function app.owed(p_contact uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(i.total - i.paid), 0) from public.invoices i where i.contact_id = p_contact and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid
$$;

-- A charge from the desk: on the card on file (with the person's OK), or on a card reader for one bill.
create or replace function public.card_charge_start(p_ws uuid, p_kind text, p_contact uuid, p_amount numeric, p_invoice uuid default null, p_reader uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; s public.payment_settings; k public.saved_cards; r public.card_readers; i public.invoices; ch public.card_charges; amt numeric := round(p_amount, 2); who uuid := p_contact;
begin
  if not app.has_role(p_ws, '{owner,manager,billing,front_desk}') then raise exception 'Your role can''t take payments'; end if;
  select * into w from public.workspaces where id = p_ws;
  select * into s from public.payment_settings where workspace_id = p_ws;
  if not w.is_demo and (s.stripe_account is null or not s.charges_enabled) then raise exception 'Card payments aren''t set up. The owner connects Stripe in Settings'; end if;
  if amt is null or amt < 0.5 then raise exception 'Charge at least $0.50'; end if;
  if p_kind = 'card_on_file' then
    select * into k from public.saved_cards where workspace_id = p_ws and contact_id = p_contact and status in ('active', 'failing');
    if k.id is null then raise exception 'There''s no card on file'; end if;
    if amt > app.owed(p_contact) + 0.001 then raise exception 'That''s more than they owe (%)', to_char(app.owed(p_contact), 'FM$999,990.00'); end if;
  elsif p_kind = 'reader' then
    select * into i from public.invoices where id = p_invoice and workspace_id = p_ws;
    if i.id is null or i.status <> 'open' or i.kind not in ('invoice', 'sale') then raise exception 'Only an open bill can be charged'; end if;
    if amt > i.total - i.paid + 0.001 then raise exception 'That''s more than the bill (%)', to_char(i.total - i.paid, 'FM$999,990.00'); end if;
    select * into r from public.card_readers where id = p_reader and workspace_id = p_ws and active;
    if r.id is null then raise exception 'Pick a card reader'; end if;
    who := i.contact_id;
    -- One charge on a reader at a time.
    if exists (select 1 from public.card_charges x where x.reader_id = r.id and x.status in ('pending', 'processing') and x.created_at > now() - interval '10 minutes') then
      raise exception '% is busy with another charge. Cancel it there first', r.label;
    end if;
  else
    raise exception 'Pick how to charge';
  end if;
  insert into public.card_charges (workspace_id, contact_id, kind, card_id, reader_id, invoice_id, amount)
  values (p_ws, who, p_kind, k.id, r.id, i.id, amt) returning * into ch;
  return jsonb_build_object('id', ch.id, 'amount', ch.amount, 'account', s.stripe_account, 'customer', k.stripe_customer, 'payment_method', k.payment_method,
                            'reader', r.stripe_reader, 'reader_label', r.label, 'simulated', r.simulated, 'location', s.terminal_location,
                            'business', w.name, 'demo', w.is_demo, 'contact', who);
end $$;

-- What the desk learns from Stripe while a charge is under way. Only Stripe's signed event marks one paid.
create or replace function public.card_charge_update(p_charge uuid, p_status text, p_payment_intent text default null, p_error text default null, p_code text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare ch public.card_charges;
begin
  select * into ch from public.card_charges where id = p_charge;
  if ch.id is null or not app.has_role(ch.workspace_id, '{owner,manager,billing,front_desk}') then raise exception 'Not allowed'; end if;
  if p_status not in ('processing', 'failed', 'cancelled') then raise exception 'Not allowed'; end if;
  if ch.status = 'succeeded' then return; end if;
  if p_payment_intent is not null then
    if p_payment_intent !~ '^pi_[A-Za-z0-9_]{6,80}$' or (ch.payment_intent is not null and ch.payment_intent <> p_payment_intent) then raise exception 'Not allowed'; end if;
    update public.card_charges set payment_intent = p_payment_intent where id = ch.id;
  end if;
  if p_status = 'failed' then
    perform app.charge_failed(ch.id, p_error, p_code);
  elsif p_status = 'processing' and ch.status in ('pending', 'failed') then
    update public.card_charges set status = 'processing', error = null, updated_at = now() where id = ch.id;
  elsif p_status = 'cancelled' and ch.status in ('pending', 'processing', 'failed') then
    update public.card_charges set status = 'cancelled', updated_at = now() where id = ch.id;
  end if;
end $$;

-- In a demo nothing reaches Stripe: the charge is approved on the spot.
create or replace function public.demo_card_charge(p_charge uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare ch public.card_charges; note text;
begin
  select * into ch from public.card_charges where id = p_charge;
  if ch.id is null or not app.has_role(ch.workspace_id, '{owner,manager,billing,front_desk}') then raise exception 'Not allowed'; end if;
  if not (select is_demo from public.workspaces where id = ch.workspace_id) then raise exception 'Only a demo approves its own charges'; end if;
  if ch.status not in ('pending', 'processing') then return; end if;
  update public.card_charges set status = 'succeeded', updated_at = now() where id = ch.id;
  note := case ch.kind when 'card_on_file' then 'Charged to the card on file' else 'Paid on the card reader' end;
  perform app.apply_card_payment(ch.workspace_id, ch.contact_id, ch.amount, 'demo_' || replace(ch.id::text, '-', ''), note, ch.invoice_id, 'Demo');
end $$;

create or replace function public.saved_card_set(p_card uuid, p_autopay boolean, p_remove boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare k public.saved_cards;
begin
  select * into k from public.saved_cards where id = p_card;
  if k.id is null or not app.has_role(k.workspace_id, '{owner,manager,billing,front_desk}') then raise exception 'Not allowed'; end if;
  if p_remove then
    update public.saved_cards set status = 'removed', autopay = false, updated_at = now() where id = k.id;
  else
    update public.saved_cards set autopay = p_autopay, status = case when p_autopay and status = 'failing' then 'active' else status end,
           failures = case when p_autopay then 0 else failures end, updated_at = now() where id = k.id;
  end if;
  insert into public.collection_events (workspace_id, contact_id, kind, body, by_name)
  values (k.workspace_id, k.contact_id, 'autopay', case when p_remove then 'Removed the card on file' when p_autopay then 'Turned autopay on' else 'Turned autopay off' end, app.my_name(k.workspace_id));
end $$;

create or replace function public.autopay_settings(p_ws uuid, p_on boolean, p_cap numeric)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can change this'; end if;
  insert into public.payment_settings (workspace_id, autopay_on, autopay_cap) values (p_ws, p_on, p_cap)
  on conflict (workspace_id) do update set autopay_on = excluded.autopay_on, autopay_cap = excluded.autopay_cap, updated_at = now();
end $$;

create or replace function public.reader_add(p_ws uuid, p_stripe_reader text, p_label text, p_device text, p_serial text, p_simulated boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can add a card reader'; end if;
  insert into public.card_readers (workspace_id, label, stripe_reader, device_type, serial, simulated)
  values (p_ws, left(trim(p_label), 60), p_stripe_reader, left(coalesce(p_device, ''), 60), left(coalesce(p_serial, ''), 80), coalesce(p_simulated, false))
  on conflict (stripe_reader) do update set label = excluded.label, active = true where card_readers.workspace_id = p_ws
  returning card_readers.id into v_id;
  if v_id is null then raise exception 'That reader belongs to another business'; end if;
  return v_id;
end $$;

create or replace function public.reader_remove(p_reader uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.card_readers;
begin
  select * into r from public.card_readers where id = p_reader;
  if r.id is null or not app.has_role(r.workspace_id, '{owner,manager}') then raise exception 'Not allowed'; end if;
  update public.card_readers set active = false where id = r.id;
end $$;

create or replace function public.terminal_location_set(p_ws uuid, p_location text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Not allowed'; end if;
  update public.payment_settings set terminal_location = p_location, updated_at = now() where workspace_id = p_ws;
  if not found then raise exception 'Connect Stripe first'; end if;
end $$;

/* ═══════════════════════ autopay, every morning ═══════════════════════ */

-- What each person paying automatically owes today, lined up to charge. Memberships that renew
-- today are billed first. A charge waits three days after a decline, and nothing goes twice in a day.
create or replace function public.autopay_due(p_key text, p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r record; m record; today date; amt numeric; pp public.payment_plans; st jsonb; made jsonb := '[]'; ch public.card_charges; inv uuid;
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;

  for m in select ms.id, ms.workspace_id, ms.contact_id, ms.renews_on, p.name plan_name, p.price, p.period
             from public.memberships ms join public.membership_plans p on p.id = ms.plan_id join public.workspaces w on w.id = ms.workspace_id
             join public.payment_settings s on s.workspace_id = w.id
            where ms.status = 'active' and p.period in ('month', 'year') and p.price > 0 and ms.renews_on is not null
              and ms.renews_on <= (now() at time zone w.timezone)::date and not w.is_demo and s.autopay_on and s.charges_enabled
              and exists (select 1 from public.saved_cards k where k.contact_id = ms.contact_id and k.status = 'active' and k.autopay) loop
    insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on, due_on, notes)
    values (m.workspace_id, 'invoice', m.contact_id, 'open', 0, m.renews_on, m.renews_on, 'Membership renewal') returning id into inv;
    insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values (m.workspace_id, inv, 'membership', m.plan_name || ' renewal', 1, m.price);
    update public.memberships set renews_on = (m.renews_on + case when m.period = 'year' then interval '1 year' else interval '1 month' end)::date where id = m.id;
  end loop;

  -- A charge that was lined up but never reached Stripe goes again, under the same key, so it can't go twice.
  for ch in select * from public.card_charges where kind = 'autopay' and status = 'pending' and created_at < now() - interval '10 minutes' and created_at > now() - interval '20 hours' loop
    made := made || (select jsonb_build_object('id', ch.id, 'workspace_id', ch.workspace_id, 'contact_id', ch.contact_id, 'account', s.stripe_account,
                                                'customer', k.stripe_customer, 'payment_method', k.payment_method, 'amount', ch.amount, 'business', w.name)
                       from public.saved_cards k join public.payment_settings s on s.workspace_id = k.workspace_id join public.workspaces w on w.id = k.workspace_id where k.id = ch.card_id);
  end loop;

  for r in select k.*, s.stripe_account, s.autopay_cap, w.name biz, w.timezone tz
             from public.saved_cards k join public.payment_settings s on s.workspace_id = k.workspace_id join public.workspaces w on w.id = k.workspace_id
            where k.status = 'active' and k.autopay and s.autopay_on and s.charges_enabled and s.stripe_account is not null and not w.is_demo
              and not exists (select 1 from public.collection_accounts a where a.workspace_id = k.workspace_id and a.contact_id = k.contact_id and a.stage in ('paused', 'agency'))
            order by k.created_at loop
    exit when jsonb_array_length(made) >= p_limit;
    today := (now() at time zone r.tz)::date;
    select * into pp from public.payment_plans where workspace_id = r.workspace_id and contact_id = r.contact_id and status = 'active';
    if pp.id is not null then
      st := app.plan_state(pp, today);
      amt := case when not coalesce((st ->> 'done')::boolean, false) and (st ->> 'next_due')::date <= today then (st ->> 'next_amount')::numeric else 0 end;
    else
      select coalesce(sum(i.total - i.paid), 0) into amt from public.invoices i
       where i.contact_id = r.contact_id and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid and coalesce(i.due_on, i.issued_on) <= today;
    end if;
    continue when amt < 0.5;
    continue when exists (select 1 from public.card_charges x where x.contact_id = r.contact_id and x.kind = 'autopay'
                           and (x.run_on = today or x.status in ('pending', 'processing') or (x.status = 'failed' and x.run_on > today - 3)));
    if amt > r.autopay_cap then
      if not exists (select 1 from public.collection_events e where e.contact_id = r.contact_id and e.kind = 'autopay' and e.created_at > now() - interval '7 days' and e.body like 'Over the autopay limit%') then
        insert into public.collection_events (workspace_id, contact_id, kind, body, amount, by_user, by_name)
        values (r.workspace_id, r.contact_id, 'autopay', 'Over the autopay limit, so it wasn''t charged. Charge the card on file if they say so.', amt, null, 'Autopay');
      end if;
      continue;
    end if;
    insert into public.card_charges (workspace_id, contact_id, kind, card_id, amount, run_on, by_user)
    values (r.workspace_id, r.contact_id, 'autopay', r.id, round(amt, 2), today, null)
    on conflict do nothing returning * into ch;
    continue when ch.id is null;
    made := made || jsonb_build_object('id', ch.id, 'workspace_id', r.workspace_id, 'contact_id', r.contact_id, 'account', r.stripe_account,
                                       'customer', r.stripe_customer, 'payment_method', r.payment_method, 'amount', ch.amount, 'business', r.biz);
  end loop;
  return made;
end $$;

-- What Stripe said when the morning run asked: under way (the signed event posts it), or turned down.
create or replace function public.autopay_result(p_key text, p_charge uuid, p_status text, p_payment_intent text, p_error text, p_code text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;
  if p_payment_intent is not null and p_payment_intent ~ '^pi_[A-Za-z0-9_]{6,80}$' then
    update public.card_charges set payment_intent = p_payment_intent where id = p_charge and payment_intent is null;
  end if;
  if p_status = 'failed' then
    perform app.charge_failed(p_charge, p_error, p_code);
  elsif p_status = 'processing' then
    update public.card_charges set status = 'processing', updated_at = now() where id = p_charge and status = 'pending';
  end if;
end $$;

/* ═══════════════════════ the demos ═══════════════════════ */

-- A few people paying automatically, one declined last week, and a reader at the counter.
create or replace function app.seed_cards(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record; n integer := 0; brands text[] := '{visa,mastercard,visa,amex,discover,visa}'; k public.saved_cards; today date;
begin
  today := (now() at time zone (select timezone from public.workspaces where id = ws))::date;
  insert into public.card_readers (workspace_id, label, stripe_reader, device_type, simulated)
  values (ws, 'Front counter', 'tmr_demo' || substr(md5(ws::text), 1, 14), 'Stripe Reader S700', true);
  -- Three who owe something (so the worklist shows autopay at work) and three who are paid up.
  for c in (select b.contact_id id from app.balances(ws) b join public.contacts x on x.id = b.contact_id where x.phone is not null order by b.balance limit 3)
           union all
           (select x.id from public.contacts x where x.workspace_id = ws and not x.archived and x.phone is not null
               and not exists (select 1 from app.balances(ws) b where b.contact_id = x.id) order by x.created_at offset 4 limit 3) loop
    n := n + 1;
    insert into public.autopay_consents (workspace_id, contact_id, terms, ip, agent, at)
    values (ws, c.id, app.autopay_terms((select w from public.workspaces w where w.id = ws), (select s from public.payment_settings s where s.workspace_id = ws)),
            '203.0.113.' || (40 + n), 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', now() - (20 + n * 9 || ' days')::interval);
    insert into public.saved_cards (workspace_id, contact_id, stripe_customer, payment_method, brand, last4, exp_month, exp_year, consent_id, created_at,
                                    status, failures, last_error)
    values (ws, c.id, 'cus_demo' || substr(md5(c.id::text), 1, 14), 'pm_demo' || substr(md5(c.id::text || 'pm'), 1, 18), brands[n],
            lpad(((n * 1931) % 10000)::text, 4, '0'), 1 + (n * 5) % 12, extract(year from now())::smallint + 1 + n % 3,
            (select id from public.autopay_consents where contact_id = c.id order by at desc limit 1), now() - (20 + n * 9 || ' days')::interval,
            case when n = 4 then 'failing' else 'active' end, case when n = 4 then 2 else 0 end, case when n = 4 then 'Your card has insufficient funds.' end)
    returning * into k;
    insert into public.card_charges (workspace_id, contact_id, kind, card_id, amount, status, error, run_on, by_user, created_at)
    values (ws, c.id, 'autopay', k.id, 45 + n * 20, case when n = 4 then 'failed' else 'succeeded' end, case when n = 4 then 'Your card has insufficient funds.' end,
            today - (n + 2), null, now() - (n + 2 || ' days')::interval);
    insert into public.collection_events (workspace_id, contact_id, kind, body, by_user, by_name, created_at)
    values (ws, c.id, 'autopay', 'Saved a card and turned on autopay', null, 'Stripe', now() - (20 + n * 9 || ' days')::interval);
  end loop;
end $$;

grant execute on function public.autopay_view(text), public.autopay_consent(text, text, text), public.autopay_stop(text),
  public.autopay_due(text, integer), public.autopay_result(text, uuid, text, text, text, text) to anon, authenticated;
revoke all on function public.card_charge_start(uuid, text, uuid, numeric, uuid, uuid), public.card_charge_update(uuid, text, text, text, text), public.demo_card_charge(uuid),
  public.saved_card_set(uuid, boolean, boolean), public.autopay_settings(uuid, boolean, numeric), public.reader_add(uuid, text, text, text, text, boolean),
  public.reader_remove(uuid), public.terminal_location_set(uuid, text) from public, anon;
grant execute on function public.card_charge_start(uuid, text, uuid, numeric, uuid, uuid), public.card_charge_update(uuid, text, text, text, text), public.demo_card_charge(uuid),
  public.saved_card_set(uuid, boolean, boolean), public.autopay_settings(uuid, boolean, numeric), public.reader_add(uuid, text, text, text, text, boolean),
  public.reader_remove(uuid), public.terminal_location_set(uuid, text) to authenticated;
