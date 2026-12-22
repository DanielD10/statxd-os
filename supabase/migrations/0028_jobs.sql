/* ═══════════════════════ contractors: job photos, payment schedules, change orders ═══════════════════════
   Photos from the job site, shrunk in the browser before they're sent, kept with the job and shared with
   the customer one by one. A contract billed in parts (a deposit at signing, a draw at each milestone,
   the rest at completion), with retainage held back on each draw when the contract calls for it and
   released at the end. Change orders priced against the contract, so everyone sees what it comes to.
*/

/* ─────────────── photos ─────────────── */

create table public.job_photos (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  job_id uuid not null references public.jobs (id) on delete cascade,
  stage text not null default 'during' check (stage in ('before', 'during', 'after', 'issue')),
  caption text not null default '' check (length(caption) <= 300),
  width integer not null check (width between 1 and 4000),
  height integer not null check (height between 1 and 4000),
  -- JPEG, re-encoded in the browser: at most 1,600 pixels on a side, and a small copy for the grid.
  bytes bytea not null check (octet_length(bytes) <= 2500000),
  thumb bytea not null check (octet_length(thumb) <= 250000),
  shared boolean not null default false,
  taken_at timestamptz not null default now(),
  taken_by uuid references auth.users (id) on delete set null,
  by_name text not null default ''
);
create index on public.job_photos (job_id, taken_at desc);
create index on public.job_photos (workspace_id);
alter table public.job_photos enable row level security;
create policy job_photos_read on public.job_photos for select to authenticated using (app.is_member(workspace_id));
-- The pictures themselves come through photo_get, one at a time; a list never drags them along.
revoke all on public.job_photos from anon, authenticated;
grant select (id, workspace_id, job_id, stage, caption, width, height, shared, taken_at, taken_by, by_name) on public.job_photos to authenticated;
-- Logged like everything else, without copying the picture into the log's comparison.
create or replace function app.audit_photo() returns trigger
language plpgsql security definer set search_path = '' as $$
declare ws uuid; rid uuid; keys text[];
begin
  if tg_op = 'DELETE' then ws := old.workspace_id; rid := old.id; else ws := new.workspace_id; rid := new.id; end if;
  if (current_setting('app.seeding', true) = 'on' and coalesce(current_setting('role', true), 'none') not in ('authenticated', 'anon'))
     or not exists (select 1 from public.workspaces w where w.id = ws) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    keys := array_remove(array[case when new.stage is distinct from old.stage then 'stage' end,
                               case when new.caption is distinct from old.caption then 'caption' end,
                               case when new.shared is distinct from old.shared then 'shared' end], null);
    if cardinality(keys) = 0 then return null; end if;
  end if;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (ws, auth.uid(), lower(tg_op), 'job_photos', rid::text, keys);
  return null;
end $$;
create trigger audit after insert or update or delete on public.job_photos for each row execute function app.audit_photo();

create or replace function app.is_jpeg(b bytea) returns boolean
language sql immutable set search_path = '' as $$
  select octet_length(b) > 3 and get_byte(b, 0) = 255 and get_byte(b, 1) = 216 and get_byte(b, 2) = 255
$$;

