-- StatXD OS — the AI receptionist. The business's Twilio number rings here;
-- AIDE answers in English or Spanish, books, moves and cancels appointments,
-- answers questions from what the business wrote down, takes messages, and
-- hands the caller to a person when they ask or when it should. Every call
-- is logged with its transcript and a summary in the inbox.

create table public.voice_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  answering boolean not null default false,
  -- The Twilio number customers call, as Twilio sends it (+12105550144).
  number text unique check (number is null or number ~ '^\+1[0-9]{10}$'),
  greeting text not null default '' check (length(greeting) <= 300),
  -- Where a caller goes when they want a person: the front desk's own phone.
  transfer_to text check (transfer_to is null or transfer_to ~ '^[0-9]{10}$'),
  -- After hours: AIDE answers, or it takes a message and nothing else.
  after_hours text not null default 'answer' check (after_hours in ('answer', 'message')),
  can_book boolean not null default true,
  can_cancel boolean not null default true,
  -- What AIDE may tell callers beyond hours and services: parking, insurance taken, prices, policies.
  facts text not null default '' check (length(facts) <= 4000),
  updated_at timestamptz not null default now()
);

create table public.calls (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  call_sid text not null unique check (call_sid ~ '^CA[0-9a-f]{32}$'),
  -- Tried from the app by the owner, not a real caller.
  practice boolean not null default false,
  from_number text not null default '',
  contact_id uuid references public.contacts (id) on delete set null,
  lang text not null default 'en' check (lang in ('en', 'es')),
  status text not null default 'live' check (status in ('live', 'done')),
  outcome text check (outcome in ('booked', 'moved', 'cancelled', 'message', 'transferred', 'answered', 'hung_up')),
  appointment_id uuid references public.appointments (id) on delete set null,
  message_id uuid references public.messages (id) on delete set null,
  transcript jsonb not null default '[]',
  turns integer not null default 0,
  silences integer not null default 0,
  summary text not null default '' check (length(summary) <= 1200),
  seconds integer,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index calls_recent on public.calls (workspace_id, started_at desc);

alter table public.voice_settings enable row level security;
alter table public.calls enable row level security;
create policy voice_settings_read on public.voice_settings for select to authenticated using (app.is_member(workspace_id));
create policy voice_settings_write on public.voice_settings for insert to authenticated with check (app.has_role(workspace_id, '{owner,manager}'));
create policy voice_settings_change on public.voice_settings for update to authenticated using (app.has_role(workspace_id, '{owner,manager}'));
create policy calls_read on public.calls for select to authenticated using (app.is_member(workspace_id));
revoke insert, update, delete on public.calls from anon, authenticated;
create trigger audit after insert or update or delete on public.voice_settings for each row execute function app.audit();

-- The key Twilio's webhook carries, checked the same way inbound texts are. With no key,
-- it's an owner or manager signed in and trying a practice call from the app.
create or replace function app.voice_ws(p_slug text, p_key text) returns public.workspaces
language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; k app.inbound_keys;
begin
  select * into w from public.workspaces where slug = lower(p_slug);
  if w.id is not null and p_key is null and app.has_role(w.id, '{owner,manager}') then return w; end if;
  select * into k from app.inbound_keys where workspace_id = w.id;
  if w.id is null or p_key is null or k.workspace_id is null or k.key_hash <> extensions.crypt(p_key, k.key_hash) then raise exception 'Not allowed'; end if;
  return w;
end $$;

create or replace function app.voice_call(w public.workspaces, p_call uuid) returns public.calls
language plpgsql stable security definer set search_path = '' as $$
declare c public.calls;
begin
  select * into c from public.calls where id = p_call and workspace_id = w.id;
  if c.id is null then raise exception 'No such call'; end if;
  return c;
end $$;

-- Everything AIDE needs to answer for this business, and who's calling.
create or replace function app.voice_context(w public.workspaces, c public.calls) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.voice_settings; now_local timestamp; h jsonb; open_now boolean; ai_ok boolean;
begin
  select * into v from public.voice_settings where workspace_id = w.id;
  now_local := now() at time zone w.timezone;
  h := w.hours -> extract(dow from now_local)::int;
  open_now := h is not null and jsonb_typeof(h) <> 'null'
              and extract(hour from now_local) * 60 + extract(minute from now_local) between (h ->> 0)::int and (h ->> 1)::int;
  -- A clinic holding real patient information talks to callers through AI only under signed agreements for both.
  ai_ok := not (w.industry = 'clinic' and w.phi_enabled) or (app.baa('ai') and app.baa('texting'));
  return jsonb_build_object(
    'call', c.id, 'lang', c.lang, 'turns', c.turns, 'silences', c.silences, 'transcript', c.transcript,
    'answering', coalesce(v.answering, false), 'ai_ok', ai_ok, 'open_now', open_now,
    'after_hours', coalesce(v.after_hours, 'answer'), 'greeting', coalesce(v.greeting, ''), 'transfer_to', coalesce(v.transfer_to, w.phone),
    'can_book', coalesce(v.can_book, true), 'can_cancel', coalesce(v.can_cancel, true),
    'business', jsonb_build_object(
      'name', w.name, 'industry', w.industry, 'timezone', w.timezone, 'address', w.address, 'phone', w.phone, 'hours', w.hours, 'facts', coalesce(v.facts, ''),
      'today', (now_local)::date, 'now', to_char(now_local, 'FMDay, Mon FMDD, FMHH12:MI AM'),
      'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'minutes', s.minutes, 'price', s.price) order by s.category, s.name)
                              from public.services s where s.workspace_id = w.id and s.active), '[]'),
      'staff', coalesce((select jsonb_agg(f.name order by f.name) from public.staff f where f.workspace_id = w.id and f.active and f.bookable), '[]')),
    'caller', case when c.contact_id is null then null else (
      select jsonb_build_object('name', ct.first_name || ' ' || ct.last_name, 'lang', ct.lang,
        'upcoming', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'starts', to_char(a.starts_at at time zone w.timezone, 'FMDay, Mon FMDD at FMHH12:MI AM'),
                                                                  'what', case when w.industry = 'clinic' then 'Visit' else coalesce(sv.name, nullif(a.title, ''), 'Appointment') end,
                                                                  'with', f.name) order by a.starts_at)
                                from public.appointments a left join public.services sv on sv.id = a.service_id left join public.staff f on f.id = a.staff_id
                               where a.contact_id = ct.id and a.status = 'booked' and a.starts_at > now()), '[]'))
        from public.contacts ct where ct.id = c.contact_id) end);
