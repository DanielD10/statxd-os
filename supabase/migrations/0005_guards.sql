-- StatXD OS — guards: what a signed-in person can't change, even with
-- permission to edit the row. Migrations and the nightly demo reset run
-- as the database itself and pass straight through.

create or replace function app.from_api() returns boolean language sql stable as $$
  select coalesce(current_setting('role', true), 'none') in ('authenticated', 'anon')
$$;

/* ═══════════════════════ HIPAA readiness ═══════════════════════ */

-- Every item has to be done, and stay done, before real patient data goes in.
create or replace function app.compliance_keys() returns text[] language sql immutable as $$
  select array['baa_database', 'baa_hosting', 'baa_vendors', 'mfa', 'risk_assessment', 'policies', 'backups']
$$;

create or replace function app.guard_workspace() returns trigger
language plpgsql security definer set search_path = '' as $$
declare left_to_do integer;
begin
  if not app.from_api() then return new; end if;
  if new.id is distinct from old.id or new.is_demo is distinct from old.is_demo or new.industry is distinct from old.industry then
    raise exception 'That can''t be changed here';
  end if;
  if old.is_demo and (new.name is distinct from old.name or new.slug is distinct from old.slug or new.phi_enabled) then
    raise exception 'The demo keeps its name, web address and privacy settings';
  end if;
  if (new.compliance is distinct from old.compliance or new.phi_enabled is distinct from old.phi_enabled)
     and not app.has_role(old.id, '{owner}')
     -- StatXD itself may switch real patient data off (never on), when one of its own agreements lapses.
     and not (app.is_platform_admin() and not new.phi_enabled and new.compliance is not distinct from old.compliance) then
    raise exception 'Only the owner can change compliance settings';
  end if;
  if new.phi_enabled and not old.phi_enabled then
    select count(*) into left_to_do from unnest(app.compliance_keys()) k where coalesce(new.compliance -> k ->> 'at', '') = '';
    if left_to_do > 0 then raise exception 'Finish the compliance checklist first (% left)', left_to_do; end if;
  end if;
  return new;
end $$;
create trigger guard before update on public.workspaces for each row execute function app.guard_workspace();

-- Ticking an item records who and when; unticking one turns real patient data back off.
create or replace function public.set_compliance(p_ws uuid, p_key text, p_done boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c jsonb;
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner can change compliance settings'; end if;
  if not p_key = any (app.compliance_keys()) then raise exception 'Unknown checklist item'; end if;
  update public.workspaces
     set compliance = case when p_done then compliance || jsonb_build_object(p_key, jsonb_build_object('at', now(), 'by', auth.uid())) else compliance - p_key end,
         phi_enabled = phi_enabled and p_done
   where id = p_ws
  returning compliance into c;
  return c;
end $$;

/* ═══════════════════════ members ═══════════════════════ */

-- A business always has an owner.
create or replace function app.guard_members() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not app.from_api() or not exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner')
     and not exists (select 1 from public.members m where m.workspace_id = old.workspace_id and m.role = 'owner' and m.user_id <> old.user_id) then
    raise exception 'Make someone else an owner first';
  end if;
  if tg_op = 'UPDATE' and (new.workspace_id <> old.workspace_id or new.user_id <> old.user_id) then
    raise exception 'That can''t be changed here';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger guard before update or delete on public.members for each row execute function app.guard_members();

/* ═══════════════════════ the clinic's work queue ═══════════════════════ */

-- Refills waiting and notes left unsigned, across every patient: what the
-- clinic's Today page and refill queue read. Logged like a chart opening.
create or replace function public.clinic_queue(p_ws uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.member_role := app.role_in(p_ws); clinical boolean; result jsonb;
begin
  if r is null or r not in ('owner', 'provider', 'front_desk', 'billing') then raise exception 'Your role can''t open charts'; end if;
  clinical := r in ('owner', 'provider');
  result := jsonb_build_object(
    'refills', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'contact_id', f.contact_id, 'patient', trim(c.first_name || ' ' || c.last_name),
                                          'medication', f.medication, 'pharmacy', f.pharmacy, 'question', f.question, 'source', f.source, 'created_at', f.created_at)
                       order by f.created_at)
        from public.refill_requests f join public.contacts c on c.id = f.contact_id
       where f.workspace_id = p_ws and f.status = 'with_nurse'), '[]'),
    'unsigned', case when clinical then coalesce((
      select jsonb_agg(jsonb_build_object('encounter_id', e.id, 'contact_id', e.contact_id, 'patient', trim(c.first_name || ' ' || c.last_name),
                                          'visit_type', e.visit_type, 'started_at', e.started_at, 'provider', s.name)
                       order by e.started_at)
        from public.encounters e join public.contacts c on c.id = e.contact_id left join public.staff s on s.id = e.provider_id
       where e.workspace_id = p_ws and e.status = 'open'), '[]') else '[]'::jsonb end);
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed)
  values (p_ws, auth.uid(), 'view', 'clinic_queue', null, case when clinical then '{refills,unsigned}'::text[] else '{refills}'::text[] end);
  return result;
end $$;

-- Just the counts, for the menu badges: no names, nothing to log.
create or replace function public.clinic_counts(p_ws uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when app.role_in(p_ws) in ('owner', 'provider', 'front_desk', 'billing') then jsonb_build_object(
    'refills', (select count(*) from public.refill_requests f where f.workspace_id = p_ws and f.status = 'with_nurse'),
    'unsigned', case when app.role_in(p_ws) in ('owner', 'provider') then (select count(*) from public.encounters e where e.workspace_id = p_ws and e.status = 'open') else 0 end)
  else '{}'::jsonb end
$$;

/* ═══════════════════════ who can call what ═══════════════════════ */

-- The app schema is the engine room. Signed-in people reach it only through
-- the four checks that row security asks about themselves.
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on function app.is_member(uuid), app.has_role(uuid, public.member_role[]), app.role_in(uuid), app.is_platform_admin() to authenticated;
