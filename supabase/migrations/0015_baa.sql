-- StatXD OS — StatXD's own business associate agreements. Real patient data
-- can't be switched on, AIDE can't see it, and patients can't be texted or
-- emailed until the vendor that would carry it has signed with StatXD.

create table public.vendor_agreements (
  vendor text primary key check (vendor in ('supabase', 'vercel', 'anthropic', 'twilio', 'paubox')),
  covers text not null,
  status text not null default 'needed' check (status in ('needed', 'requested', 'signed')),
  signed_on date,
  note text not null default '' check (length(note) <= 500),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.vendor_agreements (vendor, covers) values
  ('supabase', 'database'), ('vercel', 'hosting'), ('anthropic', 'ai'), ('twilio', 'texting'), ('paubox', 'email');

alter table public.vendor_agreements enable row level security;
create policy vendor_agreements_read on public.vendor_agreements for select to authenticated using (app.is_platform_admin());
revoke insert, update, delete on public.vendor_agreements from anon, authenticated;
create trigger audit after insert or update or delete on public.vendor_agreements for each row execute function app.audit();

create or replace function app.baa(p_covers text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.vendor_agreements where covers = p_covers and status = 'signed')
$$;

-- Which kinds of patient data have a signed agreement behind them. Anyone signed in may ask; it's yes or no only.
create or replace function public.baa_ready()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_object_agg(covers, status = 'signed') from public.vendor_agreements
$$;
grant execute on function public.baa_ready() to authenticated;

create or replace function public.set_vendor_agreement(p_vendor text, p_status text, p_signed_on date, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_platform_admin() then raise exception 'Only StatXD can record its agreements'; end if;
  if p_status = 'signed' and p_signed_on is null then raise exception 'Give the date it was signed'; end if;
  update public.vendor_agreements
     set status = p_status, signed_on = case when p_status = 'signed' then p_signed_on end, note = left(coalesce(p_note, ''), 500), updated_at = now(), updated_by = auth.uid()
   where vendor = p_vendor;
  if not found then raise exception 'Unknown vendor'; end if;
  -- Without a signed database and hosting agreement, no clinic keeps real patient data switched on.
  if p_status <> 'signed' and p_vendor in ('supabase', 'vercel') then
    update public.workspaces set phi_enabled = false where phi_enabled;
  end if;
end $$;

-- The workspace guard learns one more rule: real patient data needs StatXD's database and hosting agreements signed.
create or replace function app.guard_phi() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.phi_enabled and not old.phi_enabled and not (app.baa('database') and app.baa('hosting')) then
    raise exception 'StatXD''s agreements with its database and hosting providers aren''t signed yet, so real patient data stays off';
  end if;
  return new;
end $$;
create trigger guard_phi before update on public.workspaces for each row execute function app.guard_phi();
