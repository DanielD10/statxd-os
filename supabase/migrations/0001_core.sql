-- StatXD OS — the core every business shares.
--
-- One database, many businesses. Every row belongs to a workspace, and
-- row-level security keeps each workspace's rows invisible to every
-- other: a bug in the app can't show one client another client's data,
-- because the database won't return it. On top of that, a role decides
-- what each person may see and change, and every write is logged.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists btree_gist with schema extensions;

create schema if not exists app;

-- The kinds of business. Each is the same core (people, schedule, stock,
-- billing, team) with the rooms that business needs switched on.
create type public.industry as enum ('clinic', 'restaurant', 'contractor', 'wellness', 'salon', 'auto', 'home_services', 'retail', 'oil_gas');
create type public.member_role as enum ('owner', 'manager', 'provider', 'front_desk', 'billing', 'staff');

/* ═══════════════════════ workspaces and people ═══════════════════════ */

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,40}$'),
  industry public.industry not null,
  timezone text not null default 'America/Chicago',
  phone text,
  address text,
  tax_rate numeric(6, 4) not null default 0.0825 check (tax_rate between 0 and 0.2),
  -- Opening hours by weekday (0 = Sunday): [[open, close], ...] in minutes, null when closed.
  hours jsonb not null default '[null,[480,1020],[480,1020],[480,1020],[480,1020],[480,1020],null]',
  -- What's been done toward HIPAA, by checklist key; real patient data waits on all of it.
  compliance jsonb not null default '{}',
  phi_enabled boolean not null default false,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null,
  name text not null default '',
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table public.platform_admins (user_id uuid primary key references auth.users (id) on delete cascade);

create table public.counters (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  value integer not null default 0,
  primary key (workspace_id, name)
);

-- Customers, clients and patients: one kind of record, named for the industry.
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  first_name text not null check (length(first_name) between 1 and 60),
  last_name text not null default '' check (length(last_name) <= 60),
  dob date,
  phone text check (phone is null or phone ~ '^[0-9]{10}$'),
  email text check (email is null or length(email) <= 120),
  address text check (address is null or length(address) <= 200),
  lang text not null default 'en' check (lang in ('en', 'es')),
  tags text[] not null default '{}',
  notes text not null default '' check (length(notes) <= 2000),
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.contacts (workspace_id, last_name, first_name);

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  name text not null check (length(name) between 1 and 60),
  title text not null default '',
  color text not null default '#72bbff',
  phone text,
  bookable boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Pay is HR's business only: owners and managers see this table, nobody else.
create table public.staff_pay (
  staff_id uuid primary key references public.staff (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  pay_type text not null default 'hourly' check (pay_type in ('hourly', 'salary', 'commission')),
  rate numeric(10, 2) not null default 0 check (rate >= 0)
);

/* ═══════════════════════ scheduling ═══════════════════════ */

create table public.services (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  category text not null default '',
  minutes integer not null check (minutes between 5 and 600),
  price numeric(10, 2) not null default 0 check (price >= 0),
  -- Only these staff take it; everyone when null.
  staff_ids uuid[],
  active boolean not null default true
);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete set null,
  staff_id uuid not null references public.staff (id) on delete cascade,
  service_id uuid references public.services (id) on delete set null,
  title text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'booked' check (status in ('booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show')),
  source text not null default 'staff' check (source in ('staff', 'phone', 'web', 'walk_in', 'aide')),
  price numeric(10, 2) not null default 0,
  notes text not null default '',
  invoice_id uuid,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  -- Nobody can be in two places at once: the database refuses a double booking.
  exclude using gist (staff_id with =, tstzrange(starts_at, ends_at) with &&) where (status not in ('cancelled', 'no_show'))
);
create index on public.appointments (workspace_id, starts_at);

/* ═══════════════════════ inventory ═══════════════════════ */

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  contact text not null default '',
  phone text,
  email text,
  lead_days integer not null default 3 check (lead_days between 0 and 120)
);

