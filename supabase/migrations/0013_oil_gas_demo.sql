-- StatXD OS — the oil and gas demo: a small South Texas operator that runs its
-- own service crew. Eight wells on four leases with every day gauged since the
-- start of last month (and yesterday's trouble left for a visitor to find),
-- a pulling unit and trucks working other operators' wells on signed tickets.

create or replace function app.seed_oil(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; today date; d date; start date; yday date; t integer; v uuid; lid uuid; fid_ef uuid; fid_ol uuid; wid uuid; tid uuid; inv uuid;
  benny uuid; javier uuid; curtis uuid; manny uuid; trey uuid; lupe uuid;
  pu uuid; kt uuid; vt uuid; ho uuid; pk uuid; it jsonb := '{}'; cust uuid[] := '{}'; leases jsonb := '{}';
  r text[]; q numeric; hrs numeric; reason text; oil numeric; gas numeric; water numeric; wc numeric; i integer := 0; k integer; total_water numeric;
  wells text[][] := array[
    -- lease, well, API, kind, lift, oil bbl a day at the start, gas-oil ratio, water cut, TD, lateral
    ['Garza Unit', 'Garza Unit 1H', '42-255-31842', 'oil', 'rod_pump', '62', '1800', '0.55', '11850', '6900'],
    ['Garza Unit', 'Garza Unit 2H', '42-255-31843', 'oil', 'esp', '148', '2100', '0.48', '12210', '7400'],
    ['Garza Unit', 'Garza Unit 3H', '42-255-32417', 'oil', 'gas_lift', '236', '2600', '0.41', '12640', '8100'],
    ['Kittredge', 'Kittredge 1H', '42-255-30988', 'oil', 'rod_pump', '41', '1500', '0.63', '11420', '5800'],
    ['Kittredge', 'Kittredge 2H', '42-255-31205', 'oil', 'rod_pump', '77', '1700', '0.58', '11760', '6300'],
    ['Dos Rios', 'Dos Rios 1', '42-297-35116', 'gas', 'plunger', '6', '95000', '0.30', '9850', '0'],
    ['Pena Ranch', 'Pena Ranch 4', '42-311-34528', 'oil', 'rod_pump', '18', '900', '0.71', '7400', '0'],
    ['Pena Ranch', 'Pena Ranch 5 SWD', '42-311-34529', 'disposal', 'none', '0', '0', '1', '6200', '0']];
  tickets text[][] := array[
    -- customer, lease, well, days ago, what, PO, rig hours, kill truck hours, vac hours, materials (rod guides, KCl bbl), status
    ['1', 'Cuervo State', 'Cuervo State 3', '38', 'Pulled rods and pump, replaced pump, ran back', '45120', '11', '3', '0', '24', '80', 'paid'],
    ['2', 'Lone Mesquite', 'Lone Mesquite 7', '33', 'Hot oiled tubing, cleared paraffin', '', '0', '0', '4', '0', '0', 'paid'],
    ['3', 'Tres Palacios', 'Tres Palacios A-2', '29', 'Fished parted rods, replaced 14 joints', '8812', '12', '4', '0', '14', '120', 'paid'],
    ['1', 'Cuervo State', 'Cuervo State 5', '24', 'Tubing leak: pulled and tested tubing, replaced 3 joints', '45188', '10', '5', '3', '0', '100', 'paid'],
    ['4', 'Bastrop Bay', 'Bastrop Bay 1', '20', 'Swabbed well after acid job', 'AFE 26-114', '9', '0', '6', '0', '0', 'invoiced'],
    ['2', 'Lone Mesquite', 'Lone Mesquite 3', '16', 'Changed out pump, new rod guides', '', '8', '2', '0', '30', '60', 'invoiced'],
    ['3', 'Tres Palacios', 'Tres Palacios B-1', '12', 'Killed well and pulled ESP for inspection', '8840', '10', '6', '0', '0', '140', 'invoiced'],
    ['1', 'Cuervo State', 'Cuervo State 3', '8', 'Hauled produced water to disposal', '45231', '0', '0', '7', '0', '0', 'signed'],
    ['4', 'Bastrop Bay', 'Bastrop Bay 2', '5', 'Rods parted: fished and replaced 9 joints', 'AFE 26-131', '11', '3', '0', '18', '90', 'signed'],
    ['2', 'Lone Mesquite', 'Lone Mesquite 7', '3', 'Pump change', '', '8', '2', '0', '0', '60', 'signed'],
    ['1', 'Cuervo State', 'Cuervo State 6', '1', 'Pulled rods for inspection, ran back', '45260', '9', '2', '0', '12', '70', 'draft'],
    ['3', 'Tres Palacios', 'Tres Palacios A-4', '0', 'Rig up, pull pump', '8851', '5', '2', '0', '0', '40', 'draft']];
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  yday := today - 1;
  start := date_trunc('month', today - interval '1 month')::date;

  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Rosa Elizondo', 'Owner', false);
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Dan Whitfield', 'Production engineer', false);
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Benny Ochoa', 'Pumper', false) returning id into benny;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Javier Leal', 'Pumper', false) returning id into javier;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Curtis Pruitt', 'Rig operator', false) returning id into curtis;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Manny Ybarra', 'Floorhand', false) returning id into manny;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Trey Dawson', 'Floorhand', false) returning id into trey;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Lupe Garcia', 'Truck driver', false) returning id into lupe;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Kara Sims', 'Office manager', false);

  -- The prices the owner values production at, and fields of their own.
  insert into public.oil_settings (workspace_id, oil_price, gas_price) values (ws, 65.00, 3.000);
  insert into public.custom_fields (workspace_id, entity, key, label, kind, unit, position) values
    (ws, 'well_readings', 'chemical_gal', 'Chemical', 'number', 'gal', 1),
    (ws, 'well_readings', 'tank_ft', 'Oil tank level', 'number', 'ft', 2),
    (ws, 'wells', 'pumping_unit', 'Pumping unit', 'text', '', 1),
    (ws, 'wells', 'last_workover', 'Last workover', 'date', '', 2),
    (ws, 'field_tickets', 'h2s', 'H2S on location', 'yes_no', '', 1);

  insert into public.oil_fields (workspace_id, name, formation, county) values (ws, 'Eagleville', 'Eagle Ford Shale', 'Karnes') returning id into fid_ef;
  insert into public.oil_fields (workspace_id, name, formation, county) values (ws, 'Tilden', 'Olmos', 'McMullen') returning id into fid_ol;
  insert into public.leases (workspace_id, field_id, name, rrc_number, district, county, royalty, working_interest, net_revenue_interest, oil_purchaser, gas_purchaser) values
    (ws, fid_ef, 'Garza Unit', '11843', '01', 'Karnes', 0.25, 1, 0.75, 'Plains Marketing', 'Energy Transfer'),
    (ws, fid_ef, 'Kittredge', '10967', '01', 'Karnes', 0.2, 0.875, 0.7, 'Plains Marketing', 'Energy Transfer'),
    (ws, fid_ef, 'Dos Rios', '284519', '02', 'Live Oak', 0.1875, 1, 0.8125, 'Sunoco', 'Kinder Morgan'),
    (ws, fid_ol, 'Pena Ranch', '05512', '01', 'McMullen', 0.125, 1, 0.875, 'Sunoco', '');
  select jsonb_object_agg(name, id) into leases from public.leases where workspace_id = ws;

  foreach r slice 1 in array wells loop
    i := i + 1;
    insert into public.wells (workspace_id, lease_id, name, api, kind, status, lift, spud_on, first_production_on, total_depth, lateral_ft, latitude, longitude, pumper_id, custom)
    values (ws, (leases ->> r[1])::uuid, r[2], r[3], r[4], 'producing', r[5], today - (420 + i * 97), today - (330 + i * 97), r[9]::integer, nullif(r[10], '0')::integer,
            28.85 + i * 0.013, -97.92 - i * 0.021, case when i <= 4 then benny else javier end,
            case when r[5] = 'rod_pump' then jsonb_build_object('pumping_unit', (array['Lufkin C-456D', 'Lufkin C-320D', 'Churchill 228'])[1 + i % 3], 'last_workover', today - (60 + i * 41))
                 else jsonb_build_object('last_workover', today - (90 + i * 37)) end)
    returning id into wid;
    continue when r[4] = 'disposal';
    t := 0;
    for d in select generate_series(start, yday, interval '1 day')::date loop
      t := t + 1;
      hrs := 24; reason := '';
      if random() < 0.035 then hrs := 8 + floor(random() * 13); reason := (array['power', 'pump', 'flowline', 'weather'])[1 + floor(random() * 4)::int]; end if;
      -- Kittredge 2H was down three days last week for a workover.
      if r[2] = 'Kittredge 2H' and d between today - 9 and today - 7 then hrs := 0; reason := 'workover'; end if;
      if d = yday then
        hrs := 24; reason := '';
        if r[2] = 'Kittredge 1H' then hrs := 15; reason := 'power'; end if;
      end if;
      continue when r[2] = 'Dos Rios 1' and d = yday;
      -- A gentle hyperbolic decline with day-to-day noise.
      q := r[6]::numeric / power(1 + 0.012 * t, 0.9) * (0.93 + random() * 0.14) * hrs / 24;
      wc := r[8]::numeric + (random() - 0.5) * 0.04;
      -- Yesterday's trouble: the ESP on Garza Unit 2H is failing, and Pena Ranch 4 is making more water.
      if d = yday and r[2] = 'Garza Unit 2H' then q := q * 0.58; end if;
      if d = yday and r[2] = 'Pena Ranch 4' then wc := 0.86; end if;
      oil := round(q, 1);
      gas := round(q * r[7]::numeric / 1000, 1);
      water := case when r[4] = 'gas' then round((4 + random() * 3)::numeric, 1) else round(oil * wc / greatest(1 - wc, 0.05), 1) end;
      insert into public.well_readings (workspace_id, well_id, day, oil_bbl, gas_mcf, water_bbl, tubing_psi, casing_psi, choke, hours_on, down_reason, custom, recorded_by, recorded_at)
      values (ws, wid, d, oil, gas, water,
              case when r[4] = 'gas' then 610 + floor(random() * 40)::int when r[5] = 'gas_lift' then 380 + floor(random() * 30)::int else 90 + floor(random() * 60)::int end,
              case when r[4] = 'gas' then 880 + floor(random() * 40)::int when r[5] = 'esp' then 260 + floor(random() * 30)::int else 420 + i * 30 + floor(random() * 40)::int end,
              case when r[4] = 'gas' then 24 when r[5] = 'gas_lift' then 32 end, hrs, reason,
              case when r[5] = 'rod_pump' then jsonb_build_object('chemical_gal', round((1.5 + random() * 1.5)::numeric, 1), 'tank_ft', round((3 + random() * 9)::numeric, 1))
                   else jsonb_build_object('tank_ft', round((3 + random() * 9)::numeric, 1)) end,
              null, (d + 1 + interval '7 hours' + (i * 11) * interval '1 minute')::timestamp at time zone w.timezone);
    end loop;
  end loop;
  -- The disposal well takes the water the leases make.
  select id into wid from public.wells where workspace_id = ws and kind = 'disposal';
  for d in select generate_series(start, yday, interval '1 day')::date loop
    select coalesce(sum(water_bbl), 0) into total_water from public.well_readings where workspace_id = ws and day = d;
    insert into public.well_readings (workspace_id, well_id, day, water_bbl, tubing_psi, casing_psi, hours_on, recorded_at)
    values (ws, wid, d, round(total_water * (0.85 + random() * 0.1)::numeric, 0), 310 + floor(random() * 50)::int, 0, 24, (d + 1 + interval '9 hours')::timestamp at time zone w.timezone);
  end loop;

  /* The service side: other operators' wells, worked on signed tickets. */
  insert into public.contacts (workspace_id, first_name, phone, email, created_at) values
    (ws, 'Cuervo Resources', '2105550191', 'ap@cuervo.example.com', now() - interval '400 days'),
    (ws, 'Lone Mesquite Oil Co.', '8305550123', 'payables@lonemesquite.example.com', now() - interval '300 days'),
    (ws, 'Tres Palacios Operating', '3615550178', 'invoices@trespalacios.example.com', now() - interval '250 days'),
    (ws, 'Bastrop Bay Energy', '7135550144', 'ap@bastropbay.example.com', now() - interval '120 days');
  select array_agg(id order by created_at) into cust from public.contacts where workspace_id = ws;

  insert into public.equipment (workspace_id, name, kind, unit_number, rate_hour, rate_day, status, meter_hours, service_every, last_service_hours) values
    (ws, 'Pulling unit 3', 'Workover rig', 'PU-3', 285, 0, 'in_use', 6412, 250, 6260) returning id into pu;
  insert into public.equipment (workspace_id, name, kind, unit_number, rate_hour, rate_day, status, meter_hours, service_every, last_service_hours) values
    (ws, 'Kill truck 12', 'Pump truck', 'KT-12', 135, 0, 'ready', 3980, 250, 3755) returning id into kt;
  insert into public.equipment (workspace_id, name, kind, unit_number, rate_hour, rate_day, status, meter_hours, service_every, last_service_hours) values
    (ws, 'Vacuum truck 7', 'Vacuum truck', 'VT-7', 110, 0, 'ready', 5120, 300, 4990) returning id into vt;
  insert into public.equipment (workspace_id, name, kind, unit_number, rate_hour, rate_day, status, meter_hours, service_every, last_service_hours, notes) values
    (ws, 'Hot oiler 2', 'Hot oiler', 'HO-2', 160, 0, 'down', 2210, 200, 2050, 'Burner won''t light. Part on order.') returning id into ho;
  insert into public.equipment (workspace_id, name, kind, unit_number, rate_hour, rate_day, status, meter_hours, service_every, last_service_hours) values
    (ws, 'Crew truck 21', 'Pickup', 'P-21', 0, 125, 'in_use', 0, 0, 0) returning id into pk;

  v := app.seed_item(ws, 'KCl water, 2%', 'Fluids', 'bbl', 2.5, 4.5, 900, 300, 600, null);
  it := it || jsonb_build_object('kcl', v);
  v := app.seed_item(ws, 'Rod guides, molded', 'Downhole', 'each', 6.5, 14, 160, 60, 120, null);
  it := it || jsonb_build_object('guides', v);
  perform app.seed_item(ws, 'Sucker rod, 7/8 in x 25 ft', 'Downhole', 'each', 48, 96, 30, 20, 40, null);
  perform app.seed_item(ws, 'Rod pump, 2 x 1-1/2 x 16 RHBC', 'Downhole', 'each', 1350, 2450, 3, 2, 4, null);
  perform app.seed_item(ws, 'Paraffin solvent', 'Chemicals', 'gal', 7.5, 15, 110, 55, 110, null);
  perform app.seed_item(ws, 'Corrosion inhibitor', 'Chemicals', 'gal', 11, 22, 38, 40, 110, null);

  perform set_config('app.seeding', 'on', true);
  foreach r slice 1 in array tickets loop
    insert into public.field_tickets (workspace_id, contact_id, lease_name, well_name, work_on, description, po_number, afe, custom, created_at)
    values (ws, cust[r[1]::int], r[2], r[3], today - r[4]::int, r[5], case when r[6] like 'AFE%' then '' else r[6] end,
            case when r[6] like 'AFE%' then substr(r[6], 5) else '' end, jsonb_build_object('h2s', r[2] = 'Tres Palacios'),
            (today - r[4]::int + interval '6 hours')::timestamp at time zone w.timezone)
    returning id into tid;
    if r[7]::numeric > 0 then
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, equipment_id, description, qty, unit, rate) values
        (ws, tid, 'equipment', pu, 'Pulling unit 3 with crew trailer', r[7]::numeric, 'hr', 285);
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, staff_id, description, qty, unit, rate) values
        (ws, tid, 'labor', curtis, 'Rig operator, Curtis Pruitt', r[7]::numeric, 'hr', 72),
        (ws, tid, 'labor', manny, 'Floorhand, Manny Ybarra', r[7]::numeric, 'hr', 52),
        (ws, tid, 'labor', trey, 'Floorhand, Trey Dawson', r[7]::numeric, 'hr', 52);
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, equipment_id, description, qty, unit, rate) values
        (ws, tid, 'equipment', pk, 'Crew truck 21', 1, 'day', 125);
    end if;
    if r[8]::numeric > 0 then
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, equipment_id, description, qty, unit, rate) values
        (ws, tid, 'equipment', kt, 'Kill truck 12', r[8]::numeric, 'hr', 135);
    end if;
    if r[9]::numeric > 0 then
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, equipment_id, description, qty, unit, rate) values
        (ws, tid, 'equipment', case when r[5] like 'Hot oiled%' then ho else vt end, case when r[5] like 'Hot oiled%' then 'Hot oiler 2' else 'Vacuum truck 7' end, r[9]::numeric, 'hr',
         case when r[5] like 'Hot oiled%' then 160 else 110 end);
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, staff_id, description, qty, unit, rate) values
        (ws, tid, 'labor', lupe, 'Driver, Lupe Garcia', r[9]::numeric, 'hr', 58);
    end if;
    if r[10]::numeric > 0 then
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, item_id, description, qty, unit, rate) values
        (ws, tid, 'material', (it ->> 'guides')::uuid, 'Rod guides, molded', r[10]::numeric, 'ea', 14);
    end if;
    if r[11]::numeric > 0 then
      insert into public.field_ticket_lines (workspace_id, ticket_id, kind, item_id, description, qty, unit, rate) values
        (ws, tid, 'material', (it ->> 'kcl')::uuid, 'KCl water, 2%', r[11]::numeric, 'bbl', 4.5);
    end if;
    if r[12] <> 'draft' then
      perform app.ticket_sign(tid, (array['J. Whitaker', 'R. Mendez', 'T. Kowalski', 'L. Fontenot'])[r[1]::int]);
      update public.field_tickets set signed_at = (today - r[4]::int + interval '17 hours')::timestamp at time zone w.timezone where id = tid;
    end if;
    if r[12] in ('invoiced', 'paid') then
      inv := app.ticket_invoice(tid);
      update public.invoices set issued_on = today - r[4]::int + 2, due_on = today - r[4]::int + 32 where id = inv;
      if r[12] = 'paid' then
        insert into public.payments (workspace_id, invoice_id, amount, method, received_at)
        select ws, inv, total, 'check', (today - r[4]::int + 26)::timestamp at time zone w.timezone from public.invoices where id = inv;
      end if;
    end if;
  end loop;

  -- What came in by text, and how AIDE answered.
  insert into public.messages (workspace_id, contact_id, direction, body, by_aide, created_at) values
    (ws, cust[1], 'in', 'Rods parted on the Cuervo State 6. Can you get a pulling unit out there tomorrow?', false, now() - interval '62 minutes'),
    (ws, cust[1], 'out', 'Pulling unit 3 can be on location at 7 AM tomorrow. Want me to put you down?', true, now() - interval '61 minutes'),
    (ws, cust[3], 'in', 'Need the signed ticket for the A-2 job for our AP. PO 8812.', false, now() - interval '3 hours 4 minutes'),
    (ws, cust[3], 'out', 'Sent: ticket and invoice for the Tres Palacios A-2, PO 8812, to invoices@trespalacios.example.com.', true, now() - interval '3 hours 2 minutes');
end $$;
