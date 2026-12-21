-- StatXD OS — AIDE inside the office: one inbox for every customer
-- conversation, a team board, AIDE's own conversations with each person (it
-- proposes, they confirm), a morning briefing, and a daily ceiling on how
-- much AI a workspace can use.

/* ═══════════════════════ one inbox ═══════════════════════ */

alter table public.messages add column channel text not null default 'sms' check (channel in ('sms', 'email', 'web', 'phone', 'note'));
alter table public.messages add column status text not null default 'logged' check (status in ('logged', 'sent', 'failed', 'received'));
alter table public.messages add column author uuid default auth.uid();
-- An incoming message someone has dealt with.
alter table public.messages add column done_at timestamptz;
create index on public.messages (workspace_id, contact_id, created_at desc);

create or replace function app.message_in() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.direction = 'in' and new.status = 'logged' then new.status := 'received'; end if;
  return new;
end $$;
create trigger message_in before insert on public.messages for each row execute function app.message_in();
update public.messages set status = 'received' where direction = 'in';

-- Conversations waiting on the business: the last word was the customer's, and nobody has marked it handled.
create or replace function public.inbox_waiting(p_ws uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select case when app.is_member(p_ws) then (
    select count(*)::integer from (
      select distinct on (contact_id) contact_id, direction, done_at
        from public.messages where workspace_id = p_ws and contact_id is not null and created_at > now() - interval '30 days'
       order by contact_id, created_at desc) last
     where last.direction = 'in' and last.done_at is null) else 0 end
$$;

create or replace function public.inbox_done(p_ws uuid, p_contact uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  update public.messages set done_at = now() where workspace_id = p_ws and contact_id = p_contact and direction = 'in' and done_at is null;
end $$;

/* ═══════════════════════ the team board ═══════════════════════ */

create table public.team_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid default auth.uid() references auth.users (id) on delete set null,
  name text not null default '',
  body text not null check (length(body) between 1 and 2000),
  by_aide boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.team_posts (workspace_id, created_at desc);
alter table public.team_posts enable row level security;
create policy team_posts_read on public.team_posts for select to authenticated using (app.is_member(workspace_id));
create policy team_posts_add on public.team_posts for insert to authenticated with check (app.is_member(workspace_id) and user_id = auth.uid());
create policy team_posts_delete on public.team_posts for delete to authenticated using (user_id = auth.uid() or app.has_role(workspace_id, '{owner,manager}'));
create trigger audit after insert or update or delete on public.team_posts for each row execute function app.audit();

/* ═══════════════════════ AIDE ═══════════════════════ */

-- Each person's own conversation with AIDE. What AIDE proposes to do sits in
-- actions until that person says yes or no; nothing happens on its say-so.
create table public.aide_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  body text not null check (length(body) <= 12000),
  actions jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index on public.aide_messages (workspace_id, user_id, created_at desc);
alter table public.aide_messages enable row level security;
create policy aide_messages_own on public.aide_messages for all to authenticated
  using (user_id = auth.uid() and app.is_member(workspace_id)) with check (user_id = auth.uid() and app.is_member(workspace_id));

create table public.aide_briefs (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  body text not null check (length(body) <= 4000),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (workspace_id, day)
);
alter table public.aide_briefs enable row level security;
create policy aide_briefs_read on public.aide_briefs for select to authenticated using (app.is_member(workspace_id));
create policy aide_briefs_write on public.aide_briefs for insert to authenticated with check (app.is_member(workspace_id));
create policy aide_briefs_edit on public.aide_briefs for update to authenticated using (app.is_member(workspace_id)) with check (app.is_member(workspace_id));

-- A ceiling on AI calls a day, so a busy day (or a demo left open to the
-- world) can't run up the bill. Counts every call to the model.
create table public.aide_usage (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  calls integer not null default 0,
  primary key (workspace_id, day)
);
alter table public.aide_usage enable row level security;
create policy aide_usage_read on public.aide_usage for select to authenticated using (app.has_role(workspace_id, '{owner,manager}'));

create or replace function public.aide_take(p_ws uuid, p_calls integer default 1)
returns boolean language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; d date; used integer;
begin
  if not app.is_member(p_ws) then return false; end if;
  select * into w from public.workspaces where id = p_ws;
  d := (now() at time zone w.timezone)::date;
  insert into public.aide_usage (workspace_id, day, calls) values (p_ws, d, 0) on conflict do nothing;
  select calls into used from public.aide_usage where workspace_id = p_ws and day = d for update;
  if used + p_calls > (case when w.is_demo then 60 else 600 end) then return false; end if;
  update public.aide_usage set calls = calls + p_calls where workspace_id = p_ws and day = d;
  return true;
end $$;

-- Open times for anyone on the team (the public page has its own, only when booking online is on).
create or replace function public.free_times(p_ws uuid, p_service uuid, p_day date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', f.starts_at,
                                        'staff', (select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name) from public.staff x where x.id = any (f.staff)))
                     order by f.starts_at)
      from app.free_slots(p_ws, p_service, p_day) f), '[]');
