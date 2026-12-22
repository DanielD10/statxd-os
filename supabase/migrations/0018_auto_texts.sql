-- StatXD OS — texts that go out on their own: a confirmation when someone
-- books, a reminder the day before and a couple of hours before, "we missed
-- you" after a no-show, an opening for whoever's on the waitlist, and the
-- collections reminders with each person's pay link. Everything waits in one
-- outbox, where the team can see it and cancel it before it goes. Replies
-- work too: C confirms, R asks for a new time, STOP stops texts.

alter table public.appointments add column confirmed_at timestamptz;

create table public.auto_texts (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  confirm_on boolean not null default true,
  day_before_on boolean not null default true,
  -- Minutes after midnight, local time.
  day_before_at smallint not null default 600 check (day_before_at between 480 and 1200),
  hours_before smallint not null default 2 check (hours_before between 0 and 12),
  no_show_on boolean not null default true,
  waitlist_on boolean not null default true,
  quiet_start smallint not null default 1200 check (quiet_start between 0 and 1439),
  quiet_end smallint not null default 480 check (quiet_end between 0 and 1439),
  updated_at timestamptz not null default now()
);

create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  appointment_id uuid references public.appointments (id) on delete cascade,
  kind text not null check (kind in ('confirm', 'moved', 'reminder', 'soon', 'no_show', 'waitlist', 'reply', 'dunning', 'promise', 'plan')),
  channel text not null default 'sms' check (channel in ('sms', 'email')),
  body text not null check (length(body) between 1 and 1600),
  -- A pay link to put where the body says {link}.
  link_token text,
  send_after timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'logged', 'held', 'failed', 'cancelled', 'skipped')),
  note text not null default '' check (length(note) <= 300),
  dedupe text not null,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, dedupe)
);
create index outbox_due on public.outbox (send_after) where status in ('queued', 'held');
create index on public.outbox (workspace_id, send_after desc);

