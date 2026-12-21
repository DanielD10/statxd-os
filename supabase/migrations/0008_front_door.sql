-- StatXD OS — the front door. Each business can turn on a public page where
-- customers book a visit, order ahead for pickup, or ask for an estimate.
-- The public never reads a row directly: these functions take exactly what
-- the page needs and hand back only what the customer should see.

alter table public.workspaces add column public_page boolean not null default false;
alter table public.orders add column pickup_at timestamptz, add column phone text check (phone is null or phone ~ '^[0-9]{10}$');
alter table public.jobs add column source text not null default 'staff' check (source in ('staff', 'phone', 'web', 'referral', 'aide')),
  -- What's being worked on: the vehicle at an auto shop, the unit or system for home services.
  add column asset text not null default '' check (length(asset) <= 120);

-- Which businesses take bookings into open times, and which take requests for work.
create or replace function app.books_online(w public.workspaces) returns boolean language sql immutable as $$
  select w.industry in ('wellness', 'salon', 'auto') or (w.industry = 'clinic' and (w.phi_enabled or w.is_demo))
$$;
create or replace function app.takes_requests(i public.industry) returns boolean language sql immutable as $$
  select i in ('contractor', 'home_services')
$$;

-- Open to the public: on when the business says so. The demos always are.
create or replace function app.storefront_ws(p_slug text) returns public.workspaces
language sql stable security definer set search_path = '' as $$
  select w from public.workspaces w where w.slug = p_slug and (w.public_page or w.is_demo)
$$;

/** A phone number as ten digits, or null. */
create or replace function app.phone10(p text) returns text language sql immutable as $$
  select case when length(d) = 10 then d when length(d) = 11 and left(d, 1) = '1' then substr(d, 2) end
    from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as d) x
$$;

-- When someone who does the service is free on a day: start times, and who.
create or replace function app.free_slots(p_ws uuid, p_service uuid, p_day date)
returns table (starts_at timestamptz, staff uuid[])
language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; s public.services; h jsonb; t integer; close_m integer; step integer; st timestamptz; en timestamptz;
begin
  select * into w from public.workspaces where id = p_ws;
  select * into s from public.services sv where sv.id = p_service and sv.workspace_id = p_ws and sv.active;
  if s.id is null then return; end if;
  h := w.hours -> extract(dow from p_day)::integer;
  if h is null or jsonb_typeof(h) <> 'array' then return; end if;
  t := (h ->> 0)::integer;
  close_m := (h ->> 1)::integer;
  -- Visits start on their own rhythm: every 20 minutes for 20-minute visits, every half hour for longer ones.
  step := least(s.minutes, 30);
  while t + s.minutes <= close_m loop
    st := app.local_ts(w, p_day, t);
    en := st + make_interval(mins => s.minutes);
    -- Online bookings need an hour's notice.
    if st > now() + interval '1 hour' then
      return query
        select st, array_agg(f.id order by f.name)
          from public.staff f
         where f.workspace_id = p_ws and f.active and f.bookable and (s.staff_ids is null or f.id = any (s.staff_ids))
           and not exists (select 1 from public.appointments a
                            where a.staff_id = f.id and a.status not in ('cancelled', 'no_show') and tstzrange(a.starts_at, a.ends_at) && tstzrange(st, en))
        having count(*) > 0;
    end if;
    t := t + step;
  end loop;
end $$;

/* ═══════════════════════ what the public page shows ═══════════════════════ */

