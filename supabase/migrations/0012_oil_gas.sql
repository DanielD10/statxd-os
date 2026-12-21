-- StatXD OS — oil and gas. An operator's side: fields, leases, wells and the
-- pumper's daily gauge sheet, rolled up into production, water cut, uptime,
-- declines and what the barrels are worth after royalty and severance tax.
-- A service company's side: equipment, crews and field tickets the company
-- man signs on location, turned into invoices. And fields of your own on
-- anything, for whatever else a business tracks.

/* ═══════════════════════ fields of your own ═══════════════════════ */

create table public.custom_fields (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  entity text not null check (entity in ('contacts', 'jobs', 'wells', 'leases', 'well_readings', 'equipment', 'field_tickets')),
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(label) between 1 and 60),
  kind text not null default 'text' check (kind in ('text', 'number', 'date', 'choice', 'yes_no')),
  unit text not null default '' check (length(unit) <= 16),
  options text[] not null default '{}',
  position integer not null default 0,
  active boolean not null default true,
  unique (workspace_id, entity, key)
);

alter table public.contacts add column custom jsonb not null default '{}';
alter table public.jobs add column custom jsonb not null default '{}';

/* ═══════════════════════ the operator: fields, leases, wells ═══════════════════════ */

create table public.oil_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- The prices the owner wants production valued at; nothing here is a market quote.
  oil_price numeric(8, 2) not null default 0 check (oil_price >= 0),
  gas_price numeric(8, 3) not null default 0 check (gas_price >= 0),
  -- Texas production taxes: 4.6% of oil's market value, 7.5% of gas's, plus the oil-field cleanup fees.
  oil_tax_rate numeric(6, 4) not null default 0.046,
  gas_tax_rate numeric(6, 4) not null default 0.075,
  oil_fee_bbl numeric(8, 5) not null default 0.00625,
  gas_fee_mcf numeric(8, 6) not null default 0.000667,
  -- Barrels of oil equivalent: six mcf of gas to a barrel.
  boe_mcf numeric(4, 1) not null default 6
);

create table public.oil_fields (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  formation text not null default '',
  county text not null default '',
  state text not null default 'TX',
  unique (workspace_id, name)
);