end $$;

-- A call comes in: logged, the caller found by their number, and the business's context back.
create or replace function public.voice_start(p_slug text, p_key text, p_sid text, p_from text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.calls; ph text; who uuid;
begin
  w := app.voice_ws(p_slug, p_key);
  if (select count(*) from public.calls where workspace_id = w.id and started_at > now() - interval '1 hour') > 300 then raise exception 'Too many calls'; end if;
  select * into c from public.calls where call_sid = p_sid;
  if c.id is null then
    ph := right(regexp_replace(coalesce(p_from, ''), '\D', '', 'g'), 10);
    if length(ph) = 10 then select id into who from public.contacts where workspace_id = w.id and phone = ph and not archived order by created_at limit 1; end if;
    insert into public.calls (workspace_id, call_sid, from_number, contact_id, lang, practice)
    values (w.id, p_sid, case when length(ph) = 10 then ph else '' end, who, coalesce((select lang from public.contacts where id = who), 'en'), p_key is null)
    returning * into c;
  elsif c.workspace_id <> w.id then
    raise exception 'Not allowed';
  end if;
  return app.voice_context(w, c);
end $$;

create or replace function public.voice_context(p_slug text, p_key text, p_call uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces;
begin
  w := app.voice_ws(p_slug, p_key);
  return app.voice_context(w, app.voice_call(w, p_call));
end $$;

-- A line of the conversation, or a change of language, or a silence.
create or replace function public.voice_note(p_slug text, p_key text, p_call uuid, p_who text, p_text text, p_lang text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.calls;
begin
  w := app.voice_ws(p_slug, p_key);
  c := app.voice_call(w, p_call);
  if c.status = 'done' then return; end if;
  if p_who = 'silence' then
    update public.calls set silences = silences + 1 where id = c.id;
  elsif p_who in ('caller', 'aide') then
    if jsonb_array_length(c.transcript) >= 120 then raise exception 'That call is long enough'; end if;
    update public.calls
       set transcript = transcript || jsonb_build_array(jsonb_build_object('who', p_who, 'text', left(coalesce(p_text, ''), 1000), 'at', now())),
           turns = turns + case when p_who = 'caller' then 1 else 0 end, silences = case when p_who = 'caller' then 0 else silences end
     where id = c.id;
  end if;
  if p_lang in ('en', 'es') then update public.calls set lang = p_lang where id = c.id; end if;
end $$;

-- Open times by phone: the same free slots the website offers, with phone booking on or off.
create or replace function public.voice_openings(p_slug text, p_key text, p_call uuid, p_service uuid, p_day date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; today date;
begin
  w := app.voice_ws(p_slug, p_key);
  perform app.voice_call(w, p_call);
  if not coalesce((select can_book from public.voice_settings where workspace_id = w.id), true) then raise exception 'Booking by phone is off'; end if;
  if not exists (select 1 from public.services where id = p_service and workspace_id = w.id and active) then raise exception 'No such service'; end if;
  today := (now() at time zone w.timezone)::date;
  if p_day < today or p_day > today + 45 then return '[]'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', f.starts_at, 'local', to_char(f.starts_at at time zone w.timezone, 'FMHH12:MI AM'),
                                        'with', (select jsonb_agg(x.name order by x.name) from public.staff x where x.id = any (f.staff)))
                     order by f.starts_at)
      from app.free_slots(w.id, p_service, p_day) f where f.starts_at > now() + interval '30 minutes'), '[]');