create or replace function public.photo_add(p_job uuid, p_stage text, p_caption text, p_width integer, p_height integer, p_bytes text, p_thumb text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare j public.jobs; b bytea; t bytea; v_id uuid;
begin
  select * into j from public.jobs where id = p_job;
  if j.id is null or not app.is_member(j.workspace_id) then raise exception 'Not allowed'; end if;
  if (select count(*) from public.job_photos where job_id = j.id) >= 400 then raise exception 'This job has 400 photos, the most it keeps. Remove some first.'; end if;
  begin
    b := decode(p_bytes, 'base64');
    t := decode(p_thumb, 'base64');
  exception when others then
    raise exception 'That photo didn''t come through. Try it again.';
  end;
  if not app.is_jpeg(b) or not app.is_jpeg(t) then raise exception 'Photos are saved as JPEG; that one isn''t.'; end if;
  if octet_length(b) > 2500000 then raise exception 'That photo is too big, even after shrinking.'; end if;
  insert into public.job_photos (workspace_id, job_id, stage, caption, width, height, bytes, thumb, taken_by, by_name)
  values (j.workspace_id, j.id, case when p_stage in ('before', 'during', 'after', 'issue') then p_stage else 'during' end,
          left(trim(coalesce(p_caption, '')), 300), p_width, p_height, b, t, auth.uid(), app.my_name(j.workspace_id))
  returning id into v_id;
  return v_id;
end $$;

-- One picture, for someone in the business: the full photo or its small copy, as base64.
create or replace function public.photo_get(p_photo uuid, p_thumb boolean default false)
returns text language plpgsql stable security definer set search_path = '' as $$
declare p public.job_photos;
begin
  select * into p from public.job_photos where id = p_photo;
  if p.id is null or not app.is_member(p.workspace_id) then return null; end if;
  return translate(encode(case when p_thumb then p.thumb else p.bytes end, 'base64'), E'\n', '');
end $$;

-- A caption, its stage, or whether the customer sees it. Whoever took it, or an owner or manager.
create or replace function public.photo_set(p_photo uuid, p_stage text, p_caption text, p_shared boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.job_photos;
begin
  select * into p from public.job_photos where id = p_photo;
  if p.id is null or not app.is_member(p.workspace_id) then raise exception 'Not allowed'; end if;
  if p.taken_by is distinct from auth.uid() and not app.has_role(p.workspace_id, '{owner,manager}') then raise exception 'Only whoever took it, or an owner or manager, changes a photo'; end if;
  update public.job_photos
     set stage = case when p_stage in ('before', 'during', 'after', 'issue') then p_stage else stage end,
         caption = coalesce(left(trim(p_caption), 300), caption),
         shared = coalesce(p_shared, shared)
   where id = p.id;
end $$;

create or replace function public.photo_remove(p_photo uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.job_photos;
begin
  select * into p from public.job_photos where id = p_photo;
  if p.id is null or not app.is_member(p.workspace_id) then raise exception 'Not allowed'; end if;
  if p.taken_by is distinct from auth.uid() and not app.has_role(p.workspace_id, '{owner,manager}') then raise exception 'Only whoever took it, or an owner or manager, removes a photo'; end if;
  delete from public.job_photos where id = p.id;
end $$;

-- On the customer's own page: the photos shared from their jobs.
create or replace function public.portal_photos(p_token text, p_session text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g jsonb;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not (g ? 'contact') then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'job', j.title, 'stage', p.stage, 'caption', p.caption, 'width', p.width, 'height', p.height, 'taken_at', p.taken_at)
                     order by j.created_at desc, p.taken_at)
      from public.job_photos p join public.jobs j on j.id = p.job_id
     where j.contact_id = (g ->> 'contact')::uuid and p.shared), '[]'::jsonb);
end $$;