create table public.leases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  field_id uuid references public.oil_fields (id) on delete set null,
  name text not null check (length(name) between 1 and 80),
  -- The Railroad Commission's lease number (or gas ID) and district.
  rrc_number text not null default '',
  district text not null default '',
  county text not null default '',
  state text not null default 'TX',
  royalty numeric(7, 6) not null default 0.25 check (royalty between 0 and 1),
  working_interest numeric(7, 6) not null default 1 check (working_interest between 0 and 1),
  net_revenue_interest numeric(7, 6) not null default 0.75 check (net_revenue_interest between 0 and 1),
  oil_purchaser text not null default '',
  gas_purchaser text not null default '',
  active boolean not null default true,
  notes text not null default '' check (length(notes) <= 2000),
  custom jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table public.wells (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  lease_id uuid not null references public.leases (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  -- API number: state, county, unique well, and an optional sidetrack.
  api text check (api is null or api ~ '^[0-9]{2}-[0-9]{3}-[0-9]{5}(-[0-9]{2})?$'),
  kind text not null default 'oil' check (kind in ('oil', 'gas', 'injection', 'disposal', 'water_supply')),
  status text not null default 'producing' check (status in ('permitted', 'drilling', 'completing', 'producing', 'shut_in', 'temp_abandoned', 'plugged')),
  lift text not null default 'rod_pump' check (lift in ('flowing', 'rod_pump', 'esp', 'gas_lift', 'plunger', 'none')),
  spud_on date,
  first_production_on date,
  total_depth integer check (total_depth is null or total_depth between 0 and 40000),
  lateral_ft integer check (lateral_ft is null or lateral_ft between 0 and 30000),
  latitude numeric(9, 6) check (latitude is null or latitude between -90 and 90),
  longitude numeric(9, 6) check (longitude is null or longitude between -180 and 180),
  -- Whose route it's on.
  pumper_id uuid references public.staff (id) on delete set null,
  notes text not null default '' check (length(notes) <= 2000),
  custom jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on public.wells (workspace_id, lease_id);

-- The gauge sheet: one row a well a day, for the 24 hours ending that morning.
create table public.well_readings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  well_id uuid not null references public.wells (id) on delete cascade,
  day date not null,
  oil_bbl numeric(10, 2) not null default 0 check (oil_bbl >= 0),
  gas_mcf numeric(10, 2) not null default 0 check (gas_mcf >= 0),
  water_bbl numeric(10, 2) not null default 0 check (water_bbl >= 0),
  tubing_psi integer check (tubing_psi is null or tubing_psi between 0 and 20000),
  casing_psi integer check (casing_psi is null or casing_psi between 0 and 20000),
  choke integer check (choke is null or choke between 0 and 128),
  hours_on numeric(4, 1) not null default 24 check (hours_on between 0 and 24),
  down_reason text not null default '' check (down_reason in ('', 'power', 'pump', 'flowline', 'weather', 'workover', 'market', 'frozen', 'testing', 'other')),
  note text not null default '' check (length(note) <= 300),
  custom jsonb not null default '{}',
  recorded_by uuid default auth.uid(),
  recorded_at timestamptz not null default now(),
  unique (well_id, day)
);
create index on public.well_readings (workspace_id, day);

/* ═══════════════════════ the service company: equipment and field tickets ═══════════════════════ */

create table public.equipment (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  kind text not null default '',
  unit_number text not null default '',
  rate_hour numeric(10, 2) not null default 0 check (rate_hour >= 0),
  rate_day numeric(10, 2) not null default 0 check (rate_day >= 0),
  status text not null default 'ready' check (status in ('ready', 'in_use', 'down', 'retired')),
  meter_hours numeric(10, 1) not null default 0,
  service_every numeric(10, 1) not null default 0 check (service_every >= 0),
  last_service_hours numeric(10, 1) not null default 0,
  notes text not null default '' check (length(notes) <= 2000),
  custom jsonb not null default '{}'
);

create table public.field_tickets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  contact_id uuid references public.contacts (id) on delete set null,
  lease_id uuid references public.leases (id) on delete set null,
  lease_name text not null default '' check (length(lease_name) <= 80),
  well_name text not null default '' check (length(well_name) <= 80),
  work_on date not null default current_date,
  description text not null default '' check (length(description) <= 1000),
  po_number text not null default '' check (length(po_number) <= 40),
  afe text not null default '' check (length(afe) <= 40),
  status text not null default 'draft' check (status in ('draft', 'signed', 'invoiced', 'void')),
  signed_name text,
  signed_at timestamptz,
  invoice_id uuid references public.invoices (id) on delete set null,
  subtotal numeric(12, 2) not null default 0,
  custom jsonb not null default '{}',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create trigger number_ticket before insert on public.field_tickets for each row execute function app.number_row();
create index on public.field_tickets (workspace_id, work_on desc);

create table public.field_ticket_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  ticket_id uuid not null references public.field_tickets (id) on delete cascade,
  kind text not null check (kind in ('labor', 'equipment', 'material', 'other')),
  staff_id uuid references public.staff (id) on delete set null,
  equipment_id uuid references public.equipment (id) on delete set null,
  item_id uuid references public.items (id) on delete set null,
  description text not null check (length(description) between 1 and 200),
  qty numeric(10, 2) not null check (qty > 0),
  unit text not null default 'hr' check (unit in ('hr', 'day', 'ea', 'bbl', 'gal', 'ft', 'job')),
  rate numeric(10, 2) not null default 0 check (rate >= 0),
  amount numeric(12, 2) generated always as (round(qty * rate, 2)) stored
);
create index on public.field_ticket_lines (ticket_id);

-- A signed ticket is the record both companies agreed to: its lines don't change.
create or replace function app.ticket_lines_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare t uuid := coalesce(new.ticket_id, old.ticket_id); st text;
begin
  select status into st from public.field_tickets where id = t;
  if st is not null and st <> 'draft' and current_setting('app.seeding', true) is distinct from 'on' then
    raise exception 'This ticket is signed. Void it and write a new one to change it';
  end if;
  update public.field_tickets set subtotal = coalesce((select sum(amount) from public.field_ticket_lines where ticket_id = t), 0) where id = t;
  return null;