create table public.items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  sku text not null default '',
  name text not null check (length(name) between 1 and 80),
  category text not null default '',
  unit text not null default 'each',
  cost numeric(10, 2) not null default 0 check (cost >= 0),
  price numeric(10, 2) check (price is null or price >= 0),
  on_hand numeric(12, 3) not null default 0,
  reorder_point numeric(12, 3) not null default 0,
  reorder_qty numeric(12, 3) not null default 0,
  supplier_id uuid references public.suppliers (id) on delete set null,
  -- Lot numbers and expiry: vaccines, medicines, anything perishable or recallable.
  track_lots boolean not null default false,
  sellable boolean not null default false,
  active boolean not null default true
);
create index on public.items (workspace_id, name);

create table public.stock_lots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  item_id uuid not null references public.items (id) on delete cascade,
  lot text not null default '',
  expires_on date,
  qty numeric(12, 3) not null default 0 check (qty >= 0),
  received_at timestamptz not null default now()
);

-- Every change to stock is a row here; on-hand counts are kept from it by trigger.
create table public.stock_moves (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  item_id uuid not null references public.items (id) on delete cascade,
  lot_id uuid references public.stock_lots (id) on delete set null,
  qty numeric(12, 3) not null check (qty <> 0),
  reason text not null check (reason in ('receive', 'sale', 'use', 'adjust', 'waste', 'count', 'job', 'return')),
  ref_type text,
  ref_id uuid,
  note text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index on public.stock_moves (workspace_id, item_id, created_at desc);

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  supplier_id uuid references public.suppliers (id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'sent', 'received', 'cancelled')),
  ordered_at timestamptz,
  received_at timestamptz,
  total numeric(12, 2) not null default 0,
  notes text not null default '',
  created_at timestamptz not null default now()
);

create table public.purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  po_id uuid not null references public.purchase_orders (id) on delete cascade,
  item_id uuid not null references public.items (id) on delete cascade,
  qty numeric(12, 3) not null check (qty > 0),
  unit_cost numeric(10, 2) not null default 0,
  received_qty numeric(12, 3) not null default 0
);

/* ═══════════════════════ money ═══════════════════════ */

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  kind text not null default 'invoice' check (kind in ('invoice', 'sale', 'estimate')),
  contact_id uuid references public.contacts (id) on delete set null,
  job_id uuid,
  status text not null default 'open' check (status in ('draft', 'open', 'paid', 'void', 'accepted', 'declined')),
  issued_on date not null default current_date,
  due_on date,
  tax_rate numeric(6, 4) not null default 0,
  subtotal numeric(12, 2) not null default 0,
  tax numeric(12, 2) not null default 0,
  total numeric(12, 2) not null default 0,
  paid numeric(12, 2) not null default 0,
  stock_applied boolean not null default false,
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index on public.invoices (workspace_id, issued_on desc);

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  kind text not null default 'service' check (kind in ('service', 'item', 'labor', 'material', 'fee', 'membership')),
  description text not null check (length(description) between 1 and 200),
  qty numeric(12, 3) not null default 1 check (qty > 0),
  unit_price numeric(10, 2) not null default 0,
  taxable boolean not null default false,
  item_id uuid references public.items (id) on delete set null
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  method text not null default 'card' check (method in ('card', 'cash', 'check', 'insurance', 'other')),
  received_at timestamptz not null default now()
);

/* ═══════════════════════ people at work ═══════════════════════ */

create table public.time_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  staff_id uuid not null references public.staff (id) on delete cascade,
  clock_in timestamptz not null default now(),
  clock_out timestamptz,
  check (clock_out is null or clock_out > clock_in)
);

create table public.time_off (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  staff_id uuid not null references public.staff (id) on delete cascade,
  kind text not null check (kind in ('vacation', 'sick', 'bereavement', 'unpaid')),
  starts_on date not null,
  ends_on date not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'logged')),
  note text not null default '',
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);

-- Texts in and out, the front desk's and AIDE's.
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete set null,
  direction text not null check (direction in ('in', 'out')),
  body text not null check (length(body) <= 1600),
  by_aide boolean not null default false,
  created_at timestamptz not null default now()
);

/* ═══════════════════════ the audit log ═══════════════════════ */

-- Who changed what, and who opened which chart. Nobody can edit or delete it.
create table public.audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid,
  action text not null check (action in ('insert', 'update', 'delete', 'view')),
  table_name text not null,
  row_id text,
  changed text[],
  at timestamptz not null default now()
);
create index on public.audit_log (workspace_id, at desc);