end $$;

create or replace function public.voice_book(p_slug text, p_key text, p_call uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.calls; s public.services; st timestamptz; slot record; pick uuid; who uuid; a public.appointments; moved uuid;
begin
  w := app.voice_ws(p_slug, p_key);
  c := app.voice_call(w, p_call);
  if not coalesce((select can_book from public.voice_settings where workspace_id = w.id), true) then raise exception 'Booking by phone is off'; end if;
  if (select count(*) from public.appointments where workspace_id = w.id and source = 'aide' and created_at > now() - interval '1 hour') > 60 then raise exception 'Too many bookings'; end if;
  select * into s from public.services sv where sv.id = nullif(p_data ->> 'service_id', '')::uuid and sv.workspace_id = w.id and sv.active;
  if s.id is null then raise exception 'Pick a service first'; end if;
  st := nullif(p_data ->> 'starts_at', '')::timestamptz;
  if st is null or st < now() then raise exception 'Pick a time that hasn''t passed'; end if;
  select * into slot from app.free_slots(w.id, s.id, (st at time zone w.timezone)::date) f where f.starts_at = st;
  if slot.starts_at is null then raise exception 'That time isn''t open anymore'; end if;
  pick := (select f.id from public.staff f where f.id = any (slot.staff) and lower(f.name) like '%' || lower(coalesce(nullif(p_data ->> 'with', ''), '~')) || '%' limit 1);
  if pick is null then pick := slot.staff[1]; end if;
  -- The caller, by their number and name; a new caller is added.
  who := c.contact_id;
  if who is null then
    if trim(coalesce(p_data ->> 'first_name', '')) = '' then raise exception 'Ask for their name first'; end if;
    if c.from_number = '' and not c.practice then raise exception 'There''s no number to book under'; end if;
    insert into public.contacts (workspace_id, first_name, last_name, phone, lang, notes)
    values (w.id, left(trim(p_data ->> 'first_name'), 60), left(trim(coalesce(p_data ->> 'last_name', '')), 60), nullif(c.from_number, ''), c.lang,
            case when c.practice then 'Made on a practice call' else 'Called in; AIDE booked the first visit' end)
    returning id into who;
    update public.calls set contact_id = who where id = c.id;
  end if;
  -- Moving: the old appointment is cancelled once the new one is in.
  moved := nullif(p_data ->> 'replaces', '')::uuid;
  if moved is not null and not exists (select 1 from public.appointments where id = moved and contact_id = who and status = 'booked') then raise exception 'That isn''t their appointment'; end if;
  insert into public.appointments (workspace_id, contact_id, staff_id, service_id, title, starts_at, ends_at, status, source, price, notes)
  values (w.id, who, pick, s.id, s.name, st, st + make_interval(mins => s.minutes), 'booked', 'aide', s.price, 'Booked by phone')
  returning * into a;
  if moved is not null then update public.appointments set status = 'cancelled', notes = notes || ' Moved by phone.' where id = moved; end if;
  update public.calls set outcome = case when moved is not null then 'moved' else 'booked' end, appointment_id = a.id where id = c.id;
  return jsonb_build_object('starts', to_char(a.starts_at at time zone w.timezone, 'FMDay, Mon FMDD at FMHH12:MI AM'), 'with', (select name from public.staff where id = pick), 'service', s.name);
end $$;

create or replace function public.voice_cancel(p_slug text, p_key text, p_call uuid, p_appointment uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.calls; a public.appointments;
begin
  w := app.voice_ws(p_slug, p_key);
  c := app.voice_call(w, p_call);
  if not coalesce((select can_cancel from public.voice_settings where workspace_id = w.id), true) then raise exception 'Cancelling by phone is off'; end if;
  select * into a from public.appointments where id = p_appointment and workspace_id = w.id and contact_id = c.contact_id and status = 'booked' and starts_at > now();
  if a.id is null or c.contact_id is null then raise exception 'That isn''t one of the caller''s appointments'; end if;
  update public.appointments set status = 'cancelled', notes = notes || ' Cancelled by phone.' where id = a.id;
  update public.calls set outcome = 'cancelled', appointment_id = a.id where id = c.id;
  return jsonb_build_object('cancelled', to_char(a.starts_at at time zone w.timezone, 'FMDay, Mon FMDD at FMHH12:MI AM'));
end $$;

-- A message for the team, in the inbox like a text.
create or replace function public.voice_message(p_slug text, p_key text, p_call uuid, p_text text, p_name text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.calls; who uuid; m uuid;
begin
  w := app.voice_ws(p_slug, p_key);
  c := app.voice_call(w, p_call);
  if length(trim(coalesce(p_text, ''))) = 0 then raise exception 'Nothing to pass on'; end if;
  who := c.contact_id;
  if who is null and c.from_number <> '' then
    insert into public.contacts (workspace_id, first_name, last_name, phone, lang, notes)
    values (w.id, coalesce(nullif(left(trim(split_part(coalesce(p_name, ''), ' ', 1)), 60), ''), 'Caller'),
            coalesce(nullif(left(trim(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 1)), 60), ''), '(' || substr(c.from_number, 1, 3) || ') ' || substr(c.from_number, 4, 3) || '-' || substr(c.from_number, 7)),
            c.from_number, c.lang, 'Called in; left a message')
    returning id into who;
    update public.calls set contact_id = who where id = c.id;
  end if;
  insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
  values (w.id, who, 'in', left('Phone message: ' || trim(p_text), 1600), 'phone', 'received', null) returning id into m;
  update public.calls set outcome = coalesce(outcome, 'message'), message_id = m where id = c.id;
  return m;
end $$;

create or replace function public.voice_transfer(p_slug text, p_key text, p_call uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces;
begin
  w := app.voice_ws(p_slug, p_key);
  update public.calls set outcome = coalesce(outcome, 'transferred') where id = (app.voice_call(w, p_call)).id;
end $$;

-- The call's over: how long, what happened, and a few lines on it.
create or replace function public.voice_end(p_slug text, p_key text, p_sid text, p_seconds integer, p_summary text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.calls;
begin
  w := app.voice_ws(p_slug, p_key);
  select * into c from public.calls where call_sid = p_sid and workspace_id = w.id;
  if c.id is null then return null; end if;
  update public.calls
     set status = 'done', ended_at = coalesce(ended_at, now()), seconds = coalesce(p_seconds, seconds),
         outcome = coalesce(outcome, case when turns > 0 then 'answered' else 'hung_up' end),
         summary = coalesce(nullif(left(p_summary, 1200), ''), summary)
   where id = c.id;
  return c.id;
end $$;

revoke all on function app.voice_ws(text, text), app.voice_call(public.workspaces, uuid), app.voice_context(public.workspaces, public.calls) from public, anon, authenticated;
grant execute on function public.voice_start(text, text, text, text), public.voice_context(text, text, uuid), public.voice_note(text, text, uuid, text, text, text),
  public.voice_openings(text, text, uuid, uuid, date), public.voice_book(text, text, uuid, jsonb), public.voice_cancel(text, text, uuid, uuid),
  public.voice_message(text, text, uuid, text, text), public.voice_transfer(text, text, uuid), public.voice_end(text, text, text, integer, text) to anon, authenticated;