end $$;
create trigger ticket_lines_total after insert or update or delete on public.field_ticket_lines for each row execute function app.ticket_lines_changed();

/* ═══════════════════════ who does what ═══════════════════════ */

do $$
declare t text;
begin
  -- Set up by owners and managers, read by everyone.
  foreach t in array array['custom_fields', 'oil_settings', 'oil_fields', 'leases', 'wells'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(workspace_id))', t || '_read', t);
    execute format('create policy %I on public.%I for all to authenticated using (app.has_role(workspace_id, ''{owner,manager}'')) with check (app.has_role(workspace_id, ''{owner,manager}''))', t || '_leads', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
  -- The pumper's readings, the crew's tickets and the trucks: everyone on the team works these.
  foreach t in array array['well_readings', 'equipment', 'field_tickets', 'field_ticket_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(workspace_id))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.is_member(workspace_id))', t || '_add', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.is_member(workspace_id)) with check (app.is_member(workspace_id))', t || '_edit', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_role(workspace_id, ''{owner,manager}''))', t || '_delete', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;
-- Ticket status moves only through ticket_action, so a crew can't mark its own work invoiced;
-- and once signed, what the ticket says stays as it was signed.
revoke update on public.field_tickets from authenticated;
grant update (contact_id, lease_id, lease_name, well_name, work_on, description, po_number, afe, custom) on public.field_tickets to authenticated;
create or replace function app.ticket_locked() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status <> 'draft' and current_setting('app.seeding', true) is distinct from 'on'
     and (new.contact_id, new.lease_id, new.lease_name, new.well_name, new.work_on, new.description, new.po_number, new.afe)
         is distinct from (old.contact_id, old.lease_id, old.lease_name, old.well_name, old.work_on, old.description, old.po_number, old.afe) then
    raise exception 'This ticket is signed. Void it and write a new one to change it';
  end if;
  return new;
end $$;
create trigger ticket_locked before update on public.field_tickets for each row execute function app.ticket_locked();

/* ═══════════════════════ the gauge sheet ═══════════════════════ */

-- A day's readings for any number of wells in one go; a well already gauged that day is corrected.
create or replace function public.log_readings(p_ws uuid, p_day date, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare r jsonb; n integer := 0; w public.workspaces; num numeric;
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  select * into w from public.workspaces where id = p_ws;
  if p_day > (now() at time zone w.timezone)::date then raise exception 'That day hasn''t happened yet'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if not exists (select 1 from public.wells where id = (r ->> 'well_id')::uuid and workspace_id = p_ws) then raise exception 'That well isn''t in this business'; end if;
    insert into public.well_readings (workspace_id, well_id, day, oil_bbl, gas_mcf, water_bbl, tubing_psi, casing_psi, choke, hours_on, down_reason, note, custom, recorded_by)
    values (p_ws, (r ->> 'well_id')::uuid, p_day, coalesce(nullif(r ->> 'oil', '')::numeric, 0), coalesce(nullif(r ->> 'gas', '')::numeric, 0),
            coalesce(nullif(r ->> 'water', '')::numeric, 0), nullif(r ->> 'tubing', '')::integer, nullif(r ->> 'casing', '')::integer,
            nullif(r ->> 'choke', '')::integer, coalesce(nullif(r ->> 'hours', '')::numeric, 24), coalesce(r ->> 'reason', ''),
            left(coalesce(r ->> 'note', ''), 300), coalesce(r -> 'custom', '{}'), auth.uid())
    on conflict (well_id, day) do update set
      oil_bbl = excluded.oil_bbl, gas_mcf = excluded.gas_mcf, water_bbl = excluded.water_bbl, tubing_psi = excluded.tubing_psi, casing_psi = excluded.casing_psi,
      choke = excluded.choke, hours_on = excluded.hours_on, down_reason = excluded.down_reason, note = excluded.note, custom = excluded.custom,
      recorded_by = excluded.recorded_by, recorded_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

/* ═══════════════════════ production, rolled up ═══════════════════════ */

-- Totals, the daily line, each well, lease and field, what it's worth, and
-- what needs a look: a well that dropped, went down, made more water or wasn't gauged.
create or replace function public.production_report(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; s public.oil_settings; days integer; pf date; pt date; yday date; result jsonb;
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  select * into w from public.workspaces where id = p_ws;
  select * into s from public.oil_settings where workspace_id = p_ws;
  if s.workspace_id is null then s.oil_price := 0; s.gas_price := 0; s.oil_tax_rate := 0.046; s.gas_tax_rate := 0.075; s.oil_fee_bbl := 0.00625; s.gas_fee_mcf := 0.000667; s.boe_mcf := 6; end if;
  days := p_to - p_from + 1;
  pt := p_from - 1;
  pf := p_from - days;
  yday := (now() at time zone w.timezone)::date - 1;

  with rd as (
    select r.*, wl.name as well, wl.kind, wl.status, wl.lease_id, l.name as lease, l.field_id, l.royalty, l.net_revenue_interest as nri, f.name as field
      from public.well_readings r join public.wells wl on wl.id = r.well_id join public.leases l on l.id = wl.lease_id
      left join public.oil_fields f on f.id = l.field_id
     where r.workspace_id = p_ws and r.day between least(pf, yday - 8) and greatest(p_to, yday)),
  prod as (select * from rd where kind in ('oil', 'gas')),
  cur as (select * from prod where day between p_from and p_to),
  prev as (select * from prod where day between pf and pt),
  per_well as (
    select wl.id, wl.name, wl.kind, wl.status, wl.lift, l.name as lease, f.name as field,
           coalesce(sum(c.oil_bbl), 0) as oil, coalesce(sum(c.gas_mcf), 0) as gas, coalesce(sum(c.water_bbl), 0) as water, count(c.id) as readings,
           coalesce(avg(c.hours_on), 0) as hours,
           (select coalesce(sum(p.oil_bbl + p.gas_mcf / s.boe_mcf), 0) / greatest(count(p.id), 1) from prev p where p.well_id = wl.id) as prev_boe_day,
           (select count(p.id) from prev p where p.well_id = wl.id) as prev_readings
      from public.wells wl join public.leases l on l.id = wl.lease_id left join public.oil_fields f on f.id = l.field_id
      left join cur c on c.well_id = wl.id
     where wl.workspace_id = p_ws and wl.kind in ('oil', 'gas') and wl.status not in ('plugged', 'permitted')
     group by wl.id, wl.name, wl.kind, wl.status, wl.lift, l.name, f.name),
  -- Yesterday against each well's own week before it.
  y as (select * from prod where day = yday),
  wk as (select well_id, avg(oil_bbl) as oil, avg(gas_mcf) as gas, avg(case when oil_bbl + water_bbl > 0 then water_bbl / (oil_bbl + water_bbl) end) as wc, avg(casing_psi) as csg
           from prod where day between yday - 7 and yday - 1 and hours_on > 0 group by well_id),
  flags as (
    select wl.id as well_id, wl.name, 'missing' as kind, 'Not gauged for ' || to_char(yday, 'Mon FMDD') as said, 1 as rank
      from public.wells wl where wl.workspace_id = p_ws and wl.kind in ('oil', 'gas') and wl.status = 'producing' and not exists (select 1 from y where y.well_id = wl.id)
    union all
    select y.well_id, y.well, 'down', 'Down ' || rtrim(rtrim((24 - y.hours_on)::text, '0'), '.') || ' hours' || case when y.down_reason <> '' then ' (' || replace(y.down_reason, '_', ' ') || ')' else '' end, 2
      from y where y.hours_on < 24
    union all
    select y.well_id, y.well, 'drop',
           case when y.kind = 'gas' then 'Gas ' || round(y.gas_mcf) || ' mcf, down ' || round(100 - 100 * y.gas_mcf / wk.gas) || '% from its week''s average of ' || round(wk.gas)
                else 'Oil ' || round(y.oil_bbl) || ' bbl, down ' || round(100 - 100 * y.oil_bbl / wk.oil) || '% from its week''s average of ' || round(wk.oil) end, 3
      from y join wk on wk.well_id = y.well_id
     where y.hours_on >= 20 and ((y.kind = 'oil' and wk.oil >= 5 and y.oil_bbl < 0.75 * wk.oil) or (y.kind = 'gas' and wk.gas >= 30 and y.gas_mcf < 0.75 * wk.gas))
    union all
    select y.well_id, y.well, 'water', 'Water cut ' || round(100 * y.water_bbl / (y.oil_bbl + y.water_bbl)) || '%, up from ' || round(100 * wk.wc) || '%', 4
      from y join wk on wk.well_id = y.well_id
     where y.oil_bbl + y.water_bbl > 0 and wk.wc is not null and y.water_bbl / (y.oil_bbl + y.water_bbl) - wk.wc > 0.1
    union all
    select y.well_id, y.well, 'pressure', 'Casing ' || y.casing_psi || ' psi against ' || round(wk.csg) || ' through the week', 5
      from y join wk on wk.well_id = y.well_id
     where y.casing_psi is not null and wk.csg > 50 and abs(y.casing_psi - wk.csg) / wk.csg > 0.3)
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'days', days, 'yesterday', yday,
    'prices', jsonb_build_object('oil', s.oil_price, 'gas', s.gas_price, 'oil_tax', s.oil_tax_rate, 'gas_tax', s.gas_tax_rate, 'boe_mcf', s.boe_mcf),
    'totals', (select jsonb_build_object('oil', coalesce(sum(oil_bbl), 0), 'gas', coalesce(sum(gas_mcf), 0), 'water', coalesce(sum(water_bbl), 0),
                                         'boe', coalesce(sum(oil_bbl + gas_mcf / s.boe_mcf), 0), 'uptime', coalesce(avg(hours_on) / 24, 0), 'readings', count(*),
                                         'days', count(distinct day)) from cur),
    'previous', (select jsonb_build_object('oil', coalesce(sum(oil_bbl), 0), 'gas', coalesce(sum(gas_mcf), 0), 'water', coalesce(sum(water_bbl), 0),
                                           'boe', coalesce(sum(oil_bbl + gas_mcf / s.boe_mcf), 0), 'days', count(distinct day)) from prev),
    'disposed', (select coalesce(sum(water_bbl), 0) from rd where kind in ('disposal', 'injection') and day between p_from and p_to),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'oil', d.oil, 'gas', d.gas, 'water', d.water) order by d.day)
                         from (select g.day::date as day, coalesce(sum(c.oil_bbl), 0) as oil, coalesce(sum(c.gas_mcf), 0) as gas, coalesce(sum(c.water_bbl), 0) as water
                                 from generate_series(p_from, p_to, interval '1 day') g(day) left join cur c on c.day = g.day::date group by 1) d), '[]'),
    'wells', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind, 'status', status, 'lift', lift, 'lease', lease, 'field', field,
                                                           'oil', oil, 'gas', gas, 'water', water, 'readings', readings, 'uptime', hours / 24,
                                                           'boe_day', case when readings > 0 then (oil + gas / s.boe_mcf) / readings else 0 end,
                                                           'prev_boe_day', case when prev_readings > 0 then prev_boe_day end,
                                                           'water_cut', case when oil + water > 0 then water / (oil + water) end,
                                                           'gor', case when oil > 0 then gas * 1000 / oil end)
                                        order by oil + gas / s.boe_mcf desc, name) from per_well), '[]'),
    'leases', coalesce((select jsonb_agg(jsonb_build_object('id', x.lease_id, 'name', x.lease, 'field', x.field, 'oil', x.oil, 'gas', x.gas, 'water', x.water,
                                                            'gross', x.gross, 'royalty', x.gross * x.royalty, 'tax', x.tax, 'net', (x.gross - x.tax) * x.nri)
                                         order by x.gross desc, x.lease)
                          from (select lease_id, lease, field, royalty, nri, sum(oil_bbl) as oil, sum(gas_mcf) as gas, sum(water_bbl) as water,
                                       sum(oil_bbl) * s.oil_price + sum(gas_mcf) * s.gas_price as gross,
                                       sum(oil_bbl) * (s.oil_price * s.oil_tax_rate + s.oil_fee_bbl) + sum(gas_mcf) * (s.gas_price * s.gas_tax_rate + s.gas_fee_mcf) as tax
                                  from cur group by lease_id, lease, field, royalty, nri) x), '[]'),
    'fields', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(field, 'No field'), 'oil', oil, 'gas', gas, 'water', water) order by oil desc)
                          from (select field, sum(oil_bbl) as oil, sum(gas_mcf) as gas, sum(water_bbl) as water from cur group by field) x), '[]'),
    'downtime', coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'hours', hours) order by hours desc)
                            from (select coalesce(nullif(down_reason, ''), 'not given') as reason, sum(24 - hours_on) as hours from cur where hours_on < 24 group by 1) x), '[]'),
    'flags', coalesce((select jsonb_agg(jsonb_build_object('well_id', well_id, 'name', name, 'kind', kind, 'text', said) order by rank, name) from flags), '[]'),
    'custom', coalesce((select jsonb_agg(jsonb_build_object('key', cf.key, 'label', cf.label, 'unit', cf.unit,
                                                             'total', (select coalesce(sum((c.custom ->> cf.key)::numeric), 0) from cur c where jsonb_typeof(c.custom -> cf.key) = 'number'),
                                                             'avg', (select avg((c.custom ->> cf.key)::numeric) from cur c where jsonb_typeof(c.custom -> cf.key) = 'number')) order by cf.position, cf.label)
                          from public.custom_fields cf where cf.workspace_id = p_ws and cf.entity = 'well_readings' and cf.kind = 'number' and cf.active), '[]'))
  into result;
  return result;