create table public.waitlist (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  service_id uuid references public.services (id) on delete set null,
  from_on date not null,
  to_on date not null check (to_on >= from_on),
  note text not null default '' check (length(note) <= 300),
  status text not null default 'waiting' check (status in ('waiting', 'offered', 'booked', 'removed')),
  offered_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.waitlist (workspace_id, status, from_on);

-- The key the sender uses to collect what's due and report back. Kept as a hash.
create table app.cron_keys (
  id boolean primary key default true check (id),
  key_hash text not null,
  created_at timestamptz not null default now()
);

alter table public.auto_texts enable row level security;
alter table public.outbox enable row level security;
alter table public.waitlist enable row level security;
create policy auto_texts_read on public.auto_texts for select to authenticated using (app.is_member(workspace_id));
create policy auto_texts_add on public.auto_texts for insert to authenticated with check (app.has_role(workspace_id, '{owner,manager}'));
create policy auto_texts_edit on public.auto_texts for update to authenticated using (app.has_role(workspace_id, '{owner,manager}')) with check (app.has_role(workspace_id, '{owner,manager}'));
create policy outbox_read on public.outbox for select to authenticated using (app.is_member(workspace_id));
revoke insert, update, delete on public.outbox from anon, authenticated;
create policy waitlist_read on public.waitlist for select to authenticated using (app.is_member(workspace_id));
create policy waitlist_add on public.waitlist for insert to authenticated with check (app.is_member(workspace_id));
create policy waitlist_edit on public.waitlist for update to authenticated using (app.is_member(workspace_id)) with check (app.is_member(workspace_id));
create policy waitlist_delete on public.waitlist for delete to authenticated using (app.has_role(workspace_id, '{owner,manager}'));
create trigger audit after insert or update or delete on public.auto_texts for each row execute function app.audit();
create trigger audit after insert or update or delete on public.waitlist for each row execute function app.audit();

/* ═══════════════════════ words and times ═══════════════════════ */

-- "Tue, Dec 23 at 3:00 PM", or "mar 23 de dic a las 3:00 PM".
create or replace function app.when_text(p_at timestamptz, p_tz text, p_lang text)
returns text language sql immutable set search_path = '' as $$
  select case when p_lang = 'es' then
      (array['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'])[extract(dow from p_at at time zone p_tz)::integer + 1] || ' '
      || extract(day from p_at at time zone p_tz)::integer || ' de '
      || (array['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'])[extract(month from p_at at time zone p_tz)::integer]
      || ' a las ' || to_char(p_at at time zone p_tz, 'FMHH12:MI AM')
    else to_char(p_at at time zone p_tz, 'FMDy, FMMon FMDD "at" FMHH12:MI AM') end
$$;

create or replace function app.phone_text(p text)
returns text language sql immutable set search_path = '' as $$
  select case when p ~ '^[0-9]{10}$' then '(' || substr(p, 1, 3) || ') ' || substr(p, 4, 3) || '-' || substr(p, 7) else coalesce(p, '') end
$$;

create or replace function app.money_text(p numeric)
returns text language sql immutable set search_path = '' as $$
  select to_char(p, 'FM$999,999,990.00')
$$;

-- The next moment a text may go: not inside quiet hours (local time).
create or replace function app.send_time(p_at timestamptz, p_tz text, p_quiet_start smallint, p_quiet_end smallint)
returns timestamptz language plpgsql immutable set search_path = '' as $$
declare loc timestamp := p_at at time zone p_tz; m integer := extract(hour from loc)::integer * 60 + extract(minute from loc)::integer;
begin
  if p_quiet_start = p_quiet_end then return p_at; end if;
  if p_quiet_start > p_quiet_end then
    if m >= p_quiet_start then return ((loc::date + 1)::timestamp + make_interval(mins => p_quiet_end)) at time zone p_tz; end if;
    if m < p_quiet_end then return (loc::date::timestamp + make_interval(mins => p_quiet_end)) at time zone p_tz; end if;
  elsif m >= p_quiet_start and m < p_quiet_end then
    return (loc::date::timestamp + make_interval(mins => p_quiet_end)) at time zone p_tz;
  end if;
  return p_at;
end $$;

create or replace function app.texts_for(p_ws uuid)
returns public.auto_texts language sql stable security definer set search_path = '' as $$
  select coalesce((select t from public.auto_texts t where t.workspace_id = p_ws), row(p_ws, true, true, 600::smallint, 2::smallint, true, true, 1200::smallint, 480::smallint, now())::public.auto_texts)
$$;

create or replace function app.enqueue(p_ws uuid, p_contact uuid, p_appt uuid, p_kind text, p_body text, p_at timestamptz, p_dedupe text, p_token text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.outbox (workspace_id, contact_id, appointment_id, kind, body, send_after, dedupe, link_token)
  values (p_ws, p_contact, p_appt, p_kind, left(p_body, 1600), p_at, p_dedupe, p_token)
  on conflict (workspace_id, dedupe) do nothing
$$;

/* ═══════════════════════ appointments ═══════════════════════ */

-- What an appointment is, in a text: the service and who it's with. A clinic's never say what the visit is for.
create or replace function app.appt_what(a public.appointments, w public.workspaces, c public.contacts)
returns text language sql stable security definer set search_path = '' as $$
  select case when w.industry = 'clinic' then null
    else coalesce((select s.name from public.services s where s.id = a.service_id), nullif(a.title, ''))
         || coalesce(case when c.lang = 'es' then ' con ' else ' with ' end || split_part((select st.name from public.staff st where st.id = a.staff_id), ' ', 1), '') end
$$;

create or replace function app.appt_texts() returns trigger
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.contacts; t public.auto_texts; stamp text; at timestamptz; what text; dt text; es boolean; wl public.waitlist; book text;
begin
  -- Demos are built quietly; their texts are planned once at the end (seed_texts).
  if current_setting('app.seeding', true) = 'on' and current_setting('app.plan_texts', true) is distinct from 'on' then return null; end if;
  -- Bookings brought over from an old system were already confirmed there.
  if current_setting('app.importing', true) = 'on' then return null; end if;
  if tg_op = 'UPDATE' and new.starts_at = old.starts_at and new.status = old.status then return null; end if;
  select * into w from public.workspaces where id = new.workspace_id;
  t := app.texts_for(w.id);
  stamp := new.id::text || ':' || extract(epoch from new.starts_at)::bigint;

  -- Anything still waiting for the old time or a cancelled visit is called off.
  if tg_op = 'UPDATE' then
    update public.outbox set status = 'cancelled', note = 'The appointment changed'
     where appointment_id = new.id and status in ('queued', 'held') and kind in ('confirm', 'moved', 'reminder', 'soon')
       and (new.status <> 'booked' or dedupe not like '%' || stamp);
  end if;

  -- An opening: the first person waiting for it hears about it.
  if tg_op = 'UPDATE' and new.status = 'cancelled' and old.status = 'booked' and new.starts_at > now() + interval '2 hours' and t.waitlist_on then
    select * into wl from public.waitlist
     where workspace_id = w.id and status = 'waiting' and (service_id is null or service_id = new.service_id)
       and (new.starts_at at time zone w.timezone)::date between from_on and to_on
     order by created_at limit 1;
    if wl.id is not null then
      select * into c from public.contacts where id = wl.contact_id;
      if c.phone is not null and not c.sms_opt_out then
        book := '{book}';
        perform app.enqueue(w.id, c.id, null, 'waitlist',
          w.name || ': ' || case when c.lang = 'es' then 'se abrió un espacio el ' || app.when_text(new.starts_at, w.timezone, 'es') || '. Resérvelo aquí: ' || book || ' o llame al ' || app.phone_text(w.phone) || '.'
                                 else 'an opening came up ' || app.when_text(new.starts_at, w.timezone, 'en') || '. Book it here: ' || book || ' or call ' || app.phone_text(w.phone) || '.' end,
          app.send_time(now(), w.timezone, t.quiet_start, t.quiet_end), 'waitlist:' || wl.id || ':' || stamp);
        update public.waitlist set status = 'offered', offered_at = now() where id = wl.id;
      end if;
    end if;
  end if;

  if new.contact_id is null then return null; end if;
  select * into c from public.contacts where id = new.contact_id;
  if c.phone is null or c.sms_opt_out then return null; end if;
  es := c.lang = 'es';
  what := app.appt_what(new, w, c);
  dt := app.when_text(new.starts_at, w.timezone, c.lang);

  if new.status = 'no_show' and old.status is distinct from 'no_show' and t.no_show_on and new.starts_at > now() - interval '1 day' then
    perform app.enqueue(w.id, c.id, new.id, 'no_show',
      w.name || ': ' || case when es then 'lo extrañamos hoy. Responda o llame al ' || app.phone_text(w.phone) || ' para programar otra cita.'
                             else 'we missed you today. Reply or call ' || app.phone_text(w.phone) || ' to find a new time.' end,
      app.send_time(now() + interval '30 minutes', w.timezone, t.quiet_start, t.quiet_end), 'no_show:' || stamp);
    return null;
  end if;

  if new.status <> 'booked' or new.starts_at < now() + interval '30 minutes' then return null; end if;

  -- Booked, or moved to a new time.
  if t.confirm_on then
    at := app.send_time(now(), w.timezone, t.quiet_start, t.quiet_end);
    if at < new.starts_at - interval '1 hour' then
      if tg_op = 'UPDATE' and new.starts_at <> old.starts_at then
        perform app.enqueue(w.id, c.id, new.id, 'moved',
          w.name || ': ' || case when es then 'su cita' || coalesce(' de ' || what, '') || ' cambió al ' || dt || '. Responda C para confirmar o R para cambiarla.'
                                 else coalesce(what, 'your appointment') || ' moved to ' || dt || '. Reply C to confirm or R to reschedule.' end,
          at, 'moved:' || stamp);
      elsif tg_op = 'INSERT' or old.status <> 'booked' then
        perform app.enqueue(w.id, c.id, new.id, 'confirm',
          w.name || ': ' || case when es then 'su cita' || coalesce(' de ' || what, '') || ' quedó para el ' || dt || '. Responda C para confirmar o R para cambiarla. Responda STOP para no recibir textos.'
                                 else 'you''re booked' || coalesce(' for ' || what, '') || ' on ' || dt || '. Reply C to confirm or R to reschedule. Reply STOP to opt out.' end,
          at, 'confirm:' || stamp);
      end if;
    end if;
  end if;
  if t.day_before_on then
    at := (((new.starts_at at time zone w.timezone)::date - 1)::timestamp + make_interval(mins => t.day_before_at)) at time zone w.timezone;
    if at > now() + interval '10 minutes' then
      perform app.enqueue(w.id, c.id, new.id, 'reminder',
        w.name || ': ' || case when es then 'le recordamos su cita' || coalesce(' de ' || what, '') || ' el ' || dt || '. Responda C para confirmar o R para cambiarla.'
                               else 'a reminder of ' || coalesce(what || ' on ', 'your appointment on ') || dt || '. Reply C to confirm or R to reschedule.' end,
        at, 'reminder:' || stamp);
    end if;
  end if;
  if t.hours_before > 0 then
    at := new.starts_at - make_interval(hours => t.hours_before);
    -- Too early in the morning is skipped, not moved: a reminder after the visit is no use.
    if at > now() + interval '10 minutes' and app.send_time(at, w.timezone, t.quiet_start, t.quiet_end) = at then
      perform app.enqueue(w.id, c.id, new.id, 'soon',
        w.name || ': ' || case when es then 'lo esperamos a las ' || to_char(new.starts_at at time zone w.timezone, 'FMHH12:MI AM') || '. ¿Necesita cambiarla? Llame al ' || app.phone_text(w.phone) || '.'
                               else 'see you at ' || to_char(new.starts_at at time zone w.timezone, 'FMHH12:MI AM') || ' today. Running late or need to change? Call ' || app.phone_text(w.phone) || '.' end,
        at, 'soon:' || stamp);
    end if;
  end if;
  return null;
end $$;
create trigger appt_texts after insert or update on public.appointments for each row execute function app.appt_texts();

/* ═══════════════════════ collections reminders ═══════════════════════ */

-- What's due to go out today for everyone who owes: the reminder step they've
-- reached, the morning a promise is due, and plan payments (the day before
-- and the day of). Each one once, by its own key.
create or replace function app.plan_collections(p_ws uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; s public.collection_settings; t public.auto_texts; today date; r record; k integer; step integer; at timestamptz; n integer := 0;
  tok text; es boolean; pst jsonb; body text;
begin
  select * into w from public.workspaces where id = p_ws;
  select * into s from public.collection_settings where workspace_id = p_ws;
  if s.workspace_id is null or not s.reminders_on then return 0; end if;
  t := app.texts_for(p_ws);
  today := (now() at time zone w.timezone)::date;
  -- Mornings at ten, or now if it's later and not quiet.
  at := greatest(now(), (today::timestamp + time '10:00') at time zone w.timezone);
  at := app.send_time(at, w.timezone, t.quiet_start, t.quiet_end);
  for r in
    select b.contact_id, b.balance, b.oldest_due, today - b.oldest_due as late, c.phone, c.lang, c.sms_opt_out,
           coalesce(a.stage, 'open') as stage, a.promised_amount, a.promised_on, a.paused_until, a.pay_token
      from app.balances(p_ws) b join public.contacts c on c.id = b.contact_id
      left join public.collection_accounts a on a.workspace_id = p_ws and a.contact_id = b.contact_id
     where b.balance >= s.min_balance and c.phone is not null and not c.sms_opt_out and not c.archived loop
    es := r.lang = 'es';
    tok := coalesce(r.pay_token, '');
    if tok = '' then
      insert into public.collection_accounts (workspace_id, contact_id) values (p_ws, r.contact_id) on conflict do nothing;
      tok := translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
      update public.collection_accounts set pay_token = tok where workspace_id = p_ws and contact_id = r.contact_id and pay_token is null;
      select pay_token into tok from public.collection_accounts where workspace_id = p_ws and contact_id = r.contact_id;
    end if;

    if r.stage = 'promised' then
      if r.promised_on = today then
        perform app.enqueue(p_ws, r.contact_id, null, 'promise',
          w.name || ': ' || case when es then 'hoy es el día que planeó pagar ' || app.money_text(r.promised_amount) || '. Pague aquí: {link}'
                                 else 'today''s the day you planned to pay ' || app.money_text(r.promised_amount) || '. Pay here: {link}' end,
          at, 'promise:' || r.contact_id || ':' || today, tok);
        n := n + 1;
      end if;
      continue;
    end if;

    if r.stage = 'plan' then
      select app.plan_state(pp, today) into pst from public.payment_plans pp where pp.workspace_id = p_ws and pp.contact_id = r.contact_id and pp.status = 'active';
      if pst is not null and not (pst ->> 'done')::boolean and (pst ->> 'next_due')::date - today in (0, 1) then
        perform app.enqueue(p_ws, r.contact_id, null, 'plan',
          w.name || ': ' || case when es then 'su pago de ' || app.money_text((pst ->> 'next_amount')::numeric) || case when (pst ->> 'next_due')::date = today then ' vence hoy' else ' vence mañana' end || '. Pague aquí: {link}'
                                 else 'your payment of ' || app.money_text((pst ->> 'next_amount')::numeric) || ' is due ' || case when (pst ->> 'next_due')::date = today then 'today' else 'tomorrow' end || '. Pay here: {link}' end,
          at, 'plan:' || (pst ->> 'id') || ':' || (pst ->> 'next_due') || ':' || ((pst ->> 'next_due')::date - today), tok);
        n := n + 1;
      end if;
      continue;
    end if;

    if r.stage in ('paused', 'agency') and not (r.stage = 'paused' and r.paused_until < today) then continue; end if;

    -- The furthest step they've reached, on the day they reach it (or within three days, if
    -- sending was down), and never for a step reached before reminders were switched on.
    select max(x) into step from unnest(s.steps) x where x <= r.late;
    if step is null or r.oldest_due + step < greatest(s.started_on, today - 3) then continue; end if;
    -- Never two reminders within three days.
    if exists (select 1 from public.outbox o where o.workspace_id = p_ws and o.contact_id = r.contact_id and o.kind = 'dunning'
                and o.created_at > now() - interval '3 days' and o.status not in ('cancelled', 'skipped')) then continue; end if;
    body := w.name || ': ' || case
      when step < 0 then case when es then 'un aviso: ' || app.money_text(r.balance) || ' vence el ' || to_char(r.oldest_due, 'FMDD/FMMM') || '.' else 'a heads-up that ' || app.money_text(r.balance) || ' is due ' || to_char(r.oldest_due, 'FMMon FMDD') || '.' end
      when step = 0 then case when es then app.money_text(r.balance) || ' vence hoy.' else app.money_text(r.balance) || ' is due today.' end
      when step < 30 then case when es then 'su saldo de ' || app.money_text(r.balance) || ' está vencido.' else 'your balance of ' || app.money_text(r.balance) || ' is past due.' end
      else case when es then 'su saldo de ' || app.money_text(r.balance) || ' tiene ' || r.late || ' días de vencido. Pague o llámenos al ' || app.phone_text(w.phone) || ' para hacer un plan de pagos.'
                else 'your balance of ' || app.money_text(r.balance) || ' is ' || r.late || ' days past due. Pay, or call ' || app.phone_text(w.phone) || ' to set up a payment plan.' end end
      || case when es then ' Pague aquí: {link}' else ' Pay here: {link}' end;
    perform app.enqueue(p_ws, r.contact_id, null, 'dunning', body, at, 'dun:' || r.contact_id || ':' || r.oldest_due || ':' || step, tok);
    n := n + 1;
  end loop;
  return n;
end $$;

/* ═══════════════════════ the sender's side ═══════════════════════ */

-- StatXD's sending key, made once and shown once. The sender (a scheduled job) presents it.
create or replace function public.cron_key_setup()
returns text language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  if not app.is_platform_admin() then raise exception 'Only StatXD can make the sending key'; end if;
  k := encode(extensions.gen_random_bytes(24), 'hex');
  insert into app.cron_keys (id, key_hash) values (true, extensions.crypt(k, extensions.gen_salt('bf', 8)))
  on conflict (id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end $$;

create or replace function public.cron_key_made()
returns timestamptz language sql stable security definer set search_path = '' as $$
  select created_at from app.cron_keys where app.is_platform_admin()
$$;

create or replace function app.cron_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.cron_keys k where k.key_hash = extensions.crypt(coalesce(p_key, ''), k.key_hash))
$$;

-- Plans what's due, then hands the sender up to p_limit texts to send now.
create or replace function public.outbox_claim(p_key text, p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ws uuid; result jsonb;
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;
  -- Visit transcripts nobody finished with are deleted on the same clock (the scribe, 0031).
  perform app.scribe_tidy();
  for ws in select workspace_id from public.collection_settings where reminders_on loop
    perform app.plan_collections(ws);
  end loop;
  -- Stuck mid-send for a while: try again. Too late to matter: skip.
  update public.outbox set status = 'queued' where status = 'sending' and send_after < now() - interval '15 minutes';
  update public.outbox o set status = 'skipped', note = 'Too late to send'
   where o.status in ('queued', 'held')
     and (o.send_after < now() - interval '2 days'
          or exists (select 1 from public.appointments a where a.id = o.appointment_id and o.kind in ('confirm', 'moved', 'reminder', 'soon') and (a.starts_at < now() or a.status <> 'booked')));
  with due as (
    select o.id from public.outbox o join public.workspaces w on w.id = o.workspace_id
     where o.send_after <= now()
       and (o.status = 'queued' or (o.status = 'held' and w.phi_enabled and app.baa(case o.channel when 'sms' then 'texting' else 'email' end)))
     order by o.send_after limit least(greatest(p_limit, 1), 200)
     for update of o skip locked),
  claimed as (update public.outbox o set status = 'sending' from due where o.id = due.id returning o.*)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', cl.id, 'kind', cl.kind, 'channel', cl.channel, 'body', cl.body, 'link_token', cl.link_token,
      'phone', c.phone, 'email', c.email, 'opted_out', coalesce(c.sms_opt_out, false),
      'workspace', jsonb_build_object('slug', w.slug, 'name', w.name, 'industry', w.industry, 'phi_enabled', w.phi_enabled, 'is_demo', w.is_demo),
      'signed', jsonb_build_object('texting', app.baa('texting'), 'email', app.baa('email')))), '[]')
    into result
    from claimed cl join public.workspaces w on w.id = cl.workspace_id left join public.contacts c on c.id = cl.contact_id;
  return result;