/* ═══════════════════════ who may do what ═══════════════════════ */

create or replace function app.role_in(ws uuid) returns public.member_role
language sql stable security definer set search_path = '' as $$
  select m.role from public.members m where m.workspace_id = ws and m.user_id = auth.uid()
$$;

create or replace function app.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.workspace_id = ws and m.user_id = auth.uid())
$$;

create or replace function app.has_role(ws uuid, roles public.member_role[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.workspace_id = ws and m.user_id = auth.uid() and m.role = any (roles))
$$;

create or replace function app.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid())
$$;

/* ═══════════════════════ bookkeeping triggers ═══════════════════════ */

create or replace function app.next_number(ws uuid, counter text) returns integer
language sql security definer set search_path = '' as $$
  insert into public.counters as c (workspace_id, name, value) values (ws, counter, 1001)
  on conflict (workspace_id, name) do update set value = c.value + 1
  returning value
$$;

create or replace function app.number_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.number is null then
    new.number := app.next_number(new.workspace_id, tg_table_name || case when to_jsonb(new) ->> 'kind' = 'estimate' then '-estimate' else '' end);
  end if;
  return new;
end $$;

create trigger number_invoice before insert on public.invoices for each row execute function app.number_row();
create trigger number_po before insert on public.purchase_orders for each row execute function app.number_row();

-- Stock counts follow their moves, so on-hand can never drift from history.
create or replace function app.apply_move() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.items set on_hand = on_hand + new.qty where id = new.item_id;
  if new.lot_id is not null then
    update public.stock_lots set qty = qty + new.qty where id = new.lot_id;
  end if;
  return new;
end $$;
create trigger apply_move after insert on public.stock_moves for each row execute function app.apply_move();