create or replace function public.storefront(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces;
begin
  w := app.storefront_ws(p_slug);
  if w.id is null then return null; end if;
  return jsonb_build_object(
    'name', w.name, 'industry', w.industry, 'phone', w.phone, 'address', w.address, 'timezone', w.timezone, 'hours', w.hours,
    'is_demo', w.is_demo, 'tax_rate', w.tax_rate,
    -- A clinic books online only once it can hold patient information.
    'books', app.books_online(w),
    'services', case when w.industry in ('clinic', 'wellness', 'salon', 'auto') then coalesce((
        select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'category', s.category, 'minutes', s.minutes, 'price', s.price) order by s.category, s.price, s.name)
          from public.services s
         where s.workspace_id = w.id and s.active
           and exists (select 1 from public.staff f where f.workspace_id = w.id and f.active and f.bookable and (s.staff_ids is null or f.id = any (s.staff_ids)))), '[]')
      else '[]' end,
    'menu', case when w.industry = 'restaurant' then coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'category', m.category, 'price', m.price) order by m.category, m.name)
          from public.menu_items m where m.workspace_id = w.id and m.active), '[]')
      else '[]' end,
    'job_kinds', case when app.takes_requests(w.industry) then coalesce((
        select jsonb_agg(k order by k) from (select distinct j.kind as k from public.jobs j where j.workspace_id = w.id and j.kind <> '') x), '[]')
      else '[]' end);
end $$;

-- Open start times for a service on a day, up to 30 days out.
create or replace function public.open_times(p_slug text, p_service uuid, p_day date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; today date;
begin
  w := app.storefront_ws(p_slug);
  if w.id is null or not app.books_online(w) then return '[]'; end if;
  today := (now() at time zone w.timezone)::date;
  if p_day < today or p_day > today + 30 then return '[]'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', f.starts_at,
                                        'staff', (select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name) from public.staff x where x.id = any (f.staff)))
                     order by f.starts_at)
      from app.free_slots(w.id, p_service, p_day) f), '[]');
end $$;

/* ═══════════════════════ booking, ordering, asking ═══════════════════════ */