end $$;

/* ═══════════════════════ texts coming in ═══════════════════════ */

-- The phone line's webhook carries a key only the owner was shown; its hash lives where no API can read it.
create table app.inbound_keys (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  key_hash text not null,
  created_at timestamptz not null default now()
);

create or replace function public.inbound_setup(p_ws uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner connects the phone line'; end if;
  k := encode(extensions.gen_random_bytes(24), 'hex');
  insert into app.inbound_keys (workspace_id, key_hash) values (p_ws, extensions.crypt(k, extensions.gen_salt('bf')))
  on conflict (workspace_id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end $$;

create or replace function public.inbound_connected(p_ws uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_member(p_ws) and exists (select 1 from app.inbound_keys where workspace_id = p_ws)
$$;

-- A text or email from outside, filed under the customer it came from (or a new one).
create or replace function public.inbound_message(p_slug text, p_key text, p_channel text, p_from text, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; k app.inbound_keys; who uuid; ph text; v_id uuid;
begin
  select * into w from public.workspaces where slug = lower(p_slug);
  select * into k from app.inbound_keys where workspace_id = w.id;
  if w.id is null or k.workspace_id is null or k.key_hash <> extensions.crypt(coalesce(p_key, ''), k.key_hash) then raise exception 'Not allowed'; end if;
  if p_channel not in ('sms', 'email') or length(coalesce(p_body, '')) = 0 then raise exception 'Nothing to file'; end if;
  if (select count(*) from public.messages where workspace_id = w.id and direction = 'in' and created_at > now() - interval '1 day') > 500 then raise exception 'Too many messages today'; end if;
  ph := right(regexp_replace(coalesce(p_from, ''), '\D', '', 'g'), 10);
  if p_channel = 'sms' and length(ph) = 10 then
    select id into who from public.contacts where workspace_id = w.id and phone = ph and not archived order by created_at limit 1;
    if who is null then
      insert into public.contacts (workspace_id, first_name, last_name, phone, notes) values (w.id, 'Text from', '(' || substr(ph, 1, 3) || ') ' || substr(ph, 4, 3) || '-' || substr(ph, 7), ph, 'Texted in; add their name')
      returning id into who;
    end if;
  elsif p_channel = 'email' then
    select id into who from public.contacts where workspace_id = w.id and lower(email) = lower(trim(p_from)) and not archived order by created_at limit 1;
    if who is null then
      insert into public.contacts (workspace_id, first_name, last_name, email, notes) values (w.id, 'Email from', left(lower(trim(p_from)), 60), left(lower(trim(p_from)), 120), 'Emailed in; add their name')
      returning id into who;
    end if;
  end if;
  insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
  values (w.id, who, 'in', left(p_body, 1600), p_channel, 'received', null) returning id into v_id;
  return v_id;
end $$;
grant execute on function public.inbound_message(text, text, text, text, text) to anon, authenticated;