end $$;

/* ═══════════════════════ field tickets ═══════════════════════ */

-- On location: the company man reads the ticket and signs. Equipment hours and materials go on the books.
create or replace function app.ticket_sign(p_ticket uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.field_tickets; l record;
begin
  select * into t from public.field_tickets where id = p_ticket for update;
  if t.status <> 'draft' then raise exception 'Only a draft ticket can be signed'; end if;
  if not exists (select 1 from public.field_ticket_lines where ticket_id = t.id) then raise exception 'Add the work to the ticket before it''s signed'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type the name of the person signing'; end if;
  update public.field_tickets set status = 'signed', signed_name = trim(p_name), signed_at = now() where id = t.id;
  for l in select * from public.field_ticket_lines where ticket_id = t.id loop
    if l.kind = 'equipment' and l.equipment_id is not null then
      update public.equipment set meter_hours = meter_hours + case l.unit when 'hr' then l.qty when 'day' then l.qty * 12 else 0 end where id = l.equipment_id;
    elsif l.kind = 'material' and l.item_id is not null then
      perform app.take_stock(l.item_id, l.qty, 'job', 'ticket', t.id);
    end if;
  end loop;
end $$;

-- A signed ticket becomes the customer's invoice, net 30, with the ticket, lease, well, PO and AFE on it.
create or replace function app.ticket_invoice(p_ticket uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare t public.field_tickets; w public.workspaces; inv uuid; today date;
begin
  select * into t from public.field_tickets where id = p_ticket for update;
  if t.status <> 'signed' then raise exception 'Only a signed ticket can be invoiced'; end if;
  if t.contact_id is null then raise exception 'Pick who the ticket is billed to'; end if;
  select * into w from public.workspaces where id = t.workspace_id;
  today := (now() at time zone w.timezone)::date;
  insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on, due_on, notes)
  values (t.workspace_id, 'invoice', t.contact_id, 'open', w.tax_rate, today, today + 30,
          'Field ticket ' || t.number || coalesce(', ' || nullif(t.lease_name, ''), '') || coalesce(', ' || nullif(t.well_name, ''), '')
          || coalesce(', PO ' || nullif(t.po_number, ''), '') || coalesce(', AFE ' || nullif(t.afe, ''), '') || ', worked ' || to_char(t.work_on, 'Mon FMDD, YYYY'))
  returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable)
  select t.workspace_id, inv, case kind when 'labor' then 'labor' when 'equipment' then 'service' when 'material' then 'material' else 'fee' end,
         left(description || ' (' || rtrim(rtrim(qty::text, '0'), '.') || ' ' || unit || ')', 200), 1, amount, true
    from public.field_ticket_lines where ticket_id = t.id and amount > 0;
  update public.field_tickets set status = 'invoiced', invoice_id = inv where id = t.id;
  return inv;
