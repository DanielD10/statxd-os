-- StatXD OS — security an owner can see: two-step sign-in a business can
-- require (enforced by the database itself, not just the screens), signing
-- out people who walk away, a full export of the business's data, and a
-- public status check.

/* ═══════════════════════ two-step sign-in ═══════════════════════ */

alter table public.workspaces add column require_mfa boolean not null default false;
-- Sign out after this many idle minutes; clinics start at 15.
alter table public.workspaces add column idle_minutes integer check (idle_minutes is null or idle_minutes between 5 and 240);
update public.workspaces set idle_minutes = 15 where industry = 'clinic';
create or replace function app.clinic_idle() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.industry = 'clinic' and new.idle_minutes is null then new.idle_minutes := 15; end if;
  return new;
end $$;
create trigger clinic_idle before insert on public.workspaces for each row execute function app.clinic_idle();

-- This session's assurance level: aal2 once the second step is done.
create or replace function app.aal2() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', 'aal1') = 'aal2'
$$;

-- Membership counts only with the second step done, where the business requires it. Every
-- row-level policy and every function that checks a role goes through these, so a stolen
-- password alone opens nothing in a business that requires two-step sign-in.
create or replace function app.role_in(ws uuid) returns public.member_role
language sql stable security definer set search_path = '' as $$
  select m.role from public.members m join public.workspaces w on w.id = m.workspace_id
   where m.workspace_id = ws and m.user_id = auth.uid() and (not w.require_mfa or app.aal2())
$$;

create or replace function app.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m join public.workspaces w on w.id = m.workspace_id
                  where m.workspace_id = ws and m.user_id = auth.uid() and (not w.require_mfa or app.aal2()))
$$;

create or replace function app.has_role(ws uuid, roles public.member_role[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m join public.workspaces w on w.id = m.workspace_id
                  where m.workspace_id = ws and m.user_id = auth.uid() and m.role = any (roles) and (not w.require_mfa or app.aal2()))
$$;

-- Why a member can't open their business: it wants the second step first.
create or replace function public.mfa_gate(p_slug text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('member', m.user_id is not null, 'required', coalesce(w.require_mfa, false), 'aal2', app.aal2())
    from public.workspaces w left join public.members m on m.workspace_id = w.id and m.user_id = auth.uid()
   where w.slug = lower(p_slug)
$$;

-- Who on the team has two-step sign-in set up, for the owner deciding whether to require it.
create or replace function public.mfa_members(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can see this'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', m.name, 'role', m.role,
                                        'mfa', case when to_regclass('auth.mfa_factors') is null then false else app.has_factor(m.user_id) end) order by m.name)
      from public.members m where m.workspace_id = p_ws), '[]');
end $$;

create or replace function app.has_factor(p_user uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare n integer;
begin
  if to_regclass('auth.mfa_factors') is null then return false; end if;
  execute 'select count(*) from auth.mfa_factors where user_id = $1 and status = ''verified''' into n using p_user;
  return n > 0;
end $$;

create or replace function public.set_require_mfa(p_ws uuid, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner can require two-step sign-in'; end if;
  if w.is_demo then raise exception 'The demo keeps its sign-in settings'; end if;
  -- The owner proves it works for them before it's required of everyone, so nobody gets locked out by surprise.
  if p_on and not (app.has_factor(auth.uid()) and app.aal2()) then raise exception 'Set up two-step sign-in for yourself first, and sign in with it'; end if;
  -- Turning it off undoes the checklist item that depends on it, and with it real patient data.
  update public.workspaces
     set require_mfa = p_on,
         compliance = case when p_on then compliance else compliance - 'mfa' end,
         phi_enabled = phi_enabled and p_on
   where id = p_ws;
end $$;

-- The checklist's two-step item means it's required, not just that someone ticked a box.
create or replace function public.set_compliance(p_ws uuid, p_key text, p_done boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c jsonb;
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner can change compliance settings'; end if;
  if not p_key = any (app.compliance_keys()) then raise exception 'Unknown checklist item'; end if;
  if p_key = 'mfa' and p_done and not (select require_mfa from public.workspaces where id = p_ws) then
    raise exception 'Require two-step sign-in under Sign-in and security first';
  end if;
  update public.workspaces
     set compliance = case when p_done then compliance || jsonb_build_object(p_key, jsonb_build_object('at', now(), 'by', auth.uid())) else compliance - p_key end,
         phi_enabled = phi_enabled and p_done
   where id = p_ws
  returning compliance into c;
  return c;
end $$;

create or replace function public.set_idle_minutes(p_ws uuid, p_minutes integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can change this'; end if;
  if (select industry from public.workspaces where id = p_ws) = 'clinic' and (p_minutes is null or p_minutes > 30) then
    raise exception 'A clinic signs people out after 30 idle minutes or fewer';
  end if;
  update public.workspaces set idle_minutes = p_minutes where id = p_ws;
end $$;

-- The workspace switcher lists every business, and says which ones want the second step.
create or replace function public.my_workspaces()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'slug', w.slug, 'industry', w.industry, 'role', m.role, 'is_demo', w.is_demo,
                                               'locked', w.require_mfa and not app.aal2()) order by w.name), '[]')
    from public.members m join public.workspaces w on w.id = m.workspace_id
   where m.user_id = auth.uid()
$$;

/* ═══════════════════════ exporting everything ═══════════════════════ */

-- An export is logged like a chart opening: who took everything, and when.
create or replace function public.log_export(p_ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner can export everything'; end if;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), 'view', 'export', null, null);
end $$;

/* ═══════════════════════ status ═══════════════════════ */

-- The public status page asks the database one thing: are you there, and is the outbox moving?
create or replace function public.status_ping()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('at', now(),
    'outbox_waiting', (select count(*) from public.outbox o where o.status = 'queued' and o.send_after < now() - interval '15 minutes'))
$$;

revoke all on function app.aal2(), app.has_factor(uuid) from public, anon;
revoke all on function public.mfa_members(uuid), public.set_require_mfa(uuid, boolean), public.set_idle_minutes(uuid, integer), public.log_export(uuid) from public, anon;
grant execute on function public.mfa_gate(text), public.mfa_members(uuid), public.set_require_mfa(uuid, boolean), public.set_idle_minutes(uuid, integer), public.log_export(uuid) to authenticated;
grant execute on function public.status_ping() to anon, authenticated;