-- Finds the customer the business already has (same name and phone, or same
-- name and birth date), or adds them.
create or replace function app.front_contact(w public.workspaces, p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_first text := trim(coalesce(p_data ->> 'first_name', '')); v_last text := trim(coalesce(p_data ->> 'last_name', ''));
        v_phone text := app.phone10(p_data ->> 'phone'); v_dob date := nullif(p_data ->> 'dob', '')::date; who uuid;
begin
  select c.id into who from public.contacts c
   where c.workspace_id = w.id and not c.archived and lower(c.first_name) = lower(v_first) and lower(c.last_name) = lower(v_last)
     and (c.phone = v_phone or (v_dob is not null and c.dob = v_dob))
   order by c.created_at limit 1;
  if who is null then
    insert into public.contacts (workspace_id, first_name, last_name, phone, email, dob, address, notes)
    values (w.id, v_first, v_last, v_phone, nullif(lower(trim(coalesce(p_data ->> 'email', ''))), ''), v_dob, nullif(trim(coalesce(p_data ->> 'address', '')), ''), 'Came in through the website')
    returning id into who;
  end if;
  return who;
end $$;

-- The checks every public form gets: a real name and phone, no bots, no floods.
create or replace function app.front_checks(w public.workspaces, p_data jsonb, p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
declare ph text := app.phone10(p_data ->> 'phone'); n integer; total integer;
begin
  -- A field people can't see; only bots fill it in.
  if coalesce(p_data ->> 'website', '') <> '' then raise exception 'That didn''t go through. Please call us instead'; end if;
  if trim(coalesce(p_data ->> 'first_name', '')) = '' then raise exception 'Add your first name'; end if;
  if p_kind <> 'order' and trim(coalesce(p_data ->> 'last_name', '')) = '' then raise exception 'Add your last name'; end if;
  if length(coalesce(p_data ->> 'first_name', '')) > 60 or length(coalesce(p_data ->> 'last_name', '')) > 60 then raise exception 'That name is too long'; end if;
  if ph is null then raise exception 'Add a 10-digit phone number so we can reach you'; end if;
  if length(coalesce(p_data ->> 'notes', '') || coalesce(p_data ->> 'details', '')) > 1000 then raise exception 'Keep the note under 1,000 characters'; end if;
  case p_kind
    when 'booking' then
      select count(*) into n from public.appointments a join public.contacts c on c.id = a.contact_id
       where a.workspace_id = w.id and a.source = 'web' and c.phone = ph and a.created_at > now() - interval '1 day';
      select count(*) into total from public.appointments a where a.workspace_id = w.id and a.source = 'web' and a.created_at > now() - interval '1 hour';
    when 'order' then
      select count(*) into n from public.orders o where o.workspace_id = w.id and o.channel = 'online' and o.phone = ph and o.placed_at > now() - interval '1 hour';
      select count(*) into total from public.orders o where o.workspace_id = w.id and o.channel = 'online' and o.placed_at > now() - interval '1 hour';
    else
      select count(*) into n from public.jobs j join public.contacts c on c.id = j.contact_id
       where j.workspace_id = w.id and j.source = 'web' and c.phone = ph and j.created_at > now() - interval '1 day';
      select count(*) into total from public.jobs j where j.workspace_id = w.id and j.source = 'web' and j.created_at > now() - interval '1 hour';
  end case;
  if n >= (case p_kind when 'order' then 5 else 3 end) then raise exception 'That''s a lot from one number today. Please call us'; end if;
  if total >= 120 then raise exception 'We''re swamped online right now. Please call us'; end if;
end $$;

create or replace function public.book_online(p_slug text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; s public.services; st timestamptz; slot record; pick uuid; who uuid; a public.appointments; today date;
begin
  w := app.storefront_ws(p_slug);
  if w.id is null or not app.books_online(w) then
    raise exception 'This business doesn''t take bookings online. Please call';
  end if;
  perform app.front_checks(w, p_data, 'booking');
  if w.industry = 'clinic' and nullif(p_data ->> 'dob', '') is null then raise exception 'Add your date of birth, so we find your chart'; end if;
  select * into s from public.services sv where sv.id = nullif(p_data ->> 'service_id', '')::uuid and sv.workspace_id = w.id and sv.active;
  if s.id is null then raise exception 'Pick what you''re coming in for'; end if;
  st := nullif(p_data ->> 'starts_at', '')::timestamptz;
  today := (now() at time zone w.timezone)::date;
  if st is null or (st at time zone w.timezone)::date > today + 30 then raise exception 'Pick a time in the next 30 days'; end if;
  select * into slot from app.free_slots(w.id, s.id, (st at time zone w.timezone)::date) f where f.starts_at = st;
  if slot.starts_at is null then raise exception 'That time was just taken. Pick another'; end if;
  pick := nullif(p_data ->> 'staff_id', '')::uuid;
  if pick is null or not pick = any (slot.staff) then pick := slot.staff[1]; end if;
  who := app.front_contact(w, p_data);
  insert into public.appointments (workspace_id, contact_id, staff_id, service_id, title, starts_at, ends_at, status, source, price, notes)
  values (w.id, who, pick, s.id, s.name, st, st + make_interval(mins => s.minutes), 'booked', 'web', s.price, left(coalesce(p_data ->> 'notes', ''), 1000))
  returning * into a;
  return jsonb_build_object('starts_at', a.starts_at, 'minutes', s.minutes, 'service', s.name, 'with', (select f.name from public.staff f where f.id = pick),
                            'timezone', w.timezone, 'phone', w.phone, 'address', w.address);
end $$;

create or replace function public.order_ahead(p_slug text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; o public.orders; it jsonb; m public.menu_items; q integer; pickup timestamptz; h jsonb; local_min integer; n integer := 0;
begin
  w := app.storefront_ws(p_slug);
  if w.id is null or w.industry <> 'restaurant' then raise exception 'This business doesn''t take orders online'; end if;
  perform app.front_checks(w, p_data, 'order');
  -- Pickup: as soon as it's ready, or a time later today while they're open.
  pickup := coalesce(nullif(p_data ->> 'pickup_at', '')::timestamptz, now());
  if pickup < now() - interval '1 minute' or (pickup at time zone w.timezone)::date <> (now() at time zone w.timezone)::date then
    raise exception 'Pick a pickup time later today';
  end if;
  h := w.hours -> extract(dow from (pickup at time zone w.timezone))::integer;
  local_min := extract(hour from (pickup at time zone w.timezone))::integer * 60 + extract(minute from (pickup at time zone w.timezone))::integer;
  if h is null or jsonb_typeof(h) <> 'array' or local_min < (h ->> 0)::integer or local_min > (h ->> 1)::integer - 10 then
    raise exception 'We''re closed then. Pick a time while we''re open';
  end if;
  insert into public.orders (workspace_id, contact_id, customer_name, channel, status, notes, pickup_at, phone)
  values (w.id, app.front_contact(w, p_data || jsonb_build_object('last_name', coalesce(p_data ->> 'last_name', ''))), trim(p_data ->> 'first_name'), 'online', 'new',
          left(coalesce(p_data ->> 'notes', ''), 1000), case when pickup > now() + interval '20 minutes' then pickup end, app.phone10(p_data ->> 'phone'))
  returning * into o;
  for it in select * from jsonb_array_elements(coalesce(p_data -> 'items', '[]')) loop
    q := least(greatest(coalesce(nullif(it ->> 'qty', '')::integer, 0), 0), 20);
    continue when q = 0;
    -- Prices come from the menu, never from the page.
    select * into m from public.menu_items mi where mi.id = nullif(it ->> 'id', '')::uuid and mi.workspace_id = w.id and mi.active;
    continue when m.id is null;
    insert into public.order_lines (workspace_id, order_id, menu_item_id, name, qty, unit_price, notes)
    values (w.id, o.id, m.id, m.name, q, m.price, left(coalesce(it ->> 'note', ''), 140));
    n := n + q;
  end loop;
  if n = 0 then raise exception 'Add something to the order'; end if;
  if n > 40 then raise exception 'For orders that big, please call us'; end if;
  select * into o from public.orders where id = o.id;
  return jsonb_build_object('number', o.number, 'total', o.total, 'subtotal', o.subtotal, 'tax', o.tax, 'pickup_at', o.pickup_at,
                            'ready_by', coalesce(o.pickup_at, now() + interval '12 minutes'), 'timezone', w.timezone, 'phone', w.phone);
end $$;

create or replace function public.request_estimate(p_slug text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; who uuid; j public.jobs; kind text := left(trim(coalesce(p_data ->> 'kind', '')), 60); addr text := left(trim(coalesce(p_data ->> 'address', '')), 200);
begin
  w := app.storefront_ws(p_slug);
  if w.id is null or not app.takes_requests(w.industry) then raise exception 'This business doesn''t take requests online'; end if;
  perform app.front_checks(w, p_data, 'estimate');
  if addr = '' then raise exception 'Add the address of the job'; end if;
  if trim(coalesce(p_data ->> 'details', '')) = '' then raise exception 'Tell us a little about the job'; end if;
  who := app.front_contact(w, p_data);
  insert into public.jobs (workspace_id, contact_id, title, address, kind, stage, notes, source)
  values (w.id, who, coalesce(nullif(kind, ''), 'Estimate request') || ', ' || split_part(addr, ',', 1), addr, kind, 'lead',
          left(trim(p_data ->> 'details'), 1000) || case when coalesce(p_data ->> 'when', '') <> '' then E'\nWants it done: ' || left(p_data ->> 'when', 60) else '' end, 'web')
  returning * into j;
  insert into public.messages (workspace_id, contact_id, direction, body)
  values (w.id, who, 'in', 'Estimate request from the website: ' || left(trim(p_data ->> 'details'), 1400));
  return jsonb_build_object('number', j.number, 'phone', w.phone);
end $$;

-- These run for anyone on the web, signed in or not.
grant execute on function public.storefront(text), public.open_times(text, uuid, date), public.book_online(text, jsonb),
  public.order_ahead(text, jsonb), public.request_estimate(text, jsonb) to anon, authenticated;
