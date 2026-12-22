-- StatXD OS — the demo: four working businesses full of made-up people,
-- rebuilt every night so each day's visitors find a clean, busy shop.

create or replace function app.local_ts(w public.workspaces, d date, minutes integer)
returns timestamptz language sql stable set search_path = '' as $$
  select (d + make_interval(mins => minutes))::timestamp at time zone w.timezone
$$;

create or replace function app.seed_item(ws uuid, p_name text, p_cat text, p_unit text, p_cost numeric, p_price numeric,
  p_qty numeric, p_rp numeric, p_rq numeric, p_supplier uuid, p_lots boolean default false, p_sku text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.items (workspace_id, sku, name, category, unit, cost, price, reorder_point, reorder_qty, supplier_id, track_lots, sellable)
  values (ws, p_sku, p_name, p_cat, p_unit, p_cost, p_price, p_rp, p_rq, p_supplier, p_lots, p_price is not null)
  returning items.id into v_id;
  if p_qty > 0 and not p_lots then
    insert into public.stock_moves (workspace_id, item_id, qty, reason, note, created_at)
    values (ws, v_id, p_qty, 'receive', 'Opening stock', now() - interval '20 days');
  end if;
  return v_id;
end $$;

create or replace function app.seed_lot(ws uuid, p_item uuid, p_lot text, p_expires date, p_qty numeric)
returns uuid language plpgsql security definer set search_path = '' as $$
declare lid uuid;
begin
  insert into public.stock_lots (workspace_id, item_id, lot, expires_on, received_at) values (ws, p_item, p_lot, p_expires, now() - interval '30 days') returning id into lid;
  insert into public.stock_moves (workspace_id, item_id, lot_id, qty, reason, note, created_at) values (ws, p_item, lid, p_qty, 'receive', p_lot, now() - interval '30 days');
  return lid;
end $$;

-- Two weeks back and two ahead, about half full. The past is done and paid,
-- mostly; a few no-shows, because that's what a real book looks like.
create or replace function app.seed_schedule(ws uuid, people uuid[], fill numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; s record; v record; d date; h jsonb; m integer; t0 timestamptz; aid uuid; inv uuid; st text; who uuid;
  today date;
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  -- From the start of last month, so the money report has whole months, to two weeks out.
  for d in select generate_series(date_trunc('month', today - interval '1 month')::date, today + 14, interval '1 day')::date loop
    h := w.hours -> extract(dow from d)::int;
    continue when h is null or jsonb_typeof(h) = 'null';
    for s in select * from public.staff where workspace_id = ws and bookable and active loop
      m := (h ->> 0)::int;
      while m < (h ->> 1)::int loop
        -- Flu shots only in the last two weeks: the season's vaccine just came in.
        select * into v from public.services sv where sv.workspace_id = ws and sv.active and (sv.staff_ids is null or s.id = any (sv.staff_ids))
           and (d >= today - 14 or sv.name <> 'Flu shot') order by random() limit 1;
        exit when v.id is null;
        if m + v.minutes <= (h ->> 1)::int and random() < fill then
          t0 := app.local_ts(w, d, m);
          st := case when t0 > now() then 'booked' when random() < 0.06 then 'no_show' else 'completed' end;
          -- A new-patient visit goes to someone the business hasn't seen yet.
          who := null;
          if v.name like 'New patient%' then
            select x into who from unnest(people) x where not exists (select 1 from public.appointments ap where ap.contact_id = x) order by random() limit 1;
            -- Everyone's been seen: this slot stays open.
            if who is null then
              m := m + v.minutes;
              continue;
            end if;
          end if;
          -- Anyone else: someone not already booked that day.
          if who is null then
            for attempt in 1 .. 6 loop
              who := people[1 + floor(random() * array_length(people, 1))::int];
              exit when not exists (select 1 from public.appointments ap where ap.contact_id = who and ap.starts_at >= app.local_ts(w, d, 0) and ap.starts_at < app.local_ts(w, d + 1, 0));
            end loop;
          end if;
          -- Booked a few days ahead of the visit, never in the future.
          insert into public.appointments (workspace_id, contact_id, staff_id, service_id, starts_at, ends_at, status, source, price, created_at)
          values (ws, who, s.id, v.id, t0, t0 + make_interval(mins => v.minutes), st,
                  (array['phone', 'web', 'walk_in', 'aide', 'staff'])[1 + floor(random() * 5)::int], v.price,
                  least(t0, now()) - make_interval(days => 1 + floor(random() * 10)::int))
          returning id into aid;
          if st = 'completed' then perform app.demo_bill(aid, d < today - 2); end if;
          m := m + v.minutes;
        else
          m := m + 20;
        end if;
      end loop;
    end loop;
  end loop;
end $$;

create or replace function app.seed_work(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; s record; d date; today date; i integer := 0; days_open integer; o integer; c integer;
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  for s in select * from public.staff where workspace_id = ws and active loop
    i := i + 1;
    -- An owner takes a draw, not a paycheck: they're not on payroll.
    continue when s.title = 'Owner';
    insert into public.staff_pay (staff_id, workspace_id, pay_type, rate)
    select s.id, ws, p.kind, p.rate from (select
      case when s.title in ('Physician', 'Owner', 'Estimator', 'Office manager', 'Production engineer') then 'salary'
           when s.title in ('Trainer', 'Massage therapist') then 'commission' else 'hourly' end as kind,
      case s.title when 'Physician' then 235000 when 'Owner' then 85000 when 'Estimator' then 68000 when 'Office manager' then 52000
                   when 'Nurse practitioner' then 58 when 'Triage nurse' then 38 when 'Medical assistant' then 19 when 'Front desk' then 17
                   when 'Barista' then 15 when 'Cook' then 17 when 'Crew lead' then 32 when 'Trainer' then 40 when 'Massage therapist' then 50
                   when 'Production engineer' then 118000 when 'Pumper' then 27 when 'Rig operator' then 34 when 'Floorhand' then 24 when 'Truck driver' then 26
                   else 18 end as rate) p;
    -- Six weeks or so of the time clock, so payroll and the money report have real hours.
    -- About five shifts a week; where the doors are open longer than a shift, half
    -- the team opens and half closes.
    days_open := (select count(*) from generate_series(0, 6) g where jsonb_typeof(w.hours -> g) = 'array');
    for d in select generate_series(date_trunc('month', today - interval '1 month')::date, today - 1, interval '1 day')::date loop
      continue when w.hours -> extract(dow from d)::int is null or jsonb_typeof(w.hours -> extract(dow from d)::int) = 'null'
                 or random() < greatest(0.25, 1 - 5.0 / greatest(days_open, 1));
      o := ((w.hours -> extract(dow from d)::int) ->> 0)::int;
      c := ((w.hours -> extract(dow from d)::int) ->> 1)::int;
      if c - o > 570 then
        if i % 2 = 0 then c := o + 510; else o := c - 510; end if;
      end if;
      insert into public.time_entries (workspace_id, staff_id, clock_in, clock_out)
      values (ws, s.id, app.local_ts(w, d, o - 10 + floor(random() * 15)::int), app.local_ts(w, d, c - 20 + floor(random() * 30)::int));
    end loop;
  end loop;
  insert into public.time_off (workspace_id, staff_id, kind, starts_on, ends_on, status, note)
  select ws, id, 'vacation', today + 24, today + 26, 'pending', 'Family trip' from public.staff where workspace_id = ws and active order by name limit 1 offset 2;
  insert into public.time_off (workspace_id, staff_id, kind, starts_on, ends_on, status)
  select ws, id, 'sick', today - 3, today - 3, 'logged' from public.staff where workspace_id = ws and active order by name limit 1 offset 1;
end $$;

-- A finished visit, billed the way the front desk would: an invoice for the
-- service, usually paid on the way out.
create or replace function app.demo_bill(p_appt uuid, p_paid boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare a record; inv uuid; pol record; amount numeric; label text;
begin
  select ap.*, s.name as svc, w.industry, (ap.starts_at at time zone w.timezone)::date as day into a
    from public.appointments ap join public.services s on s.id = ap.service_id join public.workspaces w on w.id = ap.workspace_id where ap.id = p_appt;
  if a.id is null or a.invoice_id is not null or coalesce(a.price, 0) <= 0 then return; end if;
  amount := a.price;
  label := a.svc;
  if a.industry = 'clinic' then
    -- At a clinic the desk collects the copay; the rest waits on the claim. No insurance: the self-pay price.
    select p.copay, p.payer into pol from public.insurance_policies p where p.contact_id = a.contact_id and p.active order by p.id limit 1;
    if found then
      if pol.copay <= 0 then return; end if;
      amount := pol.copay;
      label := 'Copay, ' || pol.payer;
    else
      amount := round(a.price * (1 - coalesce((select b.self_pay_discount from public.billing_profiles b where b.workspace_id = a.workspace_id), 0) / 100), 2);
    end if;
  end if;
  insert into public.invoices (workspace_id, kind, contact_id, status, issued_on, due_on, created_at)
  values (a.workspace_id, 'invoice', a.contact_id, 'open', a.day, a.day + 10, a.starts_at) returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values (a.workspace_id, inv, 'service', label, 1, amount);
  update public.appointments set invoice_id = inv where id = p_appt;
  if p_paid or random() < 0.88 then
    insert into public.payments (workspace_id, invoice_id, amount, method, received_at)
    values (a.workspace_id, inv, amount, (array['card', 'card', 'card', 'cash'])[1 + floor(random() * 4)::int], a.ends_at);
  end if;
end $$;

-- A finished clinic visit's chart entry, fitting the visit and the patient: a
-- sick visit gets an acute problem, a follow-up gets the patient's own
-- condition, telehealth has no vitals, a flu shot comes out of the right lot.
create or replace function app.demo_visit(p_appt uuid, p_open boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare a record; prob text; plabel text; k text; nt text[]; obj text; e uuid; flu public.items; v_lot uuid; med text;
begin
  select ap.*, s.name as svc into a from public.appointments ap join public.services s on s.id = ap.service_id where ap.id = p_appt;
  if a.id is null or exists (select 1 from public.encounters x where x.appointment_id = p_appt) then return; end if;
  if a.svc = 'Flu shot' then
    select * into flu from public.items i where i.workspace_id = a.workspace_id and i.sku = 'VAC-FLU';
    select l.id into v_lot from public.stock_lots l where l.item_id = flu.id and l.qty > 0 and l.expires_on >= a.starts_at::date order by l.expires_on limit 1;
    if v_lot is null or exists (select 1 from public.immunizations m where m.contact_id = a.contact_id and m.item_id = flu.id) then return; end if;
    insert into public.stock_moves (workspace_id, item_id, lot_id, qty, reason, ref_type, ref_id, created_at) values (a.workspace_id, flu.id, v_lot, -1, 'use', 'immunization', a.contact_id, a.starts_at);
    insert into public.immunizations (workspace_id, contact_id, item_id, lot_id, vaccine, lot, expires_on, site, given_at)
    select a.workspace_id, a.contact_id, flu.id, v_lot, flu.name, l.lot, l.expires_on, 'Left deltoid', a.starts_at from public.stock_lots l where l.id = v_lot;
    return;
  end if;
  select pr.icd10, pr.description into prob, plabel from public.problems pr where pr.contact_id = a.contact_id order by pr.noted_on limit 1;
  k := case
    when a.svc = 'Annual physical' then 'physical'
    when a.svc = 'New patient visit' then 'new'
    when a.svc in ('Follow-up visit', 'Telehealth visit') and prob is not null then prob
    else (array['strep', 'uri', 'uti', 'back', 'uri'])[1 + floor(random() * 5)::int] end;
  nt := app.note_tpl(k);
  if k = 'new' and prob is not null then
    select m.name || ' ' || m.dose into med from public.medications m where m.contact_id = a.contact_id and m.status = 'active' order by m.started_on limit 1;
    nt[2] := nt[2] || ' History of ' || lower(plabel) || ', on treatment.';
    nt[4] := 'Establishing care. ' || plabel || ', stable on current medication.';
    nt[5] := case when med is null then nt[5] else 'Continue ' || med || '. ' || nt[5] end;
    nt[6] := prob;
    nt[7] := plabel;
  end if;
  obj := case when a.svc = 'Telehealth visit' then 'Video visit. Alert, speaking in full sentences, in no distress.' else nt[3] end;
  insert into public.encounters (workspace_id, contact_id, appointment_id, provider_id, visit_type, reason, status, started_at, signed_at)
  values (a.workspace_id, a.contact_id, a.id, a.staff_id, a.svc, nt[1], case when p_open then 'open' else 'signed' end, a.starts_at,
          case when p_open then null else a.ends_at + interval '25 minutes' end)
  returning id into e;
  insert into public.clinical_notes (workspace_id, encounter_id, subjective, objective, assessment, plan, codes, status)
  values (a.workspace_id, e, nt[2], obj, case when p_open then '' else nt[4] end, case when p_open then '' else nt[5] end,
          jsonb_build_array(jsonb_build_object('code', nt[6], 'label', nt[7])), case when p_open then 'draft' else 'signed' end);
  if a.svc <> 'Telehealth visit' then
    insert into public.vitals (workspace_id, contact_id, encounter_id, taken_at, temp_f, hr, bp_sys, bp_dia, spo2, weight_lb)
    values (a.workspace_id, a.contact_id, e, a.starts_at, nt[8]::numeric, nt[9]::int, nt[10]::int, nt[11]::int, nt[12]::int, 125 + abs(hashtext(a.contact_id::text)) % 90);
  end if;
end $$;

/* ═══════════════════════ the clinic ═══════════════════════ */

-- What a visit note says, by what the visit was for: the reason, S, O, A, P,
-- the ICD-10 code and its name, then the vitals that go with it
-- (temperature, heart rate, blood pressure, oxygen).
create or replace function app.note_tpl(k text) returns text[] language sql immutable as $$
  select case k
    when 'strep' then array['Sore throat, fever',
      'Sore throat for 2 days, fever to 101 at home. No cough.',
      'T 100.9, HR 92. Tonsillar exudate, tender anterior cervical nodes. Rapid strep positive.',
      'Streptococcal pharyngitis.',
      'Amoxicillin 500 mg twice daily for 10 days. Fluids, rest. Back to work after 24 hours on the antibiotic and fever-free. Return if unable to swallow liquids.',
      'J02.0', 'Streptococcal pharyngitis', '100.9', '92', '124', '78', '98']
    when 'uri' then array['Cough, congestion',
      'Cough and congestion for 5 days. No fever, no shortness of breath.',
      'T 98.6, SpO2 98%. Clear rhinorrhea, lungs clear.',
      'Acute upper respiratory infection, viral.',
      'Supportive care: fluids, saline rinse, honey for the cough. No antibiotic needed. Return if fever or shortness of breath.',
      'J06.9', 'Acute upper respiratory infection, unspecified', '98.6', '78', '122', '76', '98']
    when 'uti' then array['Burning with urination',
      'Burning with urination and frequency for 2 days. No fever or back pain.',
      'T 98.4. No CVA tenderness. Urine dip positive for leukocytes and nitrites.',
      'Acute cystitis.',
      'Nitrofurantoin 100 mg twice daily for 5 days. Urine culture sent. Return if fever or flank pain.',
      'N30.00', 'Acute cystitis without hematuria', '98.4', '76', '118', '74', '99']
    when 'back' then array['Low back pain',
      'Low back pain for a week after lifting boxes. No numbness or weakness in the legs.',
      'Paraspinal tenderness. Strength and reflexes normal. Straight-leg raise negative.',
      'Acute low back strain.',
      'Ibuprofen 600 mg with food every 8 hours as needed for up to 7 days, heat, gentle walking. Return if numbness, weakness or bladder changes.',
      'S39.012A', 'Strain of muscle, fascia and tendon of lower back, initial encounter', '98.2', '70', '126', '80', '99']
    when 'I10' then array['Blood pressure check',
      'Here for blood pressure. Takes lisinopril every morning, no cough or dizziness. Home readings in the 120s to 130s over 80s.',
      'BP 128/80, HR 72. Heart regular, no leg swelling.',
      'Essential hypertension, controlled.',
      'Continue lisinopril 10 mg daily. Basic metabolic panel today. Recheck in 3 months.',
      'I10', 'Essential (primary) hypertension', '98.1', '72', '128', '80', '98']
    when 'E11.9' then array['Diabetes follow-up',
      'Diabetes follow-up. Takes metformin with meals. Fasting sugars 110s to 140s.',
      'BP 124/78, HR 76. Weight down 4 lb. Monofilament: sensation intact in both feet.',
      'Type 2 diabetes, improving.',
      'Continue metformin 500 mg twice daily. A1c today. Diabetic eye exam referral sent. Recheck in 3 months.',
      'E11.9', 'Type 2 diabetes mellitus without complications', '98.3', '76', '124', '78', '98']
    when 'E78.5' then array['Cholesterol follow-up',
      'Cholesterol follow-up. Takes atorvastatin nightly. No muscle aches.',
      'BP 122/76, HR 70. Exam unremarkable.',
      'Hyperlipidemia, on a statin.',
      'Continue atorvastatin 20 mg nightly. Fasting lipid panel before the next visit. Recheck in 6 months.',
      'E78.5', 'Hyperlipidemia, unspecified', '98.2', '70', '122', '76', '98']
    when 'E03.9' then array['Thyroid follow-up',
      'Thyroid follow-up. More energy on levothyroxine. Takes it on an empty stomach.',
      'HR 68. Thyroid not enlarged, no nodules.',
      'Hypothyroidism, stable.',
      'Continue levothyroxine 50 mcg daily. TSH today. Recheck in 6 months.',
      'E03.9', 'Hypothyroidism, unspecified', '98.0', '68', '118', '74', '99']
    when 'J45.20' then array['Asthma check',
      'Asthma check. Uses albuterol about once a week, no night waking.',
      'SpO2 98%. Lungs clear, no wheeze.',
      'Mild intermittent asthma, controlled.',
      'Continue albuterol as needed. Asthma action plan reviewed. Flu shot offered.',
      'J45.20', 'Mild intermittent asthma, uncomplicated', '98.4', '74', '116', '72', '98']
    when 'physical' then array['Annual physical',
      'Annual physical. No new concerns. Walks most days.',
      'BP 118/76, HR 66, BMI 26. Heart, lungs and abdomen normal.',
      'Routine adult exam, no abnormal findings.',
      'Lipid panel, A1c and metabolic panel ordered. Colon cancer screening discussed. Return in one year.',
      'Z00.00', 'Encounter for general adult medical examination without abnormal findings', '98.2', '66', '118', '76', '99']
    else array['Establishing care',
      'New patient establishing care after moving from Houston. Prior records requested.',
      'BP 126/82, HR 74. Exam normal.',
      'Establishing care.',
      'Records release signed. Routine labs ordered. Follow-up in 3 months.',
      'Z00.00', 'Encounter for general adult medical examination without abnormal findings', '98.3', '74', '126', '82', '98']
  end
$$;

-- A Medicare member ID in the real format (11 characters, no S, L, O, I, B or Z), made up.
create or replace function app.demo_mbi(n bigint) returns text language sql immutable as $$
  with a as (select 'ACDEFGHJKMNPQRTUVWXY'::text as l, 'ACDEFGHJKMNPQRTUVWXY0123456789'::text as an)
  select (1 + n % 9)::text || substr(l, 1 + (n / 9 % 20)::int, 1) || substr(an, 1 + (n / 7 % 30)::int, 1) || (n / 11 % 10)::text
      || substr(l, 1 + (n / 13 % 20)::int, 1) || substr(an, 1 + (n / 17 % 30)::int, 1) || (n / 19 % 10)::text
      || substr(l, 1 + (n / 23 % 20)::int, 1) || substr(l, 1 + (n / 29 % 20)::int, 1) || lpad((n / 31 % 100)::text, 2, '0')
    from a
$$;

create or replace function app.seed_clinic(ws uuid, people uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  ruiz uuid; bennett uuid; cole uuid; sup1 uuid; sup2 uuid; flu uuid; tdap uuid; strep uuid; v_lot uuid; p uuid; i integer; e uuid; a record; today date := current_date;
  w public.workspaces; prob text; plabel text; k text; nt text[]; obj text; open_note boolean; last2 uuid[]; d date; yrs integer; h bigint; mk integer;
  meds text[][] := array[['Lisinopril', '10 mg', 'once daily', 'I10', 'Hypertension'], ['Metformin', '500 mg', 'twice daily', 'E11.9', 'Type 2 diabetes'],
                         ['Atorvastatin', '20 mg', 'nightly', 'E78.5', 'Hyperlipidemia'], ['Levothyroxine', '50 mcg', 'once daily', 'E03.9', 'Hypothyroidism'],
                         ['Albuterol inhaler', '2 puffs', 'as needed', 'J45.20', 'Mild intermittent asthma']];
begin
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Dr. Elena Ruiz', 'Physician', '#72bbff') returning id into ruiz;
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Dr. Paul Bennett', 'Physician', '#63d6a3') returning id into bennett;
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Jamie Cole, NP', 'Nurse practitioner', '#f1b552') returning id into cole;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Rosa Medina, RN', 'Triage nurse', false), (ws, 'Tina Perez', 'Medical assistant', false), (ws, 'Luz Ortega', 'Front desk', false);
  insert into public.services (workspace_id, name, category, minutes, price, staff_ids) values
    (ws, 'New patient visit', 'Visits', 40, 165, array[ruiz, bennett]), (ws, 'Annual physical', 'Visits', 40, 185, array[ruiz, bennett]),
    (ws, 'Follow-up visit', 'Visits', 20, 95, null), (ws, 'Sick visit', 'Visits', 20, 95, null),
    (ws, 'Telehealth visit', 'Visits', 20, 75, null), (ws, 'Flu shot', 'Immunizations', 10, 40, array[cole]);
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;

  -- Who the patients are and what covers them, before anyone's seen. Each
  -- patient's id is hashed once and its digits drawn on separately, so
  -- insurance, allergies and conditions don't line up by accident.
  i := 0;
  foreach p in array people loop
    i := i + 1;
    select extract(year from age(today, c.dob))::int into yrs from public.contacts c where c.id = p;
    h := abs(hashtext(p::text))::bigint;
    -- Nine in ten have insurance: Medicare from 65, and under 65 mostly employer plans, some Medicaid.
    if h % 10 <> 0 then
      insert into public.insurance_policies (workspace_id, contact_id, payer, member_id, group_no)
      select ws, p, x.payer,
             case x.payer when 'Medicare' then app.demo_mbi(h) when 'Texas Medicaid' then lpad((h % 1000000000)::text, 9, '5')
                  else 'XJ' || lpad((i * 7919 % 1000000)::text, 7, '0') end,
             case when x.payer in ('Medicare', 'Texas Medicaid') then '' else 'G' || (1000 + i * 13) end
        from (select case when yrs >= 65 and (h / 10) % 10 < 9 then 'Medicare'
                          else (array['Blue Cross Blue Shield of Texas', 'Blue Cross Blue Shield of Texas', 'Blue Cross Blue Shield of Texas', 'Aetna', 'Aetna',
                                      'UnitedHealthcare', 'UnitedHealthcare', 'Cigna', 'Texas Medicaid', 'Texas Medicaid'])[1 + (h / 100) % 10] end as payer) x;
    end if;
    if (h / 1000) % 4 = 0 then
      insert into public.allergies (workspace_id, contact_id, substance, reaction, severity)
      values (ws, p, (array['Penicillin', 'Sulfa', 'Latex', 'Codeine'])[1 + (h / 10000) % 4], (array['Hives', 'Rash', 'Swelling', 'Nausea'])[1 + (h / 40000) % 4],
              (array['moderate', 'mild', 'severe'])[1 + (h / 160000) % 3]);
    end if;
    -- Long-term conditions come with age.
    if (h / 1000000) % 100 < (case when yrs >= 65 then 75 when yrs >= 45 then 55 else 30 end) then
      mk := 1 + (h / 100000000) % 5;
      insert into public.medications (workspace_id, contact_id, name, dose, frequency, started_on)
      values (ws, p, meds[mk][1], meds[mk][2], meds[mk][3], today - (220 + i * 9 % 900));
      insert into public.problems (workspace_id, contact_id, icd10, description, noted_on)
      values (ws, p, meds[mk][4], meds[mk][5], today - (220 + i * 9 % 900));
    end if;
  end loop;
  perform app.seed_clinic_billing_setup(ws);

  -- About fifteen visits a provider a day: a busy, ordinary family practice.
  perform app.seed_schedule(ws, people, 0.55);

  insert into public.suppliers (workspace_id, name, contact, phone, lead_days) values (ws, 'Lone Star Medical Supply', 'Order desk', '2105550190', 2) returning id into sup1;
  insert into public.suppliers (workspace_id, name, contact, phone, lead_days) values (ws, 'Gulf Coast Biologics', 'Rep: Dana Kim', '7135550120', 5) returning id into sup2;
  flu := app.seed_item(ws, 'Influenza vaccine 2026–27', 'Vaccines', 'dose', 18.5, null, 0, 20, 50, sup2, true, 'VAC-FLU');
  perform app.seed_lot(ws, flu, 'FLU-A231', today + 38, 50);
  perform app.seed_lot(ws, flu, 'FLU-B118', today + 160, 30);
  tdap := app.seed_item(ws, 'Tdap vaccine', 'Vaccines', 'dose', 42, null, 0, 8, 10, sup2, true, 'VAC-TDAP');
  perform app.seed_lot(ws, tdap, 'TD-7731', today + 300, 6);
  strep := app.seed_item(ws, 'Rapid strep test', 'Lab', 'test', 3.2, null, 0, 15, 50, sup1, true, 'LAB-STREP');
  perform app.seed_lot(ws, strep, 'RS-0412', today - 5, 5);
  perform app.seed_lot(ws, strep, 'RS-0519', today + 22, 14);
  perform app.seed_item(ws, 'Nitrile gloves, medium', 'Supplies', 'box', 9.5, null, 14, 10, 20, sup1, false, 'SUP-GLV-M');
  perform app.seed_item(ws, 'Exam table paper', 'Supplies', 'roll', 6.25, null, 9, 12, 24, sup1, false, 'SUP-PAPER');
  perform app.seed_item(ws, '3 mL syringes', 'Supplies', 'box', 14, null, 6, 4, 10, sup1, false, 'SUP-SYR3');
  perform app.seed_item(ws, 'Alcohol prep pads', 'Supplies', 'box', 3.8, null, 22, 8, 20, sup1, false, 'SUP-ALC');
  perform app.seed_item(ws, 'Urine specimen cups', 'Lab', 'case', 21, null, 3, 4, 6, sup1, false, 'LAB-CUP');
  perform app.seed_item(ws, 'Procedure masks', 'Supplies', 'box', 7.5, null, 7, 6, 12, sup1, false, 'SUP-MASK');


  -- Every past visit has a note that fits the visit and the patient: a sick
  -- visit gets an acute problem, a follow-up gets the patient's own chronic
  -- condition, telehealth has no vitals. The two latest are left unsigned,
  -- as they would be at the end of a real clinic day.
  select array_agg(x.id order by x.starts_at desc) into last2 from (
    select ap.id, ap.starts_at from public.appointments ap join public.services sv on sv.id = ap.service_id
     where ap.workspace_id = ws and ap.status = 'completed' and sv.name <> 'Flu shot' order by ap.starts_at desc limit 2) x;
  for a in
    select ap.id from public.appointments ap join public.services s on s.id = ap.service_id
     where ap.workspace_id = ws and ap.status = 'completed' and s.name <> 'Flu shot' order by ap.starts_at
  loop
    perform app.demo_visit(a.id, a.id = any (last2));
  end loop;

  -- Patients with a long-term condition have history: follow-ups three and six months back.
  for p, prob in
    select pr.contact_id, pr.icd10 from public.problems pr
     where pr.workspace_id = ws
       and not exists (select 1 from public.appointments ap join public.services sv on sv.id = ap.service_id
                        where ap.contact_id = pr.contact_id and sv.name = 'New patient visit')
  loop
    nt := app.note_tpl(prob);
    foreach d in array array[today - 92 - abs(hashtext(p::text)) % 20, today - 183 - abs(hashtext(p::text)) % 20] loop
      insert into public.encounters (workspace_id, contact_id, provider_id, visit_type, reason, status, started_at, signed_at)
      values (ws, p, (array[ruiz, bennett, cole])[1 + abs(hashtext(p::text || d::text)) % 3], 'Follow-up visit', nt[1], 'signed',
              app.local_ts(w, d, 600), app.local_ts(w, d, 640))
      returning id into e;
      insert into public.clinical_notes (workspace_id, encounter_id, subjective, objective, assessment, plan, codes, status)
      values (ws, e, nt[2], nt[3], nt[4], nt[5], jsonb_build_array(jsonb_build_object('code', nt[6], 'label', nt[7])), 'signed');
      insert into public.vitals (workspace_id, contact_id, encounter_id, taken_at, temp_f, hr, bp_sys, bp_dia, spo2, weight_lb)
      values (ws, p, e, app.local_ts(w, d, 600), nt[8]::numeric, nt[9]::int, nt[10]::int + 4, nt[11]::int + 2, nt[12]::int, 128 + abs(hashtext(p::text)) % 90);
    end loop;
  end loop;

  -- Flu shots given from the real lots, so the counts above went down when they were.
  for a in select ap.id from public.appointments ap join public.services s on s.id = ap.service_id where ap.workspace_id = ws and ap.status = 'completed' and s.name = 'Flu shot' order by ap.starts_at loop
    perform app.demo_visit(a.id, false);
  end loop;

  -- Claims for the visits, in every state a real practice has them.
  perform app.seed_clinic_claims(ws);

  insert into public.refill_requests (workspace_id, contact_id, medication, pharmacy, question, source, created_at)
  select ws, m.contact_id, m.name || ' ' || m.dose, (array['Walgreens, Culebra Rd', 'H-E-B Pharmacy, Bandera Rd', 'CVS, Fredericksburg Rd'])[1 + (row_number() over ()) % 3],
         case when row_number() over () = 1 then 'Is it OK to take with ibuprofen?' else '' end, 'aide', now() - (row_number() over ()) * interval '3 hours'
    from public.medications m where m.workspace_id = ws limit 3;
end $$;

/* ═══════════════════════ the coffee truck ═══════════════════════ */

create or replace function app.seed_restaurant(ws uuid, people uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; sup1 uuid; sup2 uuid; it jsonb := '{}'; mi jsonb := '{}'; o uuid; d date; today date; n integer; k integer; pick text; t timestamptz; h jsonb; v uuid;
  menu text[][] := array[['Drip coffee', 'Coffee', '3.75', 'bar'], ['Latte', 'Coffee', '5.50', 'bar'], ['Cortado', 'Coffee', '4.25', 'bar'], ['Horchata latte', 'Coffee', '6.25', 'bar'],
                         ['Chai latte', 'Coffee', '5.50', 'bar'], ['Cold brew', 'Coffee', '5.00', 'bar'], ['Mexican hot chocolate', 'Coffee', '4.25', 'bar'],
                         ['Potato and egg taco', 'Tacos', '3.75', 'kitchen'], ['Chorizo and egg taco', 'Tacos', '3.75', 'kitchen'], ['Bean and cheese taco', 'Tacos', '3.75', 'kitchen'], ['Concha', 'Bakery', '3.00', 'counter']];
  stock text[][] := array[['Espresso beans', 'lb', '11.50', '9', '5', '10'], ['Drip coffee beans', 'lb', '8.75', '6', '4', '10'], ['Whole milk', 'gal', '4.10', '30', '6', '12'],
                          ['Oat milk', 'carton', '3.60', '11', '6', '12'], ['Horchata syrup', 'bottle', '12.00', '5', '2', '4'], ['Chai concentrate', 'carton', '6.80', '9', '3', '6'],
                          ['Cold brew concentrate', 'gal', '14.00', '9', '3', '5'], ['Cocoa mix', 'lb', '7.20', '6', '2', '4'], ['Flour tortillas', 'dozen', '2.40', '40', '10', '30'],
                          ['Eggs', 'dozen', '3.90', '30', '8', '20'], ['Potatoes', 'lb', '0.90', '45', '10', '40'], ['Chorizo', 'lb', '4.50', '16', '5', '12'],
                          ['Refried beans', 'lb', '1.60', '20', '5', '15'], ['Shredded cheese', 'lb', '4.20', '5', '4', '10'], ['Conchas', 'each', '0.95', '48', '12', '36'],
                          ['Cups, 12 oz', 'each', '0.11', '700', '150', '500'], ['Cups, 16 oz', 'each', '0.13', '300', '200', '500']];
  recipes text[][] := array[['Drip coffee', 'Drip coffee beans', '0.035'], ['Drip coffee', 'Cups, 12 oz', '1'],
    ['Latte', 'Espresso beans', '0.04'], ['Latte', 'Whole milk', '0.08'], ['Latte', 'Cups, 16 oz', '1'],
    ['Cortado', 'Espresso beans', '0.04'], ['Cortado', 'Whole milk', '0.03'], ['Cortado', 'Cups, 12 oz', '1'],
    ['Horchata latte', 'Espresso beans', '0.04'], ['Horchata latte', 'Whole milk', '0.07'], ['Horchata latte', 'Horchata syrup', '0.04'], ['Horchata latte', 'Cups, 16 oz', '1'],
    ['Chai latte', 'Chai concentrate', '0.12'], ['Chai latte', 'Oat milk', '0.15'], ['Chai latte', 'Cups, 16 oz', '1'],
    ['Cold brew', 'Cold brew concentrate', '0.06'], ['Cold brew', 'Cups, 16 oz', '1'],
    ['Mexican hot chocolate', 'Cocoa mix', '0.06'], ['Mexican hot chocolate', 'Whole milk', '0.07'], ['Mexican hot chocolate', 'Cups, 12 oz', '1'],
    ['Potato and egg taco', 'Flour tortillas', '0.0833'], ['Potato and egg taco', 'Eggs', '0.1667'], ['Potato and egg taco', 'Potatoes', '0.25'],
    ['Chorizo and egg taco', 'Flour tortillas', '0.0833'], ['Chorizo and egg taco', 'Eggs', '0.1667'], ['Chorizo and egg taco', 'Chorizo', '0.15'],
    ['Bean and cheese taco', 'Flour tortillas', '0.0833'], ['Bean and cheese taco', 'Refried beans', '0.2'], ['Bean and cheese taco', 'Shredded cheese', '0.06'],
    ['Concha', 'Conchas', '1']];
  r text[];
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Ana Ruiz', 'Owner', false), (ws, 'Mateo Garza', 'Barista', false), (ws, 'Celia Reyes', 'Barista', false), (ws, 'Joaquín Flores', 'Cook', false);
  insert into public.suppliers (workspace_id, name, contact, phone, lead_days) values (ws, 'Hill Country Roasters', 'Wholesale', '5125550140', 3) returning id into sup1;
  insert into public.suppliers (workspace_id, name, contact, phone, lead_days) values (ws, 'Alamo Restaurant Supply', 'Route 14', '2105550177', 1) returning id into sup2;
  foreach r slice 1 in array stock loop
    v := app.seed_item(ws, r[1], case when r[1] like 'Cups%' then 'Packaging' when r[1] in ('Espresso beans', 'Drip coffee beans') then 'Coffee' else 'Food' end, r[2],
                       -- A busy window keeps more on hand and reorders more; a few things still run low by today.
                       r[3]::numeric, null, round(r[4]::numeric * 2.5, 1), round(r[5]::numeric * 2.5, 1), round(r[6]::numeric * 2.5, 1), case when r[1] like '%beans' and r[1] <> 'Refried beans' then sup1 else sup2 end);
    it := it || jsonb_build_object(r[1], v);
  end loop;
  foreach r slice 1 in array menu loop
    insert into public.menu_items (workspace_id, name, category, price, station) values (ws, r[1], r[2], r[3]::numeric, r[4]) returning id into v;
    mi := mi || jsonb_build_object(r[1], v);
  end loop;
  foreach r slice 1 in array recipes loop
    insert into public.recipe_lines (workspace_id, menu_item_id, item_id, qty) values (ws, (mi ->> r[1])::uuid, (it ->> r[2])::uuid, r[3]::numeric);
  end loop;
  -- Mornings at the window since the start of last month. This week's orders take their
  -- ingredients off the shelf; older ones were already counted against past deliveries.
  for d in select generate_series(date_trunc('month', today - interval '1 month')::date, today, interval '1 day')::date loop
    h := w.hours -> extract(dow from d)::int;
    continue when h is null or jsonb_typeof(h) = 'null';
    -- Times drawn first and put in order, so ticket numbers run with the clock.
    for t in select x from (select app.local_ts(w, d, (h ->> 0)::int + floor(random() * ((h ->> 1)::int - (h ->> 0)::int))::int) as x
                              from generate_series(1, 58 + floor(random() * 26)::int)) s order by x loop
      continue when t > now();
      insert into public.orders (workspace_id, contact_id, customer_name, channel, status, placed_at, stock_applied)
      values (ws, case when random() < 0.4 then people[1 + floor(random() * array_length(people, 1))::int] end,
              (array['Priya', 'Jordan', 'Teresa', 'Andre', 'Mari', 'Gabe', 'Luz', 'Omar', 'Sofia', 'Rudy'])[1 + floor(random() * 10)::int],
              (array['counter', 'counter', 'online', 'aide', 'phone'])[1 + floor(random() * 5)::int], 'new', t, d < today - 7) returning id into o;
      for k in 1 .. 1 + floor(random() * 3)::int loop
        pick := menu[1 + floor(random() * array_length(menu, 1))::int][1];
        insert into public.order_lines (workspace_id, order_id, menu_item_id, name, qty, unit_price)
        select ws, o, m.id, m.name, 1, m.price from public.menu_items m where m.id = (mi ->> pick)::uuid;
      end loop;
      update public.orders set status = case when t > now() - interval '12 minutes' then 'preparing' else 'completed' end,
                               paid = true, ready_at = case when t > now() - interval '12 minutes' then null else t + make_interval(mins => 3 + floor(random() * 7)::int) end
       where id = o;
    end loop;
  end loop;
end $$;

/* ═══════════════════════ the contractor ═══════════════════════ */

create or replace function app.seed_contractor(ws uuid, people uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  ray uuid; sam uuid; hector uuid; luis uuid; sup uuid; it jsonb := '{}'; v uuid; j uuid; est uuid; inv uuid; today date := current_date; i integer := 0;
  mats text[][] := array[['Architectural shingles', 'bundle', '38', '120', '60', '120'], ['Synthetic underlayment', 'roll', '95', '18', '8', '12'],
                         ['Ice and water shield', 'roll', '85', '9', '10', '12'], ['Drip edge, 10 ft', 'piece', '9', '80', '30', '60'],
                         ['Roofing nails, 1-1/4 in', 'box', '42', '14', '6', '10'], ['Ridge cap', 'bundle', '55', '16', '8', '12'],
                         ['Pipe boot, 3 in', 'each', '12', '22', '10', '20'], ['OSB decking, 7/16 in', 'sheet', '18', '40', '20', '40'],
                         ['Seamless gutter, 6 in', 'ft', '4.5', '300', '120', '300'], ['Roof sealant', 'tube', '9', '18', '12', '24'],
                         ['Drywall, 1/2 in', 'sheet', '14', '30', '20', '40']];
  jobs text[][] := array[
    ['Hail damage, full roof replacement', 'Storm damage', 'Helotes', 'complete', '16800'], ['Leak repair, back bedroom', 'Leak repair', 'Alamo Heights', 'complete', '780'],
    ['Kitchen remodel', 'Kitchen remodel', 'Stone Oak', 'in_progress', '41500'], ['Roof replacement, 2,100 sq ft', 'Roof replacement', 'Schertz', 'in_progress', '13900'],
    ['Gutter replacement', 'Other', 'Converse', 'scheduled', '3200'], ['Primary bath remodel', 'Bathroom remodel', 'Boerne', 'scheduled', '22400'],
    ['Storm damage repair, garage', 'Storm damage', 'Universal City', 'estimating', '4600'], ['Roof replacement, two-story', 'Roof replacement', 'New Braunfels', 'estimating', '17200'],
    ['Leak around chimney', 'Leak repair', 'Olmos Park', 'lead', '0'], ['Hail inspection', 'Storm damage', 'Leon Valley', 'lead', '0'],
    ['Guest bath refresh', 'Bathroom remodel', 'Shavano Park', 'punch_list', '11800'], ['Patio cover, metal roof', 'Other', 'Selma', 'lost', '6900']];
  r text[];
begin
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Ray Salinas', 'Owner', '#72bbff') returning id into ray;
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Sam Ortiz', 'Estimator', '#63d6a3') returning id into sam;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Hector Vega', 'Crew lead', false) returning id into hector;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Luis Moreno', 'Crew lead', false) returning id into luis;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Dee Brooks', 'Office manager', false);
  insert into public.services (workspace_id, name, category, minutes, price, staff_ids) values
    (ws, 'Inspection', 'Visits', 60, 0, array[ray, sam]), (ws, 'Estimate walkthrough', 'Visits', 90, 0, array[ray, sam]);
  perform app.seed_schedule(ws, people, 0.22);
  insert into public.suppliers (workspace_id, name, contact, phone, lead_days) values (ws, 'Bexar Roofing Supply', 'Counter', '2105550166', 1) returning id into sup;
  foreach r slice 1 in array mats loop
    v := app.seed_item(ws, r[1], case when r[1] like 'Drywall%' then 'Remodel' else 'Roofing' end, r[2], r[3]::numeric, null, r[4]::numeric, r[5]::numeric, r[6]::numeric, sup);
    it := it || jsonb_build_object(r[1], v);
  end loop;
  foreach r slice 1 in array jobs loop
    i := i + 1;
    insert into public.jobs (workspace_id, contact_id, title, address, kind, stage, value, starts_on, ends_on, crew, created_at)
    values (ws, people[i], r[1], (100 + i * 37) || ' ' || (array['Agarita Ln', 'Cedar Elm', 'Mesquite Rd', 'Huisache Ave', 'Pecan Valley Dr', 'Live Oak St'])[1 + i % 6] || ', ' || r[3],
            r[2], r[4], r[5]::numeric,
            case r[4] when 'complete' then today - 30 + i when 'in_progress' then today - 6 + i when 'punch_list' then today - 20 when 'scheduled' then today + 5 + i * 2 end,
            case r[4] when 'complete' then today - 20 + i when 'in_progress' then today + 10 + i when 'punch_list' then today - 2 when 'scheduled' then today + 15 + i * 2 end,
            case when r[4] in ('complete', 'in_progress', 'scheduled', 'punch_list') then array[case when i % 2 = 0 then hector else luis end] else '{}' end,
            now() - (40 - i * 3) * interval '1 day')
    returning id into j;
    if r[4] not in ('lead') then
      insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, issued_on, notes)
      values (ws, 'estimate', people[i], j, case when r[4] = 'estimating' then 'open' when r[4] = 'lost' then 'declined' else 'accepted' end, 0.0825, today - 35 + i, r[1])
      returning id into est;
      insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable) values
        (ws, est, 'labor', 'Labor: ' || lower(r[1]), 1, round(r[5]::numeric * 0.55, 2), false),
        (ws, est, 'material', 'Materials and disposal', 1, round(r[5]::numeric * 0.45 / 1.0825, 2), true);
      if r[4] in ('complete', 'in_progress', 'punch_list') then
        inv := app.estimate_to_invoice(est);
        update public.invoices set issued_on = today - 25 + i, due_on = today + 5 + i where id = inv;
        if r[4] = 'complete' then
          insert into public.payments (workspace_id, invoice_id, amount, method, received_at) select ws, inv, total, 'check', now() - interval '6 days' from public.invoices where id = inv;
        elsif r[4] = 'in_progress' then
          insert into public.payments (workspace_id, invoice_id, amount, method, received_at) select ws, inv, round(total / 2, 2), 'check', now() - interval '5 days' from public.invoices where id = inv;
        end if;
      end if;
    end if;
    if r[4] in ('complete', 'in_progress', 'punch_list') and r[2] in ('Storm damage', 'Roof replacement', 'Leak repair') then
      insert into public.stock_moves (workspace_id, item_id, qty, reason, ref_type, ref_id, created_at) values
        (ws, (it ->> 'Architectural shingles')::uuid, -(case when r[2] = 'Leak repair' then 3 else 66 end), 'job', 'job', j, now() - interval '7 days'),
        (ws, (it ->> 'Synthetic underlayment')::uuid, -(case when r[2] = 'Leak repair' then 1 else 5 end), 'job', 'job', j, now() - interval '7 days'),
        (ws, (it ->> 'Roofing nails, 1-1/4 in')::uuid, -(case when r[2] = 'Leak repair' then 1 else 4 end), 'job', 'job', j, now() - interval '7 days');
    end if;
  end loop;
end $$;

/* ═══════════════════════ the gym and massage studio ═══════════════════════ */

create or replace function app.seed_wellness(ws uuid, people uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  marcus uuid; alma uuid; nora uuid; eli uuid; sup uuid; monthly uuid; annual uuid; pack uuid; massage uuid; p uuid; i integer := 0; m uuid; d date; today date := current_date; k integer; inv uuid;
begin
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Kim Tran', 'Owner', false);
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Marcus Webb', 'Trainer', '#72bbff') returning id into marcus;
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Alma Cruz', 'Trainer', '#63d6a3') returning id into alma;
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Nora Patel, LMT', 'Massage therapist', '#f1b552') returning id into nora;
  insert into public.staff (workspace_id, name, title, color) values (ws, 'Eli Reyes, LMT', 'Massage therapist', '#c49bff') returning id into eli;
  insert into public.staff (workspace_id, name, title, bookable) values (ws, 'Gabe Flores', 'Front desk', false);
  insert into public.services (workspace_id, name, category, minutes, price, staff_ids) values
    (ws, 'Massage, 60 min', 'Massage', 60, 85, array[nora, eli]), (ws, 'Massage, 90 min', 'Massage', 90, 120, array[nora, eli]),
    (ws, 'Personal training', 'Training', 60, 70, array[marcus, alma]), (ws, 'Intro session', 'Training', 30, 0, array[marcus, alma]);
  perform app.seed_schedule(ws, people, 0.45);
  insert into public.membership_plans (workspace_id, name, price, period, visits) values (ws, 'Monthly unlimited', 49, 'month', null) returning id into monthly;
  insert into public.membership_plans (workspace_id, name, price, period, visits) values (ws, 'Annual', 499, 'year', null) returning id into annual;
  insert into public.membership_plans (workspace_id, name, price, period, visits) values (ws, '10-visit pack', 120, 'pack', 10) returning id into pack;
  insert into public.membership_plans (workspace_id, name, price, period, visits) values (ws, 'Massage club', 69, 'month', null) returning id into massage;
  foreach p in array people loop
    i := i + 1;
    continue when i % 9 = 0;
    insert into public.memberships (workspace_id, contact_id, plan_id, status, started_on, renews_on, visits_left)
    values (ws, p, case when i % 7 = 0 then annual when i % 5 = 0 then pack when i % 6 = 0 then massage else monthly end,
            case when i % 13 = 0 then 'cancelled' else 'active' end, today - (20 + i * 11),
            case when i % 5 = 0 then null when i % 11 = 0 then today - 3 when i % 7 = 0 then today + 200 - i else today + (i % 28) + 1 end,
            case when i % 5 = 0 then i % 4 else null end)
    returning id into m;
    for k in 1 .. 1 + i % 6 loop
      d := today - (k * 2 + i % 3);
      insert into public.check_ins (workspace_id, contact_id, membership_id, at) values (ws, p, m, (d + interval '6 hours' + (i % 12) * interval '1 hour')::timestamp at time zone 'America/Chicago');
    end loop;
    if i % 7 <> 0 and i % 5 <> 0 then
      insert into public.invoices (workspace_id, kind, contact_id, status, issued_on, due_on) values (ws, 'invoice', p, 'open', today - (i % 28), today - (i % 28)) returning id into inv;
      insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
      select ws, inv, 'membership', pl.name || ', monthly', 1, pl.price from public.memberships ms join public.membership_plans pl on pl.id = ms.plan_id where ms.id = m;
      if i % 11 <> 0 then insert into public.payments (workspace_id, invoice_id, amount, method) select ws, inv, total, 'card' from public.invoices where id = inv; end if;
    end if;
  end loop;
  insert into public.suppliers (workspace_id, name, contact, lead_days) values (ws, 'Texas Fitness Wholesale', 'Online orders', 4) returning id into sup;
  perform app.seed_item(ws, 'Protein bar', 'Retail', 'each', 1.1, 3, 46, 24, 48, sup);
  perform app.seed_item(ws, 'Electrolyte drink', 'Retail', 'each', 0.85, 2.5, 18, 24, 48, sup);
  perform app.seed_item(ws, 'Resistance band set', 'Retail', 'set', 6, 15, 9, 4, 8, sup);
  perform app.seed_item(ws, 'Massage oil', 'Supplies', 'bottle', 11, null, 5, 4, 8, sup);
  perform app.seed_item(ws, 'Towels', 'Supplies', 'each', 2.2, null, 140, 80, 60, sup);
end $$;

/* ═══════════════════════ building and rebuilding the demos ═══════════════════════ */

create or replace function app.seed_demo(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; people uuid[] := '{}'; cid uuid; i integer;
  firsts text[] := array['Maria', 'Carmen', 'Derek', 'Andre', 'Bianca', 'Carlos', 'Elena', 'Frankie', 'Gabriel', 'Hector', 'Isabel', 'Jordan', 'Kevin', 'Luz', 'Marisol', 'Nathan',
                         'Omar', 'Paz', 'Rudy', 'Sofia', 'Gustavo', 'Yvette', 'Priya', 'Teresa', 'Victor', 'Alma', 'Ruben', 'Nora', 'Diego', 'Gloria', 'Lena', 'Ramon', 'Celeste', 'Ivan', 'Julia', 'Tomas'];
  lasts text[] := array['Lopez', 'Delgado', 'Shaw', 'Garza', 'Nguyen', 'Ramirez', 'Fischer', 'Okafor', 'Salinas', 'Brooks', 'Trevino', 'Kim', 'Castillo', 'Moreno', 'Patel', 'Vega',
                        'Hernandez', 'Reyes', 'Flores', 'Martinez', 'Ortiz', 'Webb', 'Tran', 'Cruz', 'Mendoza', 'Rivera', 'Sanchez', 'Torres', 'Morales', 'Bennett', 'Aguilar', 'Pena', 'Ruiz', 'Dominguez', 'Campos', 'Ibarra'];
  f integer; l integer; total integer;
begin
  perform set_config('app.seeding', 'on', true);
  -- The books are posted once at the end, not row by row.
  perform set_config('app.books_quiet', 'on', true);
  perform setseed(0.27);
  select * into w from public.workspaces where id = ws;
  -- A practice or a gym knows a few hundred people; a coffee window or a roofer, a few dozen.
  total := case w.industry when 'clinic' then 240 when 'wellness' then 96 when 'oil_gas' then 0 else 36 end;
  for i in 1 .. total loop
    f := 1 + (i - 1) % 36;
    l := 1 + ((i - 1) * 7 + (i - 1) / 36) % 36;
    if i <= 36 then l := i; end if;
    continue when i > 36 and l = f;
    insert into public.contacts (workspace_id, first_name, last_name, dob, phone, email, lang, created_at)
    values (ws, firsts[f], lasts[l],
            case when w.industry in ('clinic', 'wellness') then date '1948-01-01' + (i * 523 % 20000) end,
            '210555' || lpad(((1100 + i * 41) % 10000)::text, 4, '0'),
            lower(firsts[f]) || '.' || lower(lasts[l]) || case when i > 36 then (i % 97)::text else '' end || '@example.com',
            case when i % 4 = 1 then 'es' else 'en' end, now() - ((i * 37) % 900 + 30) * interval '1 day')
    returning id into cid;
    people := people || cid;
  end loop;
  case w.industry
    when 'clinic' then perform app.seed_clinic(ws, people);
    when 'restaurant' then perform app.seed_restaurant(ws, people);
    when 'contractor' then perform app.seed_contractor(ws, people);
    when 'wellness' then perform app.seed_wellness(ws, people);
    when 'oil_gas' then perform app.seed_oil(ws);
  end case;
  perform app.seed_work(ws);
  perform app.seed_payroll(ws);
  -- The texts AIDE handled, in each business's own words.
  insert into public.messages (workspace_id, contact_id, direction, body, by_aide, created_at)
  select ws, people[x.who], x.dir, x.body, x.dir = 'out', now() - x.ago
    from (values
      ('clinic', 1, 'in', 'Hi, can I move my appointment to later this week?', interval '51 minutes'),
      ('clinic', 1, 'out', 'Sure. Dr. Ruiz has Thursday at 2:20 PM or Friday at 10:00 AM. Which works?', interval '50 minutes'),
      ('clinic', 2, 'in', '¿Tienen algo disponible mañana en la mañana?', interval '3 hours 1 minute'),
      ('clinic', 2, 'out', 'Mañana tengo a las 9:00 o a las 9:40 con el Dr. Bennett. ¿Le aparto una?', interval '3 hours'),
      ('restaurant', 1, 'in', 'Are you open Christmas Eve?', interval '52 minutes'),
      ('restaurant', 1, 'out', 'We are, 7 AM to 1 PM on the 24th. Closed Christmas Day.', interval '51 minutes'),
      ('restaurant', 2, 'in', 'Can I get 2 dozen breakfast tacos for pickup Friday at 8?', interval '3 hours 2 minutes'),
      ('restaurant', 2, 'out', 'Yes. 24 tacos for Friday at 8:00 AM. Which kinds, and how many of each?', interval '3 hours 1 minute'),
      ('contractor', 1, 'in', 'Hail hit our roof last night. Can someone come look?', interval '55 minutes'),
      ('contractor', 1, 'out', 'Sorry to hear it. Sam can inspect Tuesday at 9 AM or Wednesday at 1 PM. Which works?', interval '54 minutes'),
      ('contractor', 2, 'in', 'Did you get the adjuster''s report I sent?', interval '4 hours 1 minute'),
      ('contractor', 2, 'out', 'It''s on file with your job. Sam will call you today about the estimate.', interval '4 hours'),
      ('wellness', 1, 'in', 'Any massage openings Saturday?', interval '48 minutes'),
      ('wellness', 1, 'out', 'Saturday I have 10:00 AM with Nora or 1:30 PM with Eli. Want one?', interval '47 minutes'),
      ('wellness', 2, 'in', 'Can I freeze my membership for a month?', interval '2 hours 31 minutes'),
      ('wellness', 2, 'out', 'You can. I''ve asked the front desk to pause it. Starting today, or on the 1st?', interval '2 hours 30 minutes')
    ) as x(industry, who, dir, body, ago)
   where x.industry = w.industry::text;
  -- What AIDE and the team sent went out; what came in was received.
  update public.messages set status = case when direction = 'out' then 'sent' else 'received' end, channel = 'sms' where workspace_id = ws;
  perform app.seed_snippets(ws);
  perform app.seed_collections(ws);
  perform app.seed_texts(ws);
  perform app.seed_books(ws);
  perform app.seed_portal(ws);
  perform app.seed_cards(ws);
  if w.industry = 'clinic' then perform app.seed_clinic_connect(ws); end if;
  if w.industry = 'contractor' then perform app.seed_jobs_extra(ws); end if;
  if w.industry = 'oil_gas' then perform app.seed_field(ws); end if;
  if w.industry in ('wellness', 'salon', 'restaurant') then perform app.seed_desk(ws); end if;
end $$;

create or replace function app.make_demo(p_industry public.industry, p_name text, p_slug text, p_email text, p_hours jsonb, p_phone text, p_address text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare ws uuid; uid uuid;
begin
  perform set_config('app.seeding', 'on', true);
  insert into public.workspaces (name, slug, industry, is_demo, hours, phone, address)
  values (p_name, p_slug, p_industry, true, p_hours, p_phone, p_address) returning id into ws;
  uid := app.create_auth_user(p_email, encode(extensions.gen_random_bytes(18), 'hex'), p_name || ' demo');
  insert into public.members (workspace_id, user_id, role, name) values (ws, uid, 'owner', 'Demo owner');
  insert into public.demo_accounts (industry, user_id, email, workspace_id, hours, phone, address) values (p_industry, uid, p_email, ws, p_hours, p_phone, p_address);
  perform app.seed_demo(ws);
  perform set_config('app.seeding', 'off', true);
  return ws;
end $$;

/* ═══════════════════════ keeping the demos alive ═══════════════════════ */

-- Every few minutes the demos catch up to the clock, so a visitor at 10 AM
-- sees a morning's work: the clinic's finished visits are billed and charted,
-- the coffee window has taken orders (AIDE's tickets move along the rail),
-- and members have come through the gym door. Anything a visitor made is
-- left alone, apart from their own past bookings being finished like the rest.
create or replace function app.top_up_demos()
returns void language plpgsql security definer set search_path = '' as $$
declare d public.demo_accounts; w public.workspaces; today date; h jsonb; open_t timestamptz; close_t timestamptz; t timestamptz;
        a record; o uuid; n integer; k integer; menu uuid[]; who uuid; m record;
begin
  perform set_config('app.seeding', 'on', true);
  for d in select * from public.demo_accounts loop
    select * into w from public.workspaces where id = d.workspace_id;
    today := (now() at time zone w.timezone)::date;
    h := w.hours -> extract(dow from today)::int;
    open_t := case when h is null or jsonb_typeof(h) = 'null' then null else app.local_ts(w, today, (h ->> 0)::int) end;
    close_t := case when open_t is null then null else app.local_ts(w, today, (h ->> 1)::int) end;

    -- Bookings that have ended are finished and billed (and, at the clinic, charted).
    for a in select ap.id from public.appointments ap
              where ap.workspace_id = w.id and ap.status in ('booked', 'checked_in') and ap.ends_at < now() - interval '10 minutes' and ap.starts_at > now() - interval '3 days'
              order by ap.starts_at loop
      if random() < 0.05 then
        update public.appointments set status = 'no_show' where id = a.id;
      else
        update public.appointments set status = 'completed' where id = a.id;
        perform app.demo_bill(a.id);
        if w.industry = 'clinic' then perform app.demo_visit(a.id, false); end if;
      end if;
    end loop;

    if w.industry = 'restaurant' and open_t is not null and now() > open_t then
      -- AIDE's tickets move along the rail; a visitor's own tickets are theirs to move.
      update public.orders set status = 'completed', paid = true
       where workspace_id = w.id and channel = 'aide' and status in ('new', 'preparing', 'ready') and placed_at < now() - interval '12 minutes';
      update public.orders set status = 'ready'
       where workspace_id = w.id and channel = 'aide' and status in ('new', 'preparing') and placed_at < now() - interval '7 minutes';
      update public.orders set status = 'preparing'
       where workspace_id = w.id and channel = 'aide' and status = 'new' and placed_at < now() - interval '3 minutes';
      select array_agg(id) into menu from public.menu_items where workspace_id = w.id and active;
      select greatest(coalesce(max(placed_at), open_t), open_t) into t from public.orders where workspace_id = w.id and placed_at >= open_t;
      loop
        t := t + make_interval(mins => 5 + floor(random() * 9)::int);
        exit when t > least(now(), close_t);
        insert into public.orders (workspace_id, customer_name, channel, status, placed_at, paid)
        values (w.id, (array['Priya', 'Jordan', 'Teresa', 'Andre', 'Mari', 'Gabe', 'Luz', 'Omar', 'Sofia', 'Rudy', 'Nina', 'Beto'])[1 + floor(random() * 12)::int],
                case when t > now() - interval '12 minutes' then 'aide' else (array['counter', 'counter', 'online', 'aide', 'phone'])[1 + floor(random() * 5)::int] end,
                'new', t, true)
        returning id into o;
        for k in 1 .. 1 + floor(random() * 3)::int loop
          insert into public.order_lines (workspace_id, order_id, menu_item_id, name, qty, unit_price)
          select w.id, o, mi.id, mi.name, 1, mi.price from public.menu_items mi where mi.id = menu[1 + floor(random() * array_length(menu, 1))::int];
        end loop;
        update public.orders set status = case when t < now() - interval '12 minutes' then 'completed' when t < now() - interval '7 minutes' then 'ready'
                                               when t < now() - interval '3 minutes' then 'preparing' else 'new' end,
                                 ready_at = case when t < now() - interval '7 minutes' then t + make_interval(mins => 4 + floor(random() * 5)::int) end
         where id = o;
      end loop;

    elsif w.industry = 'wellness' and open_t is not null and now() > open_t then
      select greatest(coalesce(max(c.at), open_t), open_t) into t from public.check_ins c where c.workspace_id = w.id and c.at >= open_t;
      loop
        t := t + make_interval(mins => 4 + floor(random() * 8)::int);
        exit when t > least(now(), close_t);
        select ms.id, ms.contact_id into m from public.memberships ms join public.membership_plans p on p.id = ms.plan_id
         where ms.workspace_id = w.id and ms.status = 'active' and p.period in ('month', 'year') and (ms.renews_on is null or ms.renews_on >= today)
           and not exists (select 1 from public.check_ins c where c.contact_id = ms.contact_id and c.at >= open_t)
         order by random() limit 1;
        exit when m.id is null;
        insert into public.check_ins (workspace_id, contact_id, membership_id, at) values (w.id, m.contact_id, m.id, t);
      end loop;
    end if;
  end loop;
  perform set_config('app.seeding', 'off', true);
end $$;

-- Nightly: each demo workspace emptied and refilled, keeping its id, name and login.
create or replace function app.reset_demos()
returns void language plpgsql security definer set search_path = '' as $$
declare d public.demo_accounts; w public.workspaces;
begin
  perform set_config('app.seeding', 'on', true);
  for d in select * from public.demo_accounts loop
    select * into w from public.workspaces where id = d.workspace_id;
    delete from public.workspaces where id = w.id;
    -- Back to how it started: the demo's own hours, phone and address, not what a visitor set.
    insert into public.workspaces (id, name, slug, industry, is_demo, hours, phone, address)
    values (w.id, w.name, w.slug, w.industry, true, coalesce(d.hours, w.hours), coalesce(d.phone, w.phone), coalesce(d.address, w.address));
    insert into public.members (workspace_id, user_id, role, name) values (w.id, d.user_id, 'owner', 'Demo owner');
    insert into public.demo_accounts (industry, user_id, email, workspace_id, hours, phone, address) values (d.industry, d.user_id, d.email, w.id, d.hours, d.phone, d.address);
    perform app.seed_demo(w.id);
  end loop;
  perform set_config('app.seeding', 'off', true);
end $$;
