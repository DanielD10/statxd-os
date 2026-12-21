-- StatXD OS — getting people in: the platform admin, client workspaces,
-- invite links, and the shared demo accounts.
--
-- Accounts are created here, inside the database, so onboarding works
-- without email delivery or a service-role key anywhere in the app: an
-- invite link carries a one-time token, and accepting it creates the
-- login and the membership in one transaction.

create table app.settings (key text primary key, value text not null);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role public.member_role not null,
  -- Only the hash is kept; the link itself is shown once, to whoever made it.
  token_hash text not null unique,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.invitations enable row level security;
create policy invitations_read on public.invitations for select to authenticated
  using (app.has_role(workspace_id, '{owner,manager}') or app.is_platform_admin());
create trigger audit after insert or update or delete on public.invitations for each row execute function app.audit();

create table public.demo_accounts (
  industry public.industry primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- How the demo starts every night, whatever visitors change in its settings.
  hours jsonb,
  phone text,
  address text
);
alter table public.demo_accounts enable row level security;

/* ═══════════════════════ accounts ═══════════════════════ */

create or replace function app.create_auth_user(p_email text, p_password text, p_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := gen_random_uuid(); em text := lower(trim(p_email));
begin
  if length(coalesce(p_password, '')) < 10 then raise exception 'Use a password of at least 10 characters'; end if;
  if exists (select 1 from auth.users where email = em) then raise exception 'An account with that email already exists. Sign in instead.'; end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
          extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}', jsonb_build_object('name', p_name), now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text, jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true), 'email', now(), now(), now());
  return uid;
end $$;

/* ═══════════════════════ the platform admin ═══════════════════════ */

-- The first admin, once: needs the setup code whose hash was stored at install.
create or replace function public.bootstrap_admin(p_code text, p_email text, p_password text, p_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare h text; uid uuid;
begin
  if exists (select 1 from public.platform_admins) then raise exception 'Setup is already done. Sign in.'; end if;
  select value into h from app.settings where key = 'setup_code_hash';
  if h is null or extensions.crypt(coalesce(p_code, ''), h) <> h then raise exception 'That setup code isn''t right'; end if;
  uid := app.create_auth_user(p_email, p_password, p_name);
  insert into public.platform_admins (user_id) values (uid);
  return uid;
end $$;

create or replace function public.setup_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.platform_admins)
$$;

/* ═══════════════════════ workspaces and invites ═══════════════════════ */

create or replace function app.new_token() returns text
language sql volatile set search_path = '' as $$
  select encode(extensions.gen_random_bytes(24), 'hex')
$$;

create or replace function app.hash_token(t text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(t, 'sha256'), 'hex')
$$;

-- A new client: the platform admin sets up their workspace and gets the owner's invite link.
create or replace function public.create_workspace(p_name text, p_industry public.industry, p_slug text, p_owner_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ws uuid; tok text := app.new_token();
begin
  if not app.is_platform_admin() then raise exception 'Only the platform admin creates workspaces'; end if;
  insert into public.workspaces (name, slug, industry) values (trim(p_name), lower(trim(p_slug)), p_industry) returning id into ws;
  insert into public.invitations (workspace_id, email, role, token_hash) values (ws, lower(trim(p_owner_email)), 'owner', app.hash_token(tok));
  return jsonb_build_object('workspace_id', ws, 'token', tok);
end $$;

create or replace function public.create_invite(p_ws uuid, p_email text, p_role public.member_role)
returns text language plpgsql security definer set search_path = '' as $$
declare tok text := app.new_token(); w public.workspaces;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not (app.has_role(p_ws, '{owner,manager}') or app.is_platform_admin()) then raise exception 'Not allowed'; end if;
  if w.is_demo then raise exception 'Invites are turned off in the demo'; end if;
  if p_role = 'owner' and not (app.has_role(p_ws, '{owner}') or app.is_platform_admin()) then raise exception 'Only an owner can invite an owner'; end if;
  insert into public.invitations (workspace_id, email, role, token_hash) values (p_ws, lower(trim(p_email)), p_role, app.hash_token(tok));
  return tok;
end $$;

create or replace function public.invite_info(p_token text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('workspace', w.name, 'industry', w.industry, 'email', i.email, 'role', i.role,
                            'valid', i.accepted_at is null and i.expires_at > now(),
                            'has_account', exists (select 1 from auth.users u where u.email = i.email))
    from public.invitations i join public.workspaces w on w.id = i.workspace_id
   where i.token_hash = app.hash_token(p_token)
$$;

-- New people set a password here; someone already signed in just joins.
create or replace function public.accept_invite(p_token text, p_password text default null, p_name text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.invitations; uid uuid := auth.uid(); w public.workspaces;
begin
  select * into i from public.invitations where token_hash = app.hash_token(p_token) for update;
  if i.id is null or i.accepted_at is not null or i.expires_at < now() then raise exception 'This invite link has expired or been used'; end if;
  if uid is not null then
    if (select lower(email) from auth.users where id = uid) <> i.email then raise exception 'This invite is for %', i.email; end if;
  elsif exists (select 1 from auth.users u where lower(u.email) = i.email) then
    raise exception 'Sign in as % first, then open the link again', i.email;
  else
    uid := app.create_auth_user(i.email, p_password, p_name);
  end if;
  insert into public.members (workspace_id, user_id, role, name) values (i.workspace_id, uid, i.role, coalesce(nullif(trim(p_name), ''), split_part(i.email, '@', 1)))
  on conflict (workspace_id, user_id) do update set role = excluded.role;
  update public.invitations set accepted_at = now() where id = i.id;
  select * into w from public.workspaces where id = i.workspace_id;
  return jsonb_build_object('email', i.email, 'slug', w.slug);
end $$;

-- What the signed-in person can open, for the workspace switcher.
create or replace function public.my_workspaces()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'slug', w.slug, 'industry', w.industry, 'role', m.role, 'is_demo', w.is_demo) order by w.name), '[]')
    from public.members m join public.workspaces w on w.id = m.workspace_id
   where m.user_id = auth.uid()
$$;

/* ═══════════════════════ the demo ═══════════════════════ */

-- Anyone may open a demo, through the app's server, which holds the demo
-- password (only its hash is stored here). Putting the login back the way
-- it was first means a visitor who changed the email or password can't
-- lock the next one out.
create or replace function public.demo_prepare(p_industry public.industry, p_password text)
returns text language plpgsql security definer set search_path = '' as $$
declare d public.demo_accounts; h text := (select value from app.settings where key = 'demo_password_hash');
begin
  if h is null or extensions.crypt(coalesce(p_password, ''), h) <> h then raise exception 'The demo isn''t set up'; end if;
  select * into d from public.demo_accounts where industry = p_industry;
  if d.user_id is null then raise exception 'No demo for that industry yet'; end if;
  update auth.users set email = d.email, email_change = '', email_change_token_new = '',
         encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now()
   where id = d.user_id;
  if to_regclass('auth.mfa_factors') is not null then
    execute 'delete from auth.mfa_factors where user_id = $1' using d.user_id;
  end if;
  return d.email;
end $$;

revoke execute on function app.create_auth_user(text, text, text) from public, anon, authenticated;
grant execute on function public.bootstrap_admin(text, text, text, text), public.setup_open(), public.invite_info(text), public.accept_invite(text, text, text), public.demo_prepare(public.industry, text) to anon, authenticated;