create or replace function public.portal_photo(p_token text, p_session text, p_photo uuid, p_thumb boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare g jsonb; p public.job_photos;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not (g ? 'contact') then return null; end if;
  select ph.* into p from public.job_photos ph join public.jobs j on j.id = ph.job_id
   where ph.id = p_photo and ph.shared and j.contact_id = (g ->> 'contact')::uuid;
  if p.id is null then return null; end if;
  return translate(encode(case when p_thumb then p.thumb else p.bytes end, 'base64'), E'\n', '');
end $$;

/* ─────────────── payment schedules and retainage ─────────────── */

alter table public.invoices add column retainage_pct numeric(5, 2) not null default 0 check (retainage_pct between 0 and 20);
alter table public.invoices add column retainage_invoice_id uuid references public.invoices (id) on delete set null;
alter table public.invoices add column milestone_id uuid;
-- What a line is for, on a bill made from a payment schedule.
alter table public.invoice_lines add column role text check (role in ('draw', 'retainage', 'retainage_release'));

create table public.payment_milestones (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  estimate_id uuid not null references public.invoices (id) on delete cascade,
  position smallint not null check (position between 1 and 12),
  title text not null check (length(title) between 1 and 120),
  due text not null default 'milestone' check (due in ('signing', 'start', 'milestone', 'completion')),
  percent numeric(5, 2) not null check (percent > 0 and percent <= 100),
  invoice_id uuid references public.invoices (id) on delete set null,
  unique (estimate_id, position)
);
alter table public.invoices add constraint invoices_milestone_fk foreign key (milestone_id) references public.payment_milestones (id) on delete set null;
alter table public.payment_milestones enable row level security;
create policy payment_milestones_read on public.payment_milestones for select to authenticated using (app.is_member(workspace_id));
revoke insert, update, delete on public.payment_milestones from anon, authenticated;
create trigger audit after insert or update or delete on public.payment_milestones for each row execute function app.audit();

-- A percent as people write it: 40, 33.33, 7.5.
create or replace function app.pct_text(p numeric) returns text
language sql immutable set search_path = '' as $$
  select case when p = trunc(p) then trunc(p)::text else rtrim(rtrim(p::text, '0'), '.') end
$$;

-- Each part's dollars: its share of the contract, rounded to the cent, with the last part taking what
-- rounding left over, so the parts always add up to the contract.
create or replace function app.milestone_amounts(p_estimate uuid)
returns table (milestone_id uuid, amount numeric)
language sql stable set search_path = '' as $$
  with m as (
    select pm.id, pm.position, pm.percent, i.total,
           round(i.total * pm.percent / 100, 2) as share,
           pm.position = max(pm.position) over () as last
      from public.payment_milestones pm join public.invoices i on i.id = pm.estimate_id
     where pm.estimate_id = p_estimate)
  select m.id, case when m.last then m.total - coalesce((select sum(x.share) from m x where not x.last), 0) else m.share end from m
$$;

-- The schedule is part of what the customer signs, so it's set while the estimate is still open.
create or replace function public.schedule_set(p_estimate uuid, p_items jsonb, p_retainage numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare e public.invoices; it jsonb; n integer := 0; total numeric := 0;
begin
  select * into e from public.invoices where id = p_estimate;
  if e.id is null or not app.has_role(e.workspace_id, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  if e.kind <> 'estimate' then raise exception 'A payment schedule goes on an estimate'; end if;
  if e.change_order then raise exception 'A change order is billed when it''s accepted, not in parts'; end if;
  if e.status <> 'open' then raise exception 'That estimate was already %: its payment schedule is part of what was agreed', e.status; end if;
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_items, '[]'::jsonb)) > 8 then raise exception 'A schedule has at most 8 parts'; end if;
  if coalesce(p_retainage, 0) < 0 or coalesce(p_retainage, 0) > 20 then raise exception 'Retainage is between 0 and 20 percent'; end if;
  for it in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    if coalesce(trim(it ->> 'title'), '') = '' then raise exception 'Give each part a name'; end if;
    if coalesce((it ->> 'percent')::numeric, 0) <= 0 then raise exception 'Each part needs a percent above zero'; end if;
    total := total + (it ->> 'percent')::numeric;
  end loop;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) > 0 and total <> 100 then raise exception 'The parts add up to % percent. They need to add up to 100.', total; end if;
  delete from public.payment_milestones where estimate_id = e.id;
  for it in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    n := n + 1;
    insert into public.payment_milestones (workspace_id, estimate_id, position, title, due, percent)
    values (e.workspace_id, e.id, n, left(trim(it ->> 'title'), 120),
            case when it ->> 'due' in ('signing', 'start', 'milestone', 'completion') then it ->> 'due' else 'milestone' end, (it ->> 'percent')::numeric);
  end loop;
  update public.invoices set retainage_pct = case when n > 0 then coalesce(p_retainage, 0) else 0 end where id = e.id;
end $$;

-- One part of the contract, billed: a draw, less any retainage the contract holds back.
create or replace function app.bill_milestone(p_milestone uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare m public.payment_milestones; e public.invoices; amt numeric; held numeric; inv uuid; parts integer;
begin
  select * into m from public.payment_milestones where id = p_milestone for update;
  if m.invoice_id is not null then return m.invoice_id; end if;
  select * into e from public.invoices where id = m.estimate_id;
  select a.amount into amt from app.milestone_amounts(e.id) a where a.milestone_id = m.id;
  select count(*) into parts from public.payment_milestones where estimate_id = e.id;
  insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, due_on, notes, milestone_id)
  values (e.workspace_id, 'invoice', e.contact_id, e.job_id, 'open', 0, current_date + case when m.due = 'signing' then 0 else 15 end,
          'Part ' || m.position || ' of ' || parts || ' on estimate #' || e.number, m.id)
  returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable, role)
  values (e.workspace_id, inv, 'service',
          left(m.title || ': ' || app.pct_text(m.percent) || '% of the ' || to_char(e.total, 'FM$999,999,990.00') || ' contract (part ' || m.position || ' of ' || parts || ')', 200),
          1, amt, false, 'draw');
  if e.retainage_pct > 0 then
    held := round(amt * e.retainage_pct / 100, 2);
    if held > 0 then
      insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable, role)
      values (e.workspace_id, inv, 'fee', 'Retainage held, ' || app.pct_text(e.retainage_pct) || '%, paid at the end', 1, -held, false, 'retainage');
    end if;
  end if;
  update public.payment_milestones set invoice_id = inv where id = m.id;
  return inv;
