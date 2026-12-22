-- StatXD OS — moving in: a business's people, what they owe, their bookings,
-- their stock and their team, brought over from spreadsheets and the systems
-- they're leaving (QuickBooks, Jobber, Tebra, Square, Mindbody). Every import
-- is one batch that can be undone, and every row it made is listed.

-- A balance brought over from the old system was income there, not here: the books post it to opening equity.
alter table public.invoices add column opening boolean not null default false;

create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  entity text not null check (entity in ('people', 'balances', 'appointments', 'items', 'staff')),
  file_name text not null default '' check (length(file_name) <= 200),
  source text not null default '' check (length(source) <= 40),
  rows_seen integer not null default 0,
  imported integer not null default 0,
  skipped integer not null default 0,
  errors jsonb not null default '[]',
  status text not null default 'done' check (status in ('done', 'undone')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create table public.import_rows (
  batch_id uuid not null references public.import_batches (id) on delete cascade,
  table_name text not null check (table_name in ('contacts', 'invoices', 'appointments', 'items', 'staff')),
  row_id uuid not null,
  primary key (batch_id, table_name, row_id)
);

alter table public.import_batches enable row level security;
alter table public.import_rows enable row level security;
create policy import_batches_read on public.import_batches for select to authenticated using (app.has_role(workspace_id, '{owner,manager}'));
revoke insert, update, delete on public.import_batches, public.import_rows from anon, authenticated;
create trigger audit after insert or update or delete on public.import_batches for each row execute function app.audit();

-- Find someone by phone, then email, then name; make them if asked and there's a name.
create or replace function app.import_person(p_ws uuid, r jsonb, p_create boolean, p_batch uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  id uuid;
  ph text := nullif(regexp_replace(coalesce(r ->> 'phone', ''), '[^0-9]', '', 'g'), '');
  em text := nullif(lower(trim(coalesce(r ->> 'email', ''))), '');
  fn text := nullif(trim(coalesce(r ->> 'first_name', '')), '');
  ln text := trim(coalesce(r ->> 'last_name', ''));
begin
  if ph ~ '^1[0-9]{10}$' then ph := substr(ph, 2); end if;
  if ph is not null and ph !~ '^[0-9]{10}$' then ph := null; end if;
  if fn is null and nullif(trim(coalesce(r ->> 'name', '')), '') is not null then
    fn := split_part(trim(r ->> 'name'), ' ', 1);
    ln := trim(substr(trim(r ->> 'name'), length(fn) + 1));
  end if;
  if ph is not null then select c.id into id from public.contacts c where c.workspace_id = p_ws and c.phone = ph order by c.created_at limit 1; end if;
  if id is null and em is not null then select c.id into id from public.contacts c where c.workspace_id = p_ws and lower(c.email) = em order by c.created_at limit 1; end if;
  if id is null and fn is not null then
    select c.id into id from public.contacts c where c.workspace_id = p_ws and lower(c.first_name) = lower(fn) and lower(c.last_name) = lower(ln) order by c.created_at limit 1;
  end if;
  if id is null and p_create and fn is not null then
    insert into public.contacts (workspace_id, first_name, last_name, phone, email)
    values (p_ws, left(fn, 60), left(ln, 60), ph, left(em, 120)) returning contacts.id into id;
    insert into public.import_rows (batch_id, table_name, row_id) values (p_batch, 'contacts', id);
  end if;
  return id;
end $$;

-- One chunk of rows into a batch (a new one, or one already started). Each row
-- stands alone: a bad row is reported and skipped, the rest go in.
create or replace function public.import_chunk(p_ws uuid, p_entity text, p_rows jsonb, p_batch uuid default null, p_file text default '', p_source text default '', p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; b uuid := p_batch; r jsonb; i integer := 0; n_ok integer := 0; n_skip integer := 0; errs jsonb := '[]';
  new_id uuid; who uuid; st uuid; sv public.services; t0 timestamptz; mins integer; status text; amt numeric; issued date; due date;
  ph text; em text; dup uuid; today date; inv uuid; rn integer;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can import'; end if;
  if p_entity not in ('people', 'balances', 'appointments', 'items', 'staff') then raise exception 'Unknown import'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'Send up to 500 rows at a time'; end if;
  today := (now() at time zone w.timezone)::date;
  if b is null then
    insert into public.import_batches (workspace_id, entity, file_name, source) values (p_ws, p_entity, left(coalesce(p_file, ''), 200), left(coalesce(p_source, ''), 40)) returning id into b;
  elsif not exists (select 1 from public.import_batches x where x.id = b and x.workspace_id = p_ws and x.entity = p_entity and x.status = 'done') then
    raise exception 'That import isn''t open';
  end if;
  -- Moving in isn't news: imported bookings don't send confirmation texts. Every row is still in the audit log.
  perform set_config('app.importing', 'on', true);

  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    -- Row numbers as the person's file has them, so "row 212" means something to them.
    rn := coalesce(case when r ->> '_row' ~ '^[0-9]{1,7}$' then (r ->> '_row')::integer end, p_offset + i);
    begin
      case p_entity
      when 'people' then
        ph := nullif(regexp_replace(coalesce(r ->> 'phone', ''), '[^0-9]', '', 'g'), '');
        if ph ~ '^1[0-9]{10}$' then ph := substr(ph, 2); end if;
        -- A bad phone or email doesn't keep the person out: it's left off and noted.
        if ph is not null and ph !~ '^[0-9]{10}$' then
          ph := null;
          errs := errs || jsonb_build_object('row', rn, 'message', 'Phone left off: it needs 10 digits', 'warn', true);
        end if;
        em := nullif(lower(trim(coalesce(r ->> 'email', ''))), '');
        if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
          em := null;
          errs := errs || jsonb_build_object('row', rn, 'message', 'Email left off: it doesn''t look like an address', 'warn', true);
        end if;
        if nullif(trim(coalesce(r ->> 'first_name', r ->> 'name', '')), '') is null then raise exception 'Every person needs a name'; end if;
        dup := null;
        if ph is not null then select c.id into dup from public.contacts c where c.workspace_id = p_ws and c.phone = ph limit 1; end if;
        if dup is null and em is not null then select c.id into dup from public.contacts c where c.workspace_id = p_ws and lower(c.email) = em limit 1; end if;
        if dup is not null then
          n_skip := n_skip + 1;
          errs := errs || jsonb_build_object('row', rn, 'message', 'Already here (same phone or email), so it was left as it is', 'skip', true);
          continue;
        end if;
        insert into public.contacts (workspace_id, first_name, last_name, phone, email, dob, address, notes, lang, tags)
        values (p_ws,
                left(coalesce(nullif(trim(r ->> 'first_name'), ''), split_part(trim(r ->> 'name'), ' ', 1)), 60),
                left(coalesce(nullif(trim(r ->> 'last_name'), ''), case when nullif(trim(r ->> 'first_name'), '') is null then trim(substr(trim(r ->> 'name'), length(split_part(trim(r ->> 'name'), ' ', 1)) + 1)) else '' end), 60),
                ph, left(em, 120), nullif(r ->> 'dob', '')::date, nullif(left(trim(coalesce(r ->> 'address', '')), 200), ''),
                left(coalesce(r ->> 'notes', ''), 2000), case when lower(coalesce(r ->> 'lang', '')) in ('es', 'spanish', 'español', 'espanol') then 'es' else 'en' end,
                coalesce((select array_agg(left(trim(x), 30)) from unnest(string_to_array(coalesce(r ->> 'tags', ''), ',')) x where trim(x) <> ''), '{}'))
        returning id into new_id;
        insert into public.import_rows values (b, 'contacts', new_id);

      when 'balances' then
        amt := round(nullif(r ->> 'amount', '')::numeric, 2);
        if amt is null or amt <= 0 then raise exception 'The amount owed needs to be more than zero'; end if;
        who := app.import_person(p_ws, r, true, b);
        if who is null then raise exception 'Couldn''t tell who owes this: add a name, phone or email'; end if;
        issued := coalesce(nullif(r ->> 'issued_on', '')::date, today);
        due := coalesce(nullif(r ->> 'due_on', '')::date, issued + 30);
        insert into public.invoices (workspace_id, kind, contact_id, status, issued_on, due_on, opening, notes)
        values (p_ws, 'invoice', who, 'open', issued, due, true, left(trim(concat_ws(' ', 'Brought over from ' || nullif(p_source, ''), case when nullif(r ->> 'number_ref', '') is not null then '(their #' || (r ->> 'number_ref') || ')' end)), 2000))
        returning id into inv;
        insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
        values (p_ws, inv, 'fee', left(coalesce(nullif(trim(r ->> 'description'), ''), 'Balance brought over'), 200), 1, amt);
        insert into public.import_rows values (b, 'invoices', inv);

      when 'appointments' then
        who := app.import_person(p_ws, r, true, b);
        if who is null then raise exception 'Couldn''t tell who the booking is for'; end if;
        if nullif(r ->> 'date', '') is null then raise exception 'The booking needs a date'; end if;
        t0 := ((r ->> 'date')::date + coalesce(nullif(r ->> 'time', '')::time, time '09:00')) at time zone w.timezone;
        sv := null;
        select * into sv from public.services s where s.workspace_id = p_ws and lower(s.name) = lower(trim(coalesce(r ->> 'service', ''))) limit 1;
        mins := coalesce(nullif(r ->> 'minutes', '')::integer, sv.minutes, 30);
        if mins < 5 or mins > 600 then raise exception 'The length should be between 5 minutes and 10 hours'; end if;
        st := null;
        select s.id into st from public.staff s where s.workspace_id = p_ws and s.active and (lower(s.name) = lower(trim(coalesce(r ->> 'staff', ''))) or lower(split_part(s.name, ' ', 1)) = lower(trim(coalesce(r ->> 'staff', '')))) limit 1;
        if st is null then select s.id into st from public.staff s where s.workspace_id = p_ws and s.active and s.bookable order by s.created_at limit 1; end if;
        if st is null then raise exception 'Add your team before bookings, so each booking has someone to go to'; end if;
        status := case
          when lower(coalesce(r ->> 'status', '')) ~ '(cancel)' then 'cancelled'
          when lower(coalesce(r ->> 'status', '')) ~ '(no.?show|missed)' then 'no_show'
          when lower(coalesce(r ->> 'status', '')) ~ '(complete|done|arrived|checked out|finished|paid)' then 'completed'
          when t0 < now() then 'completed'
          else 'booked' end;
        insert into public.appointments (workspace_id, contact_id, staff_id, service_id, title, starts_at, ends_at, status, source, price, notes)
        values (p_ws, who, st, sv.id, left(coalesce(case when sv.id is null then nullif(trim(r ->> 'service'), '') end, ''), 120), t0, t0 + make_interval(mins => mins), status, 'staff',
                coalesce(nullif(r ->> 'price', '')::numeric, sv.price, 0), left(coalesce(r ->> 'notes', ''), 2000))
        returning id into new_id;
        insert into public.import_rows values (b, 'appointments', new_id);

      when 'items' then
        if nullif(trim(coalesce(r ->> 'name', '')), '') is null then raise exception 'Every item needs a name'; end if;
        if exists (select 1 from public.items x where x.workspace_id = p_ws and (lower(x.name) = lower(trim(r ->> 'name')) or (nullif(r ->> 'sku', '') is not null and x.sku = r ->> 'sku'))) then
          n_skip := n_skip + 1;
          errs := errs || jsonb_build_object('row', rn, 'message', 'Already in your inventory, so it was left as it is', 'skip', true);
          continue;
        end if;
        insert into public.items (workspace_id, sku, name, category, unit, cost, price, on_hand, reorder_point, reorder_qty, sellable)
        values (p_ws, left(coalesce(r ->> 'sku', ''), 60), left(trim(r ->> 'name'), 80), left(coalesce(r ->> 'category', ''), 60), left(coalesce(nullif(r ->> 'unit', ''), 'each'), 20),
                greatest(coalesce(nullif(r ->> 'cost', '')::numeric, 0), 0), nullif(r ->> 'price', '')::numeric, coalesce(nullif(r ->> 'on_hand', '')::numeric, 0),
                coalesce(nullif(r ->> 'reorder_point', '')::numeric, 0), coalesce(nullif(r ->> 'reorder_qty', '')::numeric, 0),
                coalesce(nullif(r ->> 'price', '')::numeric, 0) > 0)
        returning id into new_id;
        insert into public.import_rows values (b, 'items', new_id);

      when 'staff' then
        if nullif(trim(coalesce(r ->> 'name', '')), '') is null then raise exception 'Every team member needs a name'; end if;
        if exists (select 1 from public.staff x where x.workspace_id = p_ws and lower(x.name) = lower(trim(r ->> 'name'))) then
          n_skip := n_skip + 1;
          errs := errs || jsonb_build_object('row', rn, 'message', 'Already on your team, so they were left as they are', 'skip', true);
          continue;
        end if;
        ph := nullif(regexp_replace(coalesce(r ->> 'phone', ''), '[^0-9]', '', 'g'), '');
        if ph ~ '^1[0-9]{10}$' then ph := substr(ph, 2); end if;
        insert into public.staff (workspace_id, name, title, phone, bookable)
        values (p_ws, left(trim(r ->> 'name'), 60), left(coalesce(r ->> 'title', ''), 60), case when ph ~ '^[0-9]{10}$' then ph end,
                coalesce(lower(coalesce(r ->> 'bookable', '')) not in ('no', 'false', 'n', '0'), true))
        returning id into new_id;
        insert into public.import_rows values (b, 'staff', new_id);
      end case;
      n_ok := n_ok + 1;
    exception
      when exclusion_violation then
        n_skip := n_skip + 1;
        errs := errs || jsonb_build_object('row', rn, 'message', 'It overlaps another booking for the same person on your team');
      when invalid_datetime_format or datetime_field_overflow then
        n_skip := n_skip + 1;
        errs := errs || jsonb_build_object('row', rn, 'message', 'A date or time couldn''t be read');
      when invalid_text_representation or numeric_value_out_of_range then
        n_skip := n_skip + 1;
        errs := errs || jsonb_build_object('row', rn, 'message', 'A number couldn''t be read');
      when check_violation then
        n_skip := n_skip + 1;
        errs := errs || jsonb_build_object('row', rn, 'message', 'Something in the row is too long or not allowed');
      when others then
        n_skip := n_skip + 1;
        errs := errs || jsonb_build_object('row', rn, 'message', left(sqlerrm, 160));
    end;
  end loop;

  perform set_config('app.importing', 'off', true);
  update public.import_batches x
     set rows_seen = x.rows_seen + i, imported = x.imported + n_ok, skipped = x.skipped + n_skip,
         errors = case when jsonb_array_length(x.errors) >= 500 then x.errors else x.errors || errs end
   where x.id = b;
  return jsonb_build_object('batch', b, 'imported', n_ok, 'skipped', n_skip, 'errors', errs);
end $$;

-- Undo an import: everything it made goes, except what has been used since (a
-- bill that's been paid on, a person with a visit). Those stay, and it says so.
create or replace function public.import_undo(p_batch uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.import_batches; r record; removed integer := 0; kept integer := 0;
begin
  select * into b from public.import_batches where id = p_batch;
  if b.id is null or not app.has_role(b.workspace_id, '{owner,manager}') then raise exception 'Only an owner or manager can undo an import'; end if;
  if b.status = 'undone' then raise exception 'That import was already undone'; end if;
  perform set_config('app.importing', 'on', true);
  for r in select * from public.import_rows x where x.batch_id = p_batch
            order by array_position(array['appointments', 'invoices', 'items', 'staff', 'contacts'], x.table_name) loop
    begin
      case r.table_name
      when 'appointments' then delete from public.appointments where id = r.row_id and workspace_id = b.workspace_id;
      when 'invoices' then
        if exists (select 1 from public.payments p where p.invoice_id = r.row_id) then raise exception 'used'; end if;
        delete from public.invoices where id = r.row_id and workspace_id = b.workspace_id;
      when 'items' then delete from public.items where id = r.row_id and workspace_id = b.workspace_id;
      when 'staff' then
        if exists (select 1 from public.appointments a where a.staff_id = r.row_id) then raise exception 'used'; end if;
        delete from public.staff where id = r.row_id and workspace_id = b.workspace_id;
      when 'contacts' then
        if exists (select 1 from public.appointments a where a.contact_id = r.row_id)
           or exists (select 1 from public.invoices i where i.contact_id = r.row_id)
           or exists (select 1 from public.messages m where m.contact_id = r.row_id) then raise exception 'used'; end if;
        delete from public.contacts where id = r.row_id and workspace_id = b.workspace_id;
      end case;
      removed := removed + 1;
    exception when others then
      kept := kept + 1;
    end;
  end loop;
  perform set_config('app.importing', 'off', true);
  update public.import_batches set status = 'undone' where id = p_batch;
  return jsonb_build_object('removed', removed, 'kept', kept);
end $$;

revoke all on function app.import_person(uuid, jsonb, boolean, uuid) from public, anon, authenticated;
revoke all on function public.import_chunk(uuid, text, jsonb, uuid, text, text, integer), public.import_undo(uuid) from public, anon;
grant execute on function public.import_chunk(uuid, text, jsonb, uuid, text, text, integer), public.import_undo(uuid) to authenticated;