create or replace function app.recalc_invoice(inv uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_sub numeric; v_taxable numeric; v_rate numeric;
begin
  select coalesce(sum(l.qty * l.unit_price), 0), coalesce(sum(l.qty * l.unit_price) filter (where l.taxable), 0)
    into v_sub, v_taxable from public.invoice_lines l where l.invoice_id = inv;
  select i.tax_rate into v_rate from public.invoices i where i.id = inv;
  update public.invoices
     set subtotal = round(v_sub, 2), tax = round(v_taxable * v_rate, 2), total = round(v_sub + v_taxable * v_rate, 2)
   where id = inv;
end $$;

create or replace function app.lines_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.recalc_invoice(coalesce(new.invoice_id, old.invoice_id));
  return null;
end $$;
create trigger invoice_lines_total after insert or update or delete on public.invoice_lines for each row execute function app.lines_changed();

-- A sale takes its products off the shelf once, when it's paid.
create or replace function app.apply_sale_stock(inv uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare l record; ws uuid;
begin
  select workspace_id into ws from public.invoices where id = inv and not stock_applied for update;
  if ws is null then return; end if;
  for l in select * from public.invoice_lines where invoice_id = inv and item_id is not null loop
    perform app.take_stock(l.item_id, l.qty, 'sale', 'invoice', inv);
  end loop;
  update public.invoices set stock_applied = true where id = inv;
end $$;

create or replace function app.payment_applied() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.invoices;
begin
  update public.invoices i
     set paid = (select coalesce(sum(amount), 0) from public.payments p where p.invoice_id = i.id)
   where i.id = new.invoice_id
  returning * into inv;
  if inv.paid >= inv.total and inv.total > 0 and inv.status in ('open', 'draft') then
    update public.invoices set status = 'paid' where id = inv.id;
    perform app.apply_sale_stock(inv.id);
  end if;
  return new;
end $$;
create trigger payment_applied after insert on public.payments for each row execute function app.payment_applied();

/* ═══════════════════════ the audit trigger ═══════════════════════ */

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  n jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  o jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  ws uuid := coalesce(n ->> 'workspace_id', o ->> 'workspace_id', case when tg_table_name = 'workspaces' then coalesce(n ->> 'id', o ->> 'id') end)::uuid;
  keys text[];
begin
  -- Demo resets don't log, and neither does a workspace being deleted along with its log.
  -- Only the database itself can seed: a signed-in session that sets the flag is still logged.
  if ws is null
     or (current_setting('app.seeding', true) = 'on' and coalesce(current_setting('role', true), 'none') not in ('authenticated', 'anon'))
     or not exists (select 1 from public.workspaces w where w.id = ws) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(k.key order by k.key) into keys
      from jsonb_each(n) k where k.value is distinct from (o -> k.key);
    if keys is null then return null; end if;
  end if;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed)
  values (ws, auth.uid(), lower(tg_op), tg_table_name, coalesce(n ->> 'id', o ->> 'id', n ->> 'staff_id', o ->> 'staff_id', n ->> 'user_id', o ->> 'user_id'), keys);
  return null;
end $$;

/* ═══════════════════════ row-level security ═══════════════════════ */

alter table public.workspaces enable row level security;
create policy workspaces_read on public.workspaces for select to authenticated using (app.is_member(id) or app.is_platform_admin());
create policy workspaces_update on public.workspaces for update to authenticated
  using (app.has_role(id, '{owner,manager}')) with check (app.has_role(id, '{owner,manager}'));

alter table public.members enable row level security;
create policy members_read on public.members for select to authenticated using (app.is_member(workspace_id));
create policy members_change on public.members for update to authenticated
  using (app.has_role(workspace_id, '{owner}')) with check (app.has_role(workspace_id, '{owner}'));
create policy members_remove on public.members for delete to authenticated
  using (app.has_role(workspace_id, '{owner}') and user_id <> auth.uid());

alter table public.platform_admins enable row level security;
create policy platform_admins_self on public.platform_admins for select to authenticated using (user_id = auth.uid());

alter table public.counters enable row level security;

alter table public.audit_log enable row level security;
create policy audit_read on public.audit_log for select to authenticated using (app.has_role(workspace_id, '{owner,manager}'));

alter table public.staff_pay enable row level security;
create policy staff_pay_all on public.staff_pay for all to authenticated
  using (app.has_role(workspace_id, '{owner,manager}')) with check (app.has_role(workspace_id, '{owner,manager}'));

-- Everyone in the business works these; only owners and managers delete.
do $$
declare t text;
begin
  foreach t in array array['contacts', 'staff', 'services', 'appointments', 'suppliers', 'items', 'stock_lots', 'purchase_orders', 'purchase_order_lines', 'time_entries', 'time_off', 'messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(workspace_id))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.is_member(workspace_id))', t || '_add', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.is_member(workspace_id)) with check (app.is_member(workspace_id))', t || '_edit', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_role(workspace_id, ''{owner,manager}''))', t || '_delete', t);
  end loop;
end $$;

-- Stock history is append-only: corrections are new moves, never edits.
alter table public.stock_moves enable row level security;
create policy stock_moves_read on public.stock_moves for select to authenticated using (app.is_member(workspace_id));
create policy stock_moves_add on public.stock_moves for insert to authenticated with check (app.is_member(workspace_id));

-- Money: everyone sees it; the front desk, billing, managers and owners handle it.
do $$
declare t text;
begin
  foreach t in array array['invoices', 'invoice_lines', 'payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(workspace_id))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.has_role(workspace_id, ''{owner,manager,billing,front_desk,staff,provider}''))', t || '_add', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing,front_desk}'')) with check (app.has_role(workspace_id, ''{owner,manager,billing,front_desk}''))', t || '_edit', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing}''))', t || '_delete', t);
  end loop;
end $$;

-- Time off is approved by owners and managers only.
drop policy time_off_edit on public.time_off;
create policy time_off_edit on public.time_off for update to authenticated
  using (app.has_role(workspace_id, '{owner,manager}')) with check (app.has_role(workspace_id, '{owner,manager}'));

do $$
declare t text;
begin
  foreach t in array array['workspaces', 'members', 'contacts', 'staff', 'staff_pay', 'services', 'appointments', 'suppliers', 'items', 'stock_lots', 'stock_moves', 'purchase_orders', 'purchase_order_lines', 'invoices', 'invoice_lines', 'payments', 'time_entries', 'time_off'] loop
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;

grant usage on schema app to authenticated;
grant execute on all functions in schema app to authenticated;