end $$;

create or replace function public.ticket_action(p_ticket uuid, p_kind text, p_data jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare t public.field_tickets; l record;
begin
  select * into t from public.field_tickets where id = p_ticket for update;
  if t.id is null or not app.is_member(t.workspace_id) then raise exception 'Not allowed'; end if;
  case p_kind
    when 'sign' then
      perform app.ticket_sign(t.id, p_data ->> 'name');
    when 'invoice' then
      if not app.has_role(t.workspace_id, '{owner,manager,billing}') then raise exception 'Billing makes invoices'; end if;
      return app.ticket_invoice(t.id);
    when 'void' then
      if not app.has_role(t.workspace_id, '{owner,manager}') then raise exception 'Only owners and managers void tickets'; end if;
      if t.status = 'invoiced' then raise exception 'This ticket has an invoice. Void the invoice first'; end if;
      if t.status = 'signed' then
        for l in select * from public.field_ticket_lines where ticket_id = t.id loop
          if l.kind = 'equipment' and l.equipment_id is not null then
            update public.equipment set meter_hours = greatest(meter_hours - case l.unit when 'hr' then l.qty when 'day' then l.qty * 12 else 0 end, 0) where id = l.equipment_id;
          elsif l.kind = 'material' and l.item_id is not null then
            insert into public.stock_moves (workspace_id, item_id, qty, reason, ref_type, ref_id, note) values (t.workspace_id, l.item_id, l.qty, 'return', 'ticket', t.id, 'Ticket voided');
          end if;
        end loop;
      end if;
      update public.field_tickets set status = 'void' where id = t.id;
    else
      raise exception 'Unknown ticket action %', p_kind;
  end case;
  return t.id;
end $$;

-- Work by customer, hours on each unit, crew hours, and what's signed but not billed.
create or replace function public.field_report(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  with t as (select * from public.field_tickets where workspace_id = p_ws and status in ('signed', 'invoiced') and work_on between p_from and p_to),
       ln as (select l.* from public.field_ticket_lines l join t on t.id = l.ticket_id)
  select jsonb_build_object(
    'tickets', (select count(*) from t),
    'billed', (select coalesce(sum(subtotal), 0) from t),
    'unbilled', (select jsonb_build_object('count', count(*), 'amount', coalesce(sum(subtotal), 0)) from public.field_tickets where workspace_id = p_ws and status = 'signed'),
    'drafts', (select count(*) from public.field_tickets where workspace_id = p_ws and status = 'draft'),
    'customers', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'tickets', x.n, 'amount', x.amount) order by x.amount desc)
                             from (select coalesce(trim(c.first_name || ' ' || c.last_name), 'No customer') as name, count(*) as n, sum(t.subtotal) as amount
                                     from t left join public.contacts c on c.id = t.contact_id group by 1) x), '[]'),
    'equipment', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'unit_number', e.unit_number, 'status', e.status,
                                                               'hours', coalesce(h.hours, 0), 'amount', coalesce(h.amount, 0),
                                                               'use', coalesce(h.hours, 0) / ((p_to - p_from + 1) * 10.0),
                                                               'service_due', e.service_every > 0 and e.meter_hours - e.last_service_hours >= e.service_every,
                                                               'hours_to_service', case when e.service_every > 0 then e.service_every - (e.meter_hours - e.last_service_hours) end)
                                            order by coalesce(h.hours, 0) desc, e.name)
                             from public.equipment e
                             left join (select equipment_id, sum(case unit when 'hr' then qty when 'day' then qty * 12 else 0 end) as hours, sum(amount) as amount
                                          from ln where kind = 'equipment' group by 1) h on h.equipment_id = e.id
                            where e.workspace_id = p_ws and e.status <> 'retired'), '[]'),
    'crew', coalesce((select jsonb_agg(jsonb_build_object('name', s.name, 'hours', x.hours, 'amount', x.amount) order by x.hours desc)
                        from (select staff_id, sum(qty) as hours, sum(amount) as amount from ln where kind = 'labor' and unit = 'hr' and staff_id is not null group by 1) x
                        join public.staff s on s.id = x.staff_id), '[]'))
  into result;
  return result;
end $$;
