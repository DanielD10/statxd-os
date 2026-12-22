/* ═══════════════════════ gyms, studios and salons: a check-in kiosk, packages, gift cards ═══════════════════════
   A tablet by the door that members check themselves in on, by phone number or the code on their own
   page. Packages that pay for appointments (five massages, a monthly blowout club) as well as visits.
   And gift cards: sold at the desk or online, spent against any bill, and kept on the books as money
   owed until they're used.
*/

/* ─────────────── the kiosk ─────────────── */

create table public.kiosks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  label text not null default 'Front door' check (length(label) between 1 and 40),
  key_hash text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.kiosks enable row level security;
create policy kiosks_read on public.kiosks for select to authenticated using (app.has_role(workspace_id, '{owner,manager,front_desk}'));
revoke all on public.kiosks from anon, authenticated;
grant select (id, workspace_id, label, active, created_at, last_used_at) on public.kiosks to authenticated;
create trigger audit after insert or update or delete on public.kiosks for each row execute function app.audit();

create table app.kiosk_tries (kiosk_id uuid not null, at timestamptz not null default now(), hit boolean not null);
create index on app.kiosk_tries (kiosk_id, at);

-- A code on each member's own page, for the kiosk's camera.
alter table public.contacts add column checkin_code text unique check (checkin_code ~ '^[A-Z2-9]{10}$');

create or replace function app.code10() returns text
language sql volatile set search_path = '' as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + (get_byte(b, i) % 32), 1), '')
    from (select extensions.gen_random_bytes(10) b) x, generate_series(0, 9) i
$$;

-- A tablet set up for the door. The link is shown once; only its hash is kept.
create or replace function public.kiosk_add(p_ws uuid, p_label text)
returns text language plpgsql security definer set search_path = '' as $$
declare k text := app.new_token() || app.new_token();
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager sets up a kiosk'; end if;
  if (select count(*) from public.kiosks where workspace_id = p_ws and active) >= 10 then raise exception 'Ten kiosks is the most; turn one off first'; end if;
  insert into public.kiosks (workspace_id, label, key_hash) values (p_ws, coalesce(nullif(left(trim(p_label), 40), ''), 'Front door'), encode(extensions.digest(k, 'sha256'), 'hex'));
  return k;
end $$;