end $$;

-- What happened to one text. Sent and saved ones join the person's conversation.
create or replace function public.outbox_done(p_key text, p_id uuid, p_status text, p_body text, p_note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare o public.outbox;
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;
  if p_status not in ('sent', 'logged', 'held', 'failed', 'skipped') then raise exception 'Unknown status'; end if;
  update public.outbox set status = p_status, note = left(coalesce(p_note, ''), 300), sent_at = case when p_status in ('sent', 'logged') then now() end
   where id = p_id and status = 'sending' returning * into o;
  if o.id is null then return; end if;
  if p_status in ('sent', 'logged', 'failed') and o.contact_id is not null then
    insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
    values (o.workspace_id, o.contact_id, 'out', left(coalesce(nullif(p_body, ''), o.body), 1600), o.channel, case p_status when 'sent' then 'sent' when 'failed' then 'failed' else 'logged' end, null);
  end if;
  if p_status in ('sent', 'logged') and o.kind in ('dunning', 'promise', 'plan') then
    insert into public.collection_events (workspace_id, contact_id, kind, body, by_user, by_name)
    values (o.workspace_id, o.contact_id, 'reminder', case o.kind when 'promise' then 'Promise-day reminder' when 'plan' then 'Plan payment reminder' else 'Reminder text with the pay link' end, null, 'StatXD');
  end if;
end $$;

-- The team calls a text off before it goes.
create or replace function public.outbox_cancel(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.outbox;
begin
  select * into o from public.outbox where id = p_id;
  if o.id is null or not app.is_member(o.workspace_id) then raise exception 'That text isn''t here'; end if;
  update public.outbox set status = 'cancelled', note = 'Cancelled by the team' where id = p_id and status in ('queued', 'held');
  if not found then raise exception 'It''s already gone out'; end if;
end $$;

/* ═══════════════════════ replies ═══════════════════════ */

-- C confirms their next visit, R asks for a new time (a person follows up),
-- STOP stops texts and START brings them back.
create or replace function app.text_reply() returns trigger
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.contacts; word text; a public.appointments; t public.auto_texts;
begin
  if new.direction <> 'in' or new.channel <> 'sms' or new.contact_id is null or current_setting('app.seeding', true) = 'on' then return null; end if;
  word := upper(regexp_replace(trim(new.body), '[.!¡\s]+', '', 'g'));
  select * into w from public.workspaces where id = new.workspace_id;
  select * into c from public.contacts where id = new.contact_id;
  t := app.texts_for(w.id);
  if word in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'ALTO', 'PARAR') then
    update public.contacts set sms_opt_out = true where id = c.id;
    update public.outbox set status = 'cancelled', note = 'They texted STOP' where contact_id = c.id and status in ('queued', 'held') and channel = 'sms';
    update public.messages set done_at = now() where id = new.id;
  elsif word in ('START', 'UNSTOP') then
    update public.contacts set sms_opt_out = false where id = c.id;
    update public.messages set done_at = now() where id = new.id;
  elsif word in ('C', 'CONFIRM', 'CONFIRMED', 'CONFIRMO')
     -- A plain yes counts only as an answer to our own "Reply C to confirm".
     or (word in ('Y', 'YES', 'SI', 'SÍ') and exists (select 1 from public.outbox o where o.contact_id = c.id and o.kind in ('confirm', 'moved', 'reminder')
                                                       and o.status in ('sent', 'logged') and o.sent_at > now() - interval '3 days')) then
    select * into a from public.appointments
     where workspace_id = w.id and contact_id = c.id and status = 'booked' and starts_at > now() and starts_at < now() + interval '8 days'
     order by starts_at limit 1;
    if a.id is not null then
      update public.appointments set confirmed_at = now() where id = a.id;
      update public.messages set done_at = now() where id = new.id;
      perform app.enqueue(w.id, c.id, a.id, 'reply',
        w.name || ': ' || case when c.lang = 'es' then 'gracias, su cita del ' || app.when_text(a.starts_at, w.timezone, 'es') || ' está confirmada.' else 'thanks, you''re confirmed for ' || app.when_text(a.starts_at, w.timezone, 'en') || '.' end,
        app.send_time(now(), w.timezone, t.quiet_start, t.quiet_end), 'reply:' || new.id);
    end if;
  elsif word in ('R', 'RESCHEDULE', 'CAMBIAR') then
    -- Left waiting in the inbox for a person to find a new time.
    perform app.enqueue(w.id, c.id, null, 'reply',
      w.name || ': ' || case when c.lang = 'es' then 'entendido. Le escribiremos para buscar otra hora.' else 'got it. We''ll text you to find a new time.' end,
      app.send_time(now(), w.timezone, t.quiet_start, t.quiet_end), 'reply:' || new.id);
  end if;
  return null;
end $$;
create trigger text_reply after insert on public.messages for each row execute function app.text_reply();

/* ═══════════════════════ grants ═══════════════════════ */

revoke all on function public.cron_key_setup(), public.cron_key_made(), public.outbox_cancel(uuid) from public, anon;
grant execute on function public.cron_key_setup(), public.cron_key_made(), public.outbox_cancel(uuid) to authenticated;
grant execute on function public.outbox_claim(text, integer), public.outbox_done(text, uuid, text, text, text) to anon, authenticated;

/* ═══════════════════════ the demos ═══════════════════════ */

-- What the demos' outboxes look like on an ordinary morning: yesterday's
-- texts already out, and today's and tomorrow's lined up.
create or replace function app.seed_texts(ws uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; a record; n integer := 0;
begin
  select * into w from public.workspaces where id = ws;
  perform set_config('app.plan_texts', 'on', true);
  -- Re-touch upcoming bookings so their texts are planned like any new booking's.
  for a in select ap.id from public.appointments ap
            where ap.workspace_id = ws and ap.status = 'booked' and ap.starts_at between now() + interval '1 hour' and now() + interval '3 days' and ap.contact_id is not null
            order by ap.starts_at limit 40 loop
    update public.appointments set status = 'cancelled' where id = a.id;
    update public.appointments set status = 'booked' where id = a.id;
    n := n + 1;
  end loop;
  -- They were booked days ago: their confirmations went out then.
  update public.outbox set status = 'logged', sent_at = now() - interval '3 days', send_after = now() - interval '3 days'
   where workspace_id = ws and kind = 'confirm';
  delete from public.outbox where workspace_id = ws and kind in ('waitlist', 'moved');
  update public.waitlist set status = 'waiting', offered_at = null where workspace_id = ws;
  -- A few people confirmed already.
  update public.appointments set confirmed_at = now() - interval '20 hours'
   where id in (select ap.id from public.appointments ap where ap.workspace_id = ws and ap.status = 'booked' and ap.starts_at between now() and now() + interval '2 days' order by ap.starts_at limit 3);
  perform app.plan_collections(ws);
  perform set_config('app.plan_texts', 'off', true);
end $$;