end $$;

create or replace function public.milestone_bill(p_milestone uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare m public.payment_milestones; e public.invoices;
begin
  select * into m from public.payment_milestones where id = p_milestone;
  if m.id is null or not app.has_role(m.workspace_id, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  select * into e from public.invoices where id = m.estimate_id;
  if e.status <> 'accepted' then raise exception 'Bill the parts once the estimate is accepted'; end if;
  if m.invoice_id is not null then raise exception 'That part is already billed'; end if;
  if exists (select 1 from public.payment_milestones x where x.estimate_id = e.id and x.position < m.position and x.invoice_id is null) then
    raise exception 'Bill the parts in order: an earlier one isn''t billed yet';
  end if;
  return app.bill_milestone(m.id);
end $$;

-- What retainage has been held back on a contract's draws, and whether it's been billed back.
create or replace function app.retainage_held(p_estimate uuid) returns numeric
language sql stable set search_path = '' as $$
  select coalesce(-sum(l.qty * l.unit_price), 0)
    from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
    join public.payment_milestones m on m.id = i.milestone_id
   where m.estimate_id = p_estimate and l.role = 'retainage' and i.status <> 'void'
$$;

create or replace function public.retainage_release(p_estimate uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare e public.invoices; held numeric; inv uuid;
begin
  select * into e from public.invoices where id = p_estimate for update;
  if e.id is null or not app.has_role(e.workspace_id, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  if e.retainage_invoice_id is not null then raise exception 'The retainage was already billed'; end if;
  if exists (select 1 from public.payment_milestones where estimate_id = e.id and invoice_id is null) then raise exception 'Bill every part first; retainage is released at the end'; end if;
  held := app.retainage_held(e.id);
  if held <= 0 then raise exception 'No retainage was held on this contract'; end if;
  insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, due_on, notes)
  values (e.workspace_id, 'invoice', e.contact_id, e.job_id, 'open', 0, current_date + 30, 'Retainage on estimate #' || e.number)
  returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable, role)
  values (e.workspace_id, inv, 'service', 'Retainage held on the contract, released at completion', 1, held, false, 'retainage_release');
  update public.invoices set retainage_invoice_id = inv where id = e.id;
  return inv;
end $$;

-- An accepted estimate: billed in full, line for line, unless it carries a payment schedule; then the
-- parts due at signing are billed now and the rest as the work gets there. A job's value becomes what
-- was agreed: the contract, plus each change order as it's accepted.
create or replace function app.estimate_to_invoice(p_estimate uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare est public.invoices; inv uuid; m record; first_inv uuid;
begin
  select * into est from public.invoices where id = p_estimate and kind = 'estimate';
  if exists (select 1 from public.payment_milestones where estimate_id = est.id) then
    update public.invoices set status = 'accepted' where id = est.id;
    for m in select id from public.payment_milestones where estimate_id = est.id and due = 'signing' order by position loop
      inv := app.bill_milestone(m.id);
      first_inv := coalesce(first_inv, inv);
    end loop;
  else
    insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, due_on, notes)
    values (est.workspace_id, 'invoice', est.contact_id, est.job_id, 'open', est.tax_rate, current_date + 30,
            case when est.change_order then 'From change order #' else 'From estimate #' end || est.number)
    returning id into inv;
    insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable)
    select workspace_id, inv, kind, description, qty, unit_price, taxable from public.invoice_lines where invoice_id = p_estimate;
    update public.invoices set status = 'accepted' where id = p_estimate;
    first_inv := inv;
  end if;
  if est.job_id is not null then
    update public.jobs j set value = coalesce((select sum(x.total) from public.invoices x where x.job_id = j.id and x.kind = 'estimate' and x.status = 'accepted'), 0)
     where j.id = est.job_id;
  end if;
  return first_inv;
end $$;

-- Where a job's contract stands: what was agreed, what changed, what's billed, held back and paid.
create or replace function public.contract_view(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare j public.jobs; base public.invoices;
begin
  select * into j from public.jobs where id = p_job;
  if j.id is null or not app.is_member(j.workspace_id) then raise exception 'Not allowed'; end if;
  select * into base from public.invoices where job_id = j.id and kind = 'estimate' and not change_order and status in ('accepted', 'open')
   order by (status = 'accepted') desc, issued_on desc, number desc limit 1;
  return jsonb_build_object(
    'estimate', case when base.id is null then null else jsonb_build_object('id', base.id, 'number', base.number, 'status', base.status, 'total', base.total,
                       'retainage_pct', base.retainage_pct, 'retainage_invoice_id', base.retainage_invoice_id) end,
    'original', coalesce((select sum(total) from public.invoices where job_id = j.id and kind = 'estimate' and not change_order and status = 'accepted'), 0),
    'changes', coalesce((select sum(total) from public.invoices where job_id = j.id and kind = 'estimate' and change_order and status = 'accepted'), 0),
    'pending_changes', coalesce((select sum(total) from public.invoices where job_id = j.id and kind = 'estimate' and change_order and status = 'open'), 0),
    'billed', coalesce((select sum(l.qty * l.unit_price) from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
                         where i.job_id = j.id and i.kind = 'invoice' and i.status <> 'void' and coalesce(l.role, '') not in ('retainage', 'retainage_release')), 0)
              + coalesce((select sum(i.tax) from public.invoices i where i.job_id = j.id and i.kind = 'invoice' and i.status <> 'void'), 0),
    'held', case when base.id is null then 0 else app.retainage_held(base.id) end,
    'released', coalesce((select i.total from public.invoices i where i.id = base.retainage_invoice_id and i.status <> 'void'), 0),
    'collected', coalesce((select sum(i.paid) from public.invoices i where i.job_id = j.id and i.kind = 'invoice' and i.status <> 'void'), 0),
    'schedule', case when base.id is null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'position', m.position, 'title', m.title, 'due', m.due, 'percent', m.percent, 'amount', a.amount,
                                          'invoice_id', m.invoice_id, 'invoice_number', i.number, 'invoice_status', i.status, 'invoice_total', i.total, 'invoice_paid', i.paid)
                       order by m.position)
        from public.payment_milestones m join app.milestone_amounts(base.id) a on a.milestone_id = m.id
        left join public.invoices i on i.id = m.invoice_id
       where m.estimate_id = base.id), '[]'::jsonb) end);