create or replace function public.kiosk_off(p_kiosk uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare k public.kiosks;
begin
  select * into k from public.kiosks where id = p_kiosk;
  if k.id is null or not app.has_role(k.workspace_id, '{owner,manager}') then raise exception 'Not allowed'; end if;
  update public.kiosks set active = false where id = k.id;
end $$;

create or replace function app.kiosk_for(p_key text) returns public.kiosks
language plpgsql security definer set search_path = '' as $$
declare k public.kiosks;
begin
  if p_key is null or length(p_key) <> 48 then return null; end if;
  select * into k from public.kiosks where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex') and active;
  return k;
end $$;

-- What the tablet shows before anyone touches it.
create or replace function public.kiosk_view(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare k public.kiosks; w public.workspaces;
begin
  k := app.kiosk_for(p_key);
  if k.id is null then return null; end if;
  select * into w from public.workspaces where id = k.workspace_id;
  update public.kiosks set last_used_at = now() where id = k.id and (last_used_at is null or last_used_at < now() - interval '5 minutes');
  return jsonb_build_object('business', w.name, 'label', k.label, 'demo', w.is_demo, 'phone', w.phone,
    -- In the demo, a member's number to try.
    'sample', case when w.is_demo then (select c.phone from public.contacts c join public.memberships ms on ms.contact_id = c.id join public.membership_plans p on p.id = ms.plan_id
                                          where c.workspace_id = w.id and c.phone is not null and ms.status = 'active' and cardinality(p.service_ids) = 0
                                            and (ms.renews_on is null or ms.renews_on >= current_date) and coalesce(ms.visits_left, 1) > 0
                                            and (select count(*) from public.contacts c2 where c2.workspace_id = w.id and c2.phone = c.phone) = 1
                                          order by c.created_at limit 1) end);
end $$;

-- Checks someone in from the tablet: by their phone number (and, when a family shares one, which of
-- them), or by the code on their own page. Says only their first name and their plan, never more.
create or replace function public.kiosk_check_in(p_key text, p_phone text, p_code text, p_pick uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare k public.kiosks; ph text := app.phone10(p_phone); who uuid; n integer; misses integer; r jsonb; c public.contacts;
begin
  k := app.kiosk_for(p_key);
  if k.id is null then raise exception 'This tablet isn''t set up. Ask the front desk'; end if;
  select count(*) filter (where not hit), count(*) into misses, n from app.kiosk_tries where kiosk_id = k.id and at > now() - interval '10 minutes';
  if misses >= 15 or n >= 120 then return jsonb_build_object('ok', false, 'reason', 'Too many tries. The front desk can check you in.'); end if;
  if nullif(trim(coalesce(p_code, '')), '') is not null then
    select id into who from public.contacts where workspace_id = k.workspace_id and checkin_code = upper(trim(p_code)) and not archived;
  elsif ph is not null then
    select count(*) into n from public.contacts where workspace_id = k.workspace_id and phone = ph and not archived;
    if n > 1 and p_pick is null then
      insert into app.kiosk_tries (kiosk_id, hit) values (k.id, true);
      return jsonb_build_object('ok', false, 'pick', (select jsonb_agg(jsonb_build_object('id', c2.id, 'name', c2.first_name || ' ' || left(c2.last_name, 1) || '.') order by c2.first_name)
                                                        from public.contacts c2 where c2.workspace_id = k.workspace_id and c2.phone = ph and not c2.archived));
    end if;
    select id into who from public.contacts where workspace_id = k.workspace_id and phone = ph and not archived and (p_pick is null or id = p_pick) order by created_at limit 1;
  end if;
  insert into app.kiosk_tries (kiosk_id, hit) values (k.id, who is not null);
  delete from app.kiosk_tries where at < now() - interval '1 day';
  if who is null then return jsonb_build_object('ok', false, 'reason', 'We couldn''t find you. Check the number, or see the front desk.'); end if;
  select * into c from public.contacts where id = who;
  r := app.check_in_core(who, null);
  return r || jsonb_build_object('first_name', c.first_name);
end $$;

-- The member's own code for the kiosk's camera, made the first time their page shows it.
create or replace function public.portal_checkin_code(p_token text, p_session text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare g jsonb; c public.contacts; w public.workspaces;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not (g ? 'contact') then return null; end if;
  select * into c from public.contacts where id = (g ->> 'contact')::uuid;
  select * into w from public.workspaces where id = c.workspace_id;
  if w.industry <> 'wellness' then return null; end if;
  if c.checkin_code is null then
    loop
      begin
        update public.contacts set checkin_code = app.code10() where id = c.id returning checkin_code into c.checkin_code;
        exit;
      exception when unique_violation then
        -- Ten random letters matched someone else's: try again.
      end;
    end loop;
  end if;
  return c.checkin_code;
end $$;
grant execute on function public.portal_checkin_code(text, text) to anon, authenticated;

/* ─────────────── packages ─────────────── */

-- A plan can pay for appointments: these services are covered while it's active (and, for a pack,
-- while visits are left). Without services it's for visits through the door, as before.
alter table public.membership_plans add column service_ids uuid[] not null default '{}';
alter table public.appointments add column membership_id uuid references public.memberships (id) on delete set null;

-- Check-in, shared by the desk and the kiosk. Plans that only cover appointments don't open the door.
create or replace function app.check_in_core(p_contact uuid, p_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts; m record; today date;
begin
  select * into c from public.contacts where id = p_contact;
  select (now() at time zone w.timezone)::date into today from public.workspaces w where w.id = c.workspace_id;
  select ms.*, p.name as plan, p.period into m
    from public.memberships ms join public.membership_plans p on p.id = ms.plan_id
   where ms.contact_id = p_contact and ms.status = 'active' and cardinality(p.service_ids) = 0
   order by (ms.renews_on is null or ms.renews_on >= today) desc, ms.started_on desc limit 1;
  if m.id is null then
    return jsonb_build_object('ok', false, 'reason', 'No active membership. See the front desk for a plan or a drop-in.');
  end if;
  if m.renews_on is not null and m.renews_on < today then
    return jsonb_build_object('ok', false, 'reason', 'Membership lapsed on ' || to_char(m.renews_on, 'Mon DD') || '. Renew to check in.');
  end if;
  if m.visits_left is not null and m.visits_left <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'No visits left on the ' || m.plan || '.');
  end if;
  if exists (select 1 from public.check_ins where contact_id = p_contact and at > now() - interval '2 hours') then
    return jsonb_build_object('ok', false, 'reason', 'Already checked in within the last two hours.');
  end if;
  if m.visits_left is not null then update public.memberships set visits_left = visits_left - 1 where id = m.id; end if;
  insert into public.check_ins (workspace_id, contact_id, membership_id, by_user) values (c.workspace_id, p_contact, m.id, p_by);
  return jsonb_build_object('ok', true, 'plan', m.plan, 'visits_left', case when m.visits_left is null then null else m.visits_left - 1 end);
end $$;

create or replace function public.check_in(p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null or not app.is_member(c.workspace_id) then raise exception 'Not allowed'; end if;
  return app.check_in_core(p_contact, auth.uid());
end $$;

-- Finishing an appointment a package covers: a visit comes off the package and there's no bill.
create or replace function public.complete_appointment(p_appt uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare a public.appointments; inv uuid; svc public.services; w public.workspaces; pol public.insurance_policies; disc numeric; m record; today date;
begin
  select * into a from public.appointments where id = p_appt for update;
  if a.id is null or not app.is_member(a.workspace_id) then raise exception 'Not allowed'; end if;
  if a.invoice_id is not null then return a.invoice_id; end if;
  if a.status = 'completed' then return null; end if;
  select * into svc from public.services where id = a.service_id;
  select * into w from public.workspaces where id = a.workspace_id;
  today := (now() at time zone w.timezone)::date;
  if w.industry <> 'clinic' and a.contact_id is not null and a.service_id is not null then
    select ms.id, ms.visits_left into m
      from public.memberships ms join public.membership_plans p on p.id = ms.plan_id
     where ms.contact_id = a.contact_id and ms.status = 'active' and a.service_id = any (p.service_ids)
       and (ms.renews_on is null or ms.renews_on >= today) and (ms.visits_left is null or ms.visits_left > 0)
     -- A pack's visits go first; an unlimited plan covers the rest.
     order by (ms.visits_left is not null) desc, ms.started_on limit 1;
    if m.id is not null then
      if m.visits_left is not null then update public.memberships set visits_left = visits_left - 1 where id = m.id; end if;
      update public.appointments set status = 'completed', membership_id = m.id where id = p_appt;
      return null;
    end if;
  end if;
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

/* ─────────────── gift cards ─────────────── */

alter table public.payments drop constraint payments_method_check;
alter table public.payments add constraint payments_method_check check (method in ('card', 'cash', 'check', 'insurance', 'other', 'write_off', 'gift_card'));
alter table public.invoice_lines drop constraint invoice_lines_kind_check;
alter table public.invoice_lines add constraint invoice_lines_kind_check check (kind in ('service', 'item', 'labor', 'material', 'fee', 'membership', 'gift_card'));
alter table public.outbox drop constraint outbox_kind_check;
alter table public.outbox add constraint outbox_kind_check check (kind in ('confirm', 'moved', 'reminder', 'soon', 'no_show', 'waitlist', 'reply', 'dunning', 'promise', 'plan', 'form', 'autopay', 'gift'));

create table public.gift_cards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  code text not null check (code ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$'),
  amount numeric(10, 2) not null check (amount between 5 and 2000),
  balance numeric(10, 2) not null default 0 check (balance >= 0),
  -- Pending until the sale is paid; used up; or called off before it was.
  status text not null default 'pending' check (status in ('pending', 'active', 'used', 'void')),
  invoice_id uuid references public.invoices (id) on delete set null,
  buyer_id uuid references public.contacts (id) on delete set null,
  to_name text not null default '' check (length(to_name) <= 80),
  message text not null default '' check (length(message) <= 300),
  online boolean not null default false,
  buy_key text,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  unique (workspace_id, code)
);
create index on public.gift_cards (workspace_id, created_at desc);
create index on public.gift_cards (invoice_id);

create table public.gift_card_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  card_id uuid not null references public.gift_cards (id) on delete cascade,
  kind text not null check (kind in ('sold', 'activated', 'spent', 'voided')),
  amount numeric(10, 2) not null default 0,
  invoice_id uuid references public.invoices (id) on delete set null,
  at timestamptz not null default now(),
  by_name text not null default ''
);
create index on public.gift_card_events (card_id, at);

alter table public.gift_cards enable row level security;
alter table public.gift_card_events enable row level security;
create policy gift_cards_read on public.gift_cards for select to authenticated using (app.has_role(workspace_id, '{owner,manager,front_desk,billing}'));
create policy gift_card_events_read on public.gift_card_events for select to authenticated using (app.has_role(workspace_id, '{owner,manager,front_desk,billing}'));
revoke all on public.gift_cards, public.gift_card_events from anon, authenticated;
grant select (id, workspace_id, code, amount, balance, status, invoice_id, buyer_id, to_name, message, online, created_at, activated_at) on public.gift_cards to authenticated;
grant select on public.gift_card_events to authenticated;
create trigger audit after insert or update or delete on public.gift_cards for each row execute function app.audit();

create or replace function app.gift_code() returns text
language sql volatile set search_path = '' as $$
  select substr(c, 1, 4) || '-' || substr(c, 5, 4) || '-' || substr(c, 9, 4)
    from (select app.code10() || substr(app.code10(), 1, 2) c) x
$$;

-- The books keep sold, unspent gift cards as money owed to the people holding them.
create or replace function app.gift_acct(p_ws uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := app.acct(p_ws, 'gift_cards');
begin
  if v_id is null then
    insert into public.ledger_accounts (workspace_id, code, name, type, detail, system_key, description)
    values (p_ws, case when exists (select 1 from public.ledger_accounts where workspace_id = p_ws and code = '2400') then '2410' else '2400' end,
            'Gift cards outstanding', 'liability', 'other_liability', 'gift_cards', 'Gift cards sold and not yet spent.')
    returning id into v_id;
  end if;
  return v_id;
end $$;

-- A card and the sale that pays for it. Gift cards aren't taxed when they're sold; what they buy is.
create or replace function app.gift_card_new(p_ws uuid, p_amount numeric, p_buyer uuid, p_to text, p_message text, p_online boolean)
returns public.gift_cards language plpgsql security definer set search_path = '' as $$
declare g public.gift_cards; inv uuid; v_code text;
begin
  if p_amount is null or p_amount < 5 or p_amount > 2000 then raise exception 'A gift card is from $5 to $2,000'; end if;
  insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, due_on, notes)
  values (p_ws, 'sale', p_buyer, 'open', 0, current_date, 'Gift card') returning id into inv;
  loop
    v_code := app.gift_code();
    exit when not exists (select 1 from public.gift_cards x where x.workspace_id = p_ws and x.code = v_code);
  end loop;
  insert into public.gift_cards (workspace_id, code, amount, invoice_id, buyer_id, to_name, message, online, buy_key)
  values (p_ws, v_code, round(p_amount, 2), inv, p_buyer, left(trim(coalesce(p_to, '')), 80), left(trim(coalesce(p_message, '')), 300), p_online,
          case when p_online then app.new_token() end)
  returning * into g;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable)
  values (p_ws, inv, 'gift_card', 'Gift card ' || v_code || coalesce(', for ' || nullif(g.to_name, ''), ''), 1, g.amount, false);
  insert into public.gift_card_events (workspace_id, card_id, kind, amount, invoice_id, by_name)
  values (p_ws, g.id, 'sold', g.amount, inv, case when p_online then 'Online' else coalesce(app.my_name(p_ws), '') end);
  return g;
end $$;

create or replace function public.gift_card_sell(p_ws uuid, p_amount numeric, p_buyer uuid, p_to text, p_message text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.gift_cards;
begin
  if not app.has_role(p_ws, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  if p_buyer is not null and not exists (select 1 from public.contacts where id = p_buyer and workspace_id = p_ws) then raise exception 'That person isn''t in this business'; end if;
  g := app.gift_card_new(p_ws, p_amount, p_buyer, p_to, p_message, false);
  return jsonb_build_object('id', g.id, 'code', g.code, 'invoice_id', g.invoice_id);
end $$;

-- When the sale is paid, the card can be spent. A text goes to the buyer with the code.
create or replace function app.gift_activate() returns trigger
language plpgsql security definer set search_path = '' as $$
declare g public.gift_cards; w public.workspaces; c public.contacts; t public.auto_texts;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    for g in select * from public.gift_cards where invoice_id = new.id and status = 'pending' loop
      update public.gift_cards set status = 'active', balance = amount, activated_at = now() where id = g.id;
      insert into public.gift_card_events (workspace_id, card_id, kind, amount, invoice_id) values (g.workspace_id, g.id, 'activated', g.amount, new.id);
      select * into w from public.workspaces where id = g.workspace_id;
      select * into c from public.contacts where id = g.buyer_id;
      if c.id is not null and c.phone is not null and not c.sms_opt_out then
        t := app.texts_for(w.id);
        perform app.enqueue(w.id, c.id, null, 'gift',
          w.name || ': ' || case when c.lang = 'es' then 'su tarjeta de regalo de ' || app.money_text(g.amount) || coalesce(' para ' || nullif(g.to_name, ''), '') || ' está lista. Código: ' || g.code || '.'
                                 else 'your ' || app.money_text(g.amount) || ' gift card' || coalesce(' for ' || nullif(g.to_name, ''), '') || ' is ready. Code: ' || g.code || '.' end,
          app.send_time(now(), w.timezone, t.quiet_start, t.quiet_end), 'gift:' || g.id);
      end if;
    end loop;
  elsif new.status = 'void' and old.status is distinct from 'void' then
    update public.gift_cards set status = 'void', balance = 0 where invoice_id = new.id and status = 'pending';
  end if;
  return null;
end $$;
create trigger gift_activate after update of status on public.invoices for each row execute function app.gift_activate();

-- A gift card pays only through its code: never as a payment typed in by hand.
create or replace function app.gift_payment_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.method = 'gift_card' and app.from_api() and current_setting('app.gift_spend', true) is distinct from 'on' then
    raise exception 'Gift cards are spent from the bill, with their code';
  end if;
  return new;
end $$;
create trigger gift_payment_guard before insert on public.payments for each row execute function app.gift_payment_guard();

create or replace function public.gift_card_find(p_ws uuid, p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare g public.gift_cards;
begin
  if not app.has_role(p_ws, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  -- Typed any way: with or without the dashes, in any case.
  select * into g from public.gift_cards x where x.workspace_id = p_ws
     and replace(x.code, '-', '') = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if g.id is null then return null; end if;
  return jsonb_build_object('id', g.id, 'code', g.code, 'amount', g.amount, 'balance', g.balance, 'status', g.status, 'to_name', g.to_name);
end $$;

-- Spending a card on a bill: as much of the bill as the card covers, recorded as a payment.
create or replace function public.gift_card_spend(p_invoice uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.invoices; g public.gift_cards; f jsonb; amt numeric;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if i.id is null or not app.has_role(i.workspace_id, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  if i.kind not in ('invoice', 'sale') or i.status <> 'open' or i.total - i.paid <= 0 then raise exception 'That bill has nothing to pay'; end if;
  if exists (select 1 from public.invoice_lines where invoice_id = i.id and kind = 'gift_card') then raise exception 'A gift card can''t buy another gift card'; end if;
  f := public.gift_card_find(i.workspace_id, p_code);
  if f is null then raise exception 'No gift card with that code'; end if;
  select * into g from public.gift_cards where id = (f ->> 'id')::uuid for update;
  if g.status = 'pending' then raise exception 'That gift card isn''t paid for yet'; end if;
  if g.status = 'void' then raise exception 'That gift card was called off'; end if;
  if g.balance <= 0 then raise exception 'That gift card is used up'; end if;
  amt := least(g.balance, i.total - i.paid);
  perform set_config('app.gift_spend', 'on', true);
  insert into public.payments (workspace_id, invoice_id, amount, method, note) values (i.workspace_id, i.id, amt, 'gift_card', 'Gift card ' || g.code);
  perform set_config('app.gift_spend', 'off', true);
  update public.gift_cards set balance = balance - amt, status = case when balance - amt <= 0 then 'used' else 'active' end where id = g.id;
  insert into public.gift_card_events (workspace_id, card_id, kind, amount, invoice_id, by_name) values (g.workspace_id, g.id, 'spent', amt, i.id, coalesce(app.my_name(i.workspace_id), ''));
  return jsonb_build_object('applied', amt, 'left', g.balance - amt, 'code', g.code);
end $$;

-- A card that was never paid for can be called off, with its sale.
create or replace function public.gift_card_void(p_card uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare g public.gift_cards;
begin
  select * into g from public.gift_cards where id = p_card;
  if g.id is null or not app.has_role(g.workspace_id, '{owner,manager}') then raise exception 'Only an owner or manager calls off a gift card'; end if;
  if g.status <> 'pending' then raise exception 'Only a gift card that wasn''t paid for can be called off'; end if;
  update public.invoices set status = 'void' where id = g.invoice_id and status = 'open' and paid = 0;
  update public.gift_cards set status = 'void', balance = 0 where id = g.id;
  insert into public.gift_card_events (workspace_id, card_id, kind, by_name) values (g.workspace_id, g.id, 'voided', coalesce(app.my_name(g.workspace_id), ''));
end $$;

-- Online: the buyer fills in the page; the card waits for their card payment through Stripe.
create or replace function public.gift_card_buy(p_slug text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; who uuid; g public.gift_cards; ps public.payment_settings; n integer;
begin
  w := app.storefront_ws(p_slug);
  if w.id is null or w.industry not in ('wellness', 'salon', 'restaurant') then raise exception 'This business doesn''t sell gift cards online'; end if;
  select * into ps from public.payment_settings where workspace_id = w.id;
  if not w.is_demo and not coalesce(ps.charges_enabled, false) then raise exception 'This business doesn''t take payments online yet. Please call'; end if;
  perform app.front_checks(w, p_data, 'order');
  select count(*) into n from public.gift_cards where workspace_id = w.id and online and created_at > now() - interval '1 hour';
  if n >= 30 then raise exception 'We''re swamped online right now. Please call us'; end if;
  who := app.front_contact(w, p_data || jsonb_build_object('last_name', coalesce(p_data ->> 'last_name', '')));
  g := app.gift_card_new(w.id, nullif(p_data ->> 'amount', '')::numeric, who, p_data ->> 'to_name', p_data ->> 'message', true);
  return jsonb_build_object('card', g.id, 'key', g.buy_key, 'amount', g.amount, 'workspace_id', w.id, 'business', w.name, 'demo', w.is_demo,
                            'stripe_account', case when ps.charges_enabled then ps.stripe_account end);
end $$;

-- What the buyer sees after paying: the code, once it's paid.
create or replace function public.gift_card_bought(p_card uuid, p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.gift_cards; w public.workspaces;
begin
  select * into g from public.gift_cards where id = p_card and buy_key = p_key and online;
  if g.id is null or p_key is null then return null; end if;
  select * into w from public.workspaces where id = g.workspace_id;
  return jsonb_build_object('business', w.name, 'amount', g.amount, 'to_name', g.to_name, 'status', g.status, 'demo', w.is_demo,
                            'code', case when g.status in ('active', 'used') then g.code end, 'balance', g.balance);
end $$;

-- In the demo there's no card to charge: the sale is paid as if it went through.
create or replace function public.gift_card_demo_pay(p_card uuid, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare g public.gift_cards; w public.workspaces;
begin
  select * into g from public.gift_cards where id = p_card and buy_key = p_key and online and status = 'pending';
  if g.id is null then return; end if;
  select * into w from public.workspaces where id = g.workspace_id;
  if not w.is_demo then raise exception 'Only in the demo'; end if;
  perform set_config('app.online_payment', 'on', true);
  insert into public.payments (workspace_id, invoice_id, amount, method, ref, note) values (g.workspace_id, g.invoice_id, g.amount, 'card', 'demo:' || g.id, 'Paid online (demo)');
  perform set_config('app.online_payment', 'off', true);
end $$;

-- Stripe's word that an online gift card was paid: the payment lands on that card's sale.
create or replace function app.stripe_gift(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; ws uuid; g public.gift_cards; v_ref text; v_amount numeric;
begin
  ws := (obj -> 'metadata' ->> 'workspace_id')::uuid;
  select * into g from public.gift_cards where id = (obj -> 'metadata' ->> 'gift_card')::uuid and workspace_id = ws and buy_key = obj -> 'metadata' ->> 'key';
  if g.id is null then raise exception 'Not one of ours'; end if;
  if not app.stripe_account_ok(ws, ev) then raise exception 'Wrong account'; end if;
  if obj ->> 'payment_status' <> 'paid' then return 'waiting'; end if;
  v_ref := left(obj ->> 'id', 100);
  if exists (select 1 from public.payments p where p.workspace_id = ws and p.ref like v_ref || '%') then return 'duplicate'; end if;
  v_amount := round((obj ->> 'amount_total')::numeric / 100, 2);
  if v_amount <> g.amount then raise exception 'The amount doesn''t match the card'; end if;
  perform set_config('app.online_payment', 'on', true);
  insert into public.payments (workspace_id, invoice_id, amount, method, ref, note) values (ws, g.invoice_id, v_amount, 'card', v_ref || ':gift', 'Paid online');
  perform set_config('app.online_payment', 'off', true);
  return 'recorded';
end $$;

-- A completed Checkout: an online gift card, or a payment through someone's pay link.
create or replace function app.stripe_checkout(ev jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare obj jsonb := ev -> 'data' -> 'object'; ws uuid; who uuid; tok text; v_ref text; v_amount numeric;
begin
  if obj ->> 'mode' = 'setup' then return 'ignored'; end if;
  if coalesce(obj -> 'metadata' ->> 'gift_card', '') <> '' then return app.stripe_gift(ev); end if;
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

-- The books: a gift card sold is owed, not earned; spending one pays the bill from what's owed.
create or replace function app.post_invoice(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare i public.invoices; lines jsonb; inc numeric; income uuid;
begin
  select * into i from public.invoices where id = p_id;
  if i.id is null or i.kind not in ('invoice', 'sale') or i.status in ('draft', 'void') or i.total = 0 then
    perform app.post(p_ws, 'invoice', p_id, null, coalesce(i.issued_on, current_date), '', '[]');
    return;
  end if;
  income := case when i.opening then app.acct(p_ws, 'opening') else app.acct(p_ws, 'income_service') end;
  select coalesce(jsonb_agg(jsonb_build_object('account', g.a, 'credit', g.amt)), '[]'), coalesce(sum(g.amt), 0) into lines, inc
    from (select case when i.opening then income
                      when l.kind = 'gift_card' then app.gift_acct(p_ws)
                      else coalesce(app.acct(p_ws, case l.kind when 'item' then 'income_product' when 'material' then 'income_materials'
                                                               when 'fee' then 'income_fees' when 'membership' then 'income_membership' else 'income_service' end), income) end a,
                 round(sum(l.qty * l.unit_price), 2) amt
            from public.invoice_lines l where l.invoice_id = i.id group by 1) g;
  lines := lines || jsonb_build_array(
    jsonb_build_object('account', app.acct(p_ws, 'ar'), 'debit', i.total, 'contact', i.contact_id),
    jsonb_build_object('account', app.acct(p_ws, 'sales_tax'), 'credit', i.tax),
    jsonb_build_object('account', income, 'credit', i.total - i.tax - inc));
  perform app.post(p_ws, 'invoice', p_id, null, i.issued_on,
                   case when i.opening then 'Balance brought over, ' else case when i.kind = 'sale' then 'Sale ' else 'Invoice ' end || i.number || ', ' end || app.person(i.contact_id), lines);
end $$;

create or replace function app.post_payment(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.payments; i public.invoices;
begin
  select * into p from public.payments where id = p_id;
  if p.id is null then perform app.post(p_ws, 'payment', p_id, null, current_date, '', '[]'); return; end if;
  select * into i from public.invoices where id = p.invoice_id;
  perform app.post(p_ws, 'payment', p_id, null, app.day_of(p_ws, p.received_at),
    case p.method when 'write_off' then 'Written off, invoice ' when 'gift_card' then 'Gift card on invoice ' else 'Payment on invoice ' end
      || coalesce(i.number::text, '') || ', ' || app.person(i.contact_id),
    jsonb_build_array(
      jsonb_build_object('account', case p.method when 'gift_card' then app.gift_acct(p_ws)
                                     else app.acct(p_ws, case p.method when 'card' then 'card_clearing' when 'cash' then 'cash' when 'insurance' then 'checking'
                                                                       when 'write_off' then 'bad_debt' else 'undeposited' end) end, 'debit', p.amount),
      jsonb_build_object('account', app.acct(p_ws, 'ar'), 'credit', p.amount, 'contact', i.contact_id)));
end $$;

revoke all on function public.kiosk_add(uuid, text), public.kiosk_off(uuid), public.gift_card_sell(uuid, numeric, uuid, text, text), public.gift_card_find(uuid, text),
  public.gift_card_spend(uuid, text), public.gift_card_void(uuid) from public, anon;
grant execute on function public.kiosk_add(uuid, text), public.kiosk_off(uuid), public.gift_card_sell(uuid, numeric, uuid, text, text), public.gift_card_find(uuid, text),
  public.gift_card_spend(uuid, text), public.gift_card_void(uuid) to authenticated;
grant execute on function public.kiosk_view(text), public.kiosk_check_in(text, text, text, uuid), public.gift_card_buy(text, jsonb), public.gift_card_bought(uuid, text),
  public.gift_card_demo_pay(uuid, text) to anon, authenticated;

/* ─────────────── the demo ─────────────── */

create or replace function app.seed_desk(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; massage uuid[]; pack uuid; club uuid; people uuid[]; g public.gift_cards; i integer := 0; p uuid; inv uuid;
begin
  select * into w from public.workspaces where id = ws;
  select coalesce(array_agg(id order by created_at), '{}') into people from public.contacts where workspace_id = ws and not archived;
  if w.industry = 'wellness' then
    select coalesce(array_agg(id), '{}') into massage from public.services where workspace_id = ws and name ilike 'massage%';
    update public.membership_plans set service_ids = massage where workspace_id = ws and name = 'Massage club';
    insert into public.membership_plans (workspace_id, name, price, period, visits, service_ids) values (ws, '5 massages, 60 min', 375, 'pack', 5,
      (select coalesce(array_agg(id), '{}') from public.services where workspace_id = ws and name = 'Massage, 60 min'))
    returning id into pack;
    foreach p in array people[1:4] loop
      i := i + 1;
      insert into public.memberships (workspace_id, contact_id, plan_id, status, started_on, visits_left) values (ws, p, pack, 'active', current_date - i * 9, 5 - i);
    end loop;
  end if;
  -- Gift cards: one half spent, one used up, one bought online this morning, one at the desk waiting to be paid.
  if w.industry in ('wellness', 'salon', 'restaurant') and cardinality(people) >= 8 then
    g := app.gift_card_new(ws, 100, people[5], 'Sofia', 'Happy birthday! Treat yourself.', false);
    insert into public.payments (workspace_id, invoice_id, amount, method, received_at) values (ws, g.invoice_id, 100, 'card', now() - interval '20 days');
    insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, due_on) values (ws, 'sale', people[6], 'open', 0, current_date - 6) returning id into inv;
    insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values (ws, inv, 'service', case w.industry when 'restaurant' then 'Dinner for two' else 'Massage, 60 min' end, 1, 55);
    insert into public.payments (workspace_id, invoice_id, amount, method, note, received_at) values (ws, inv, 55, 'gift_card', 'Gift card ' || g.code, now() - interval '6 days');
    update public.gift_cards set balance = 45 where id = g.id;
    insert into public.gift_card_events (workspace_id, card_id, kind, amount, invoice_id, at, by_name) values (ws, g.id, 'spent', 55, inv, now() - interval '6 days', 'Front desk');
    g := app.gift_card_new(ws, 50, people[7], 'Dad', '', false);
    insert into public.payments (workspace_id, invoice_id, amount, method, received_at) values (ws, g.invoice_id, 50, 'cash', now() - interval '40 days');
    insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, due_on) values (ws, 'sale', people[8], 'open', 0, current_date - 30) returning id into inv;
    insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values (ws, inv, 'service', case w.industry when 'restaurant' then 'Lunch' else 'Personal training' end, 1, 50);
    insert into public.payments (workspace_id, invoice_id, amount, method, note, received_at) values (ws, inv, 50, 'gift_card', 'Gift card ' || g.code, now() - interval '30 days');
    update public.gift_cards set balance = 0, status = 'used' where id = g.id;
    g := app.gift_card_new(ws, 75, people[2], 'Elena', 'Merry Christmas!', true);
    insert into public.payments (workspace_id, invoice_id, amount, method, received_at) values (ws, g.invoice_id, 75, 'card', now() - interval '3 hours');
    g := app.gift_card_new(ws, 25, people[3], '', '', false);
  end if;
end $$;