end $$;

/* ─────────────── what the customer signs ─────────────── */

-- An estimate going out to sign carries its payment schedule; a change order shows what the contract
-- comes to with it.
create or replace function app.estimate_send_core(p_ws uuid, p_invoice uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.invoices; r public.form_requests; what text; title text; w public.workspaces; j text; agreed numeric; sched jsonb; body text;
begin
  select * into i from public.invoices where id = p_invoice and workspace_id = p_ws;
  if i.id is null or i.kind <> 'estimate' then raise exception 'Only an estimate goes out for signature'; end if;
  if i.contact_id is null then raise exception 'Pick who the estimate is for first'; end if;
  if i.total <= 0 then raise exception 'Add lines to the estimate first'; end if;
  if i.status <> 'open' then raise exception 'That estimate was already %', i.status; end if;
  select * into w from public.workspaces where id = p_ws;
  select jb.title into j from public.jobs jb where jb.id = i.job_id;
  what := case when i.change_order then 'change order' else 'estimate' end;
  title := case when i.change_order then 'Change order' else 'Estimate' end || ' #' || i.number;
  sched := coalesce((select jsonb_agg(jsonb_build_object('title', m.title, 'due', m.due, 'percent', m.percent, 'amount', a.amount) order by m.position)
                       from public.payment_milestones m join app.milestone_amounts(i.id) a on a.milestone_id = m.id where m.estimate_id = i.id), '[]'::jsonb);
  if i.change_order and i.job_id is not null then
    select coalesce(sum(x.total), 0) into agreed from public.invoices x where x.job_id = i.job_id and x.kind = 'estimate' and x.status = 'accepted';
    body := 'By signing, I accept this change order from ' || w.name || ' for ' || to_char(i.total, 'FM$999,999,990.00') || ', which brings the contract to '
         || to_char(agreed + i.total, 'FM$999,999,990.00') || ', and authorize the work it describes.';
  else
    body := 'By signing, I accept this ' || what || ' from ' || w.name || ' for ' || to_char(i.total, 'FM$999,999,990.00')
         || case when jsonb_array_length(sched) > 0 then ', paid on the schedule above,' else '' end || ' and authorize the work it describes.';
  end if;
  -- Only one live copy: an earlier one still waiting is called off.
  update public.form_requests set status = 'void' where invoice_id = i.id and status in ('sent', 'viewed');
  insert into public.form_requests (workspace_id, contact_id, kind, invoice_id, title, token, snapshot)
  values (p_ws, i.contact_id, 'estimate', i.id, title, app.new_token(),
          jsonb_build_object('name', title, 'kind', 'estimate', 'change_order', i.change_order, 'job', j, 'issued_on', i.issued_on, 'notes', i.notes,
                             'lines', coalesce((select jsonb_agg(jsonb_build_object('description', l.description, 'qty', l.qty, 'unit_price', l.unit_price, 'amount', round(l.qty * l.unit_price, 2)) order by l.id)
                                                 from public.invoice_lines l where l.invoice_id = i.id), '[]'),
                             'subtotal', i.subtotal, 'tax', i.tax, 'total', i.total,
                             'schedule', sched, 'retainage', i.retainage_pct,
                             'contract', case when i.change_order and i.job_id is not null then jsonb_build_object('before', agreed, 'after', agreed + i.total) end,
                             'body', body, 'needs_signature', true, 'fields', '[]'::jsonb))
  returning * into r;
  perform app.form_event(r.id, 'created', app.my_name(p_ws));
  return jsonb_build_object('id', r.id, 'token', r.token, 'title', r.title);
end $$;

create or replace function public.estimate_send(p_ws uuid, p_invoice uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  return app.estimate_send_core(p_ws, p_invoice);
end $$;

revoke all on function public.photo_add(uuid, text, text, integer, integer, text, text), public.photo_get(uuid, boolean), public.photo_set(uuid, text, text, boolean),
  public.photo_remove(uuid), public.schedule_set(uuid, jsonb, numeric), public.milestone_bill(uuid), public.retainage_release(uuid), public.contract_view(uuid) from public, anon;
grant execute on function public.photo_add(uuid, text, text, integer, integer, text, text), public.photo_get(uuid, boolean), public.photo_set(uuid, text, text, boolean),
  public.photo_remove(uuid), public.schedule_set(uuid, jsonb, numeric), public.milestone_bill(uuid), public.retainage_release(uuid), public.contract_view(uuid) to authenticated;
grant execute on function public.portal_photos(text, text), public.portal_photo(text, text, uuid, boolean) to anon, authenticated;

/* ─────────────── the demo ─────────────── */

-- The contractor demo's biggest booked job is billed in three parts with its deposit paid, and a
-- change order for rotted decking is out for the customer's signature.
create or replace function app.seed_jobs_extra(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare j public.jobs; est uuid; inv uuid; co uuid;
begin
  select * into j from public.jobs where workspace_id = ws and stage = 'scheduled' order by value desc limit 1;
  if j.id is null then return; end if;
  select id into est from public.invoices where job_id = j.id and kind = 'estimate' and status = 'accepted' limit 1;
  if est is null then return; end if;
  update public.invoices set status = 'open' where id = est;
  insert into public.payment_milestones (workspace_id, estimate_id, position, title, due, percent) values
    (ws, est, 1, 'Deposit, to order materials', 'signing', 30),
    (ws, est, 2, 'Tear-off done and decking passed', 'milestone', 40),
    (ws, est, 3, 'Final walk-through', 'completion', 30);
  inv := app.estimate_to_invoice(est);
  update public.invoices set issued_on = current_date - 9, due_on = current_date - 9 where id = inv;
  insert into public.payments (workspace_id, invoice_id, amount, method, received_at) select ws, inv, total, 'check', now() - interval '8 days' from public.invoices where id = inv;
  insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, issued_on, notes, change_order)
  values (ws, 'estimate', j.contact_id, j.id, 'open', 0.0825, current_date - 1, 'Found during the tear-off inspection', true)
  returning id into co;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable) values
    (ws, co, 'material', 'Replace rotted roof decking, 7/16 in OSB', 6, 68, true),
    (ws, co, 'labor', 'Labor to remove and replace decking', 6, 95, false);
  perform app.estimate_send_core(ws, co);
end $$;
