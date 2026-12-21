-- StatXD OS — the demo clinic's billing: who it bills as, its insurers and
-- their rates, and claims for its visits in every state a real practice has
-- them: coded and waiting, sent, rejected, paid, partly paid and denied.

create or replace function app.seed_clinic_billing_setup(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; f text[]; py text[]; pid uuid; c record;
  -- code, description, practice charge, base rate the insurers' rates are built from
  fees text[][] := array[
    ['99202', 'Office visit, new patient, straightforward', '120', '72'], ['99203', 'Office visit, new patient, low complexity', '175', '110'],
    ['99204', 'Office visit, new patient, moderate complexity', '260', '166'], ['99205', 'Office visit, new patient, high complexity', '340', '219'],
    ['99211', 'Office visit, established patient, nurse visit', '45', '24'], ['99212', 'Office visit, established patient, straightforward', '95', '57'],
    ['99213', 'Office visit, established patient, low complexity', '145', '91'], ['99214', 'Office visit, established patient, moderate complexity', '205', '129'],
    ['99215', 'Office visit, established patient, high complexity', '285', '183'],
    ['99385', 'Preventive visit, new patient, 18 to 39', '230', '125'], ['99386', 'Preventive visit, new patient, 40 to 64', '255', '140'],
    ['99387', 'Preventive visit, new patient, 65 and over', '275', '150'], ['99395', 'Preventive visit, established patient, 18 to 39', '210', '115'],
    ['99396', 'Preventive visit, established patient, 40 to 64', '230', '125'], ['99397', 'Preventive visit, established patient, 65 and over', '250', '135'],
    ['G0438', 'Annual wellness visit, first', '260', '170'], ['G0439', 'Annual wellness visit, later years', '190', '135'],
    ['87880', 'Rapid strep test', '45', '16'], ['81002', 'Urine dipstick, no microscope', '20', '4'], ['83036', 'Hemoglobin A1c', '40', '13'],
    ['36415', 'Blood draw', '20', '3'], ['93000', 'ECG with reading', '85', '17'], ['94640', 'Nebulizer treatment', '55', '15'],
    ['69210', 'Earwax removal', '110', '50'], ['96127', 'Brief behavioral health screen', '25', '5'], ['96372', 'Injection into muscle or under the skin', '45', '15'],
    ['20610', 'Joint injection, large joint', '175', '65'], ['J1030', 'Methylprednisolone 40 mg', '25', '4'],
    ['90656', 'Flu vaccine, trivalent, preservative-free', '45', '22'], ['90715', 'Tdap vaccine', '85', '40'],
    ['90471', 'Vaccine given, first', '35', '22'], ['90472', 'Vaccine given, each more', '25', '12'], ['G0008', 'Flu vaccine given (Medicare)', '35', '33'],
    ['G2211', 'Ongoing care of a chronic condition (Medicare add-on)', '25', '16']];
  -- name, electronic payer ID, kind, filing limit in days, copay, coinsurance %, deductible, rate multiple
  payers text[][] := array[
    ['Blue Cross Blue Shield of Texas', '84980', 'commercial', '95', '25', '20', '1500', '1.30'],
    ['Aetna', '60054', 'commercial', '90', '30', '20', '2000', '1.25'],
    ['UnitedHealthcare', '87726', 'commercial', '90', '25', '20', '1500', '1.22'],
    ['Cigna', '62308', 'commercial', '90', '35', '20', '2500', '1.28'],
    ['Medicare', '04412', 'medicare', '365', '0', '20', '283', '1.00'],
    ['Texas Medicaid', '617591011CMSP', 'medicaid', '95', '0', '0', '0', '0.72']];
  women text[] := array['Maria', 'Carmen', 'Bianca', 'Elena', 'Isabel', 'Luz', 'Marisol', 'Paz', 'Sofia', 'Yvette', 'Priya', 'Teresa', 'Alma', 'Nora', 'Gloria', 'Lena', 'Celeste', 'Julia', 'Frankie'];
  men text[] := array['Derek', 'Andre', 'Carlos', 'Gabriel', 'Hector', 'Kevin', 'Nathan', 'Omar', 'Rudy', 'Gustavo', 'Victor', 'Ruben', 'Diego', 'Ramon', 'Ivan', 'Tomas'];
  streets text[] := array['Huebner Rd', 'Wurzbach Rd', 'Babcock Rd', 'Bandera Rd', 'Culebra Rd', 'Fredericksburg Rd', 'Blanco Rd', 'Nacogdoches Rd',
                          'Vance Jackson Rd', 'Callaghan Rd', 'Marbach Rd', 'Potranco Rd'];
  zips text[] := array['78201', '78207', '78209', '78212', '78216', '78223', '78228', '78229', '78230', '78238', '78240', '78249', '78250', '78251'];
begin
  select * into w from public.workspaces where id = ws;
  insert into public.billing_profiles (workspace_id, legal_name, npi, tin, taxonomy, address, city, state, zip, phone, submitter_id, receiver_id, receiver_name, test_mode, self_pay_discount)
  values (ws, 'Larkspur Family Medicine, PLLC', app.npi_make('123456789'), '74-1234567', '207Q00000X', '4800 Fredericksburg Rd, Suite 210', 'San Antonio', 'TX', '78229-3801',
          w.phone, 'LARKSPUR01', 'CLEARINGHOUSE', 'Your clearinghouse', true, 30);
  update public.staff set npi = app.npi_make('124681357'), taxonomy = '207Q00000X' where workspace_id = ws and name = 'Dr. Elena Ruiz';
  update public.staff set npi = app.npi_make('135792468'), taxonomy = '207Q00000X' where workspace_id = ws and name = 'Dr. Paul Bennett';
  update public.staff set npi = app.npi_make('146802579'), taxonomy = '363LF0000X' where workspace_id = ws and name = 'Jamie Cole, NP';

  -- Addresses and sex as the insurers have them. A few ZIP codes are missing, for the checks to catch.
  for c in select ct.id, ct.first_name, row_number() over (order by ct.created_at, ct.id) as n from public.contacts ct where ct.workspace_id = ws loop
    update public.contacts set
      sex = case when c.first_name = any (women) then 'F' when c.first_name = any (men) then 'M' end,
      address = (100 + c.n * 37 % 9800)::text || ' ' || streets[1 + c.n % 12], city = 'San Antonio', state = 'TX',
      zip = case when c.n % 61 = 7 then null else zips[1 + c.n % 14] end
     where id = c.id;
  end loop;

  foreach f slice 1 in array fees loop
    insert into public.fee_schedule (workspace_id, code, description, charge) values (ws, f[1], f[2], f[3]::numeric);
  end loop;
  foreach py slice 1 in array payers loop
    insert into public.payers (workspace_id, name, payer_code, kind, timely_days) values (ws, py[1], py[2], py[3], py[4]::integer) returning id into pid;
    update public.insurance_policies p set
      payer_id = pid, copay = py[5]::numeric, coinsurance = py[6]::numeric, deductible = py[7]::numeric,
      deductible_met = least(py[7]::numeric, round(py[7]::numeric * ((abs(hashtext(p.id::text)) % 100) / 100.0), 2)),
      eligibility = case when abs(hashtext(p.id::text || 'e')) % 100 < 85 then 'active' else 'unknown' end,
      checked_at = case when abs(hashtext(p.id::text || 'e')) % 100 < 85 then now() - (abs(hashtext(p.id::text)) % 40) * interval '1 day' end
     where p.workspace_id = ws and p.payer = py[1];
    foreach f slice 1 in array fees loop
      -- Medicare doesn't pay for routine physicals; it pays the wellness visit instead.
      continue when py[3] = 'medicare' and f[1] ~ '^993[89]';
      -- Only Medicare pays its add-on for ongoing care.
      continue when py[3] <> 'medicare' and f[1] = 'G2211';
      insert into public.payer_rates (workspace_id, payer_id, code, allowed) values (ws, pid, f[1], round(f[4]::numeric * py[8]::numeric, 2));
    end loop;
  end loop;
  -- One plan ended last month; the checks should stop a claim going to it.
  update public.insurance_policies set eligibility = 'inactive', checked_at = now() - interval '3 days', eligibility_note = 'Plan ended last month'
   where id = (select id from public.insurance_policies where workspace_id = ws and payer = 'Aetna' order by id offset 3 limit 1);
end $$;

-- How the demo codes a signed visit, from what the note says: the same
-- answers the app's coding engine gives for these notes.
create or replace function app.demo_coding(p_enc uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e public.encounters; dx text; kind text; age integer; newpt boolean; tele boolean; em text; dxs text[]; lines jsonb; tz text; preventive boolean;
begin
  select * into e from public.encounters where id = p_enc;
  select w.timezone into tz from public.workspaces w where w.id = e.workspace_id;
  select n.codes -> 0 ->> 'code' into dx from public.clinical_notes n where n.encounter_id = e.id;
  select coalesce(py.kind, 'commercial') into kind from public.insurance_policies p left join public.payers py on py.id = p.payer_id
   where p.contact_id = e.contact_id and p.active order by p.id limit 1;
  select extract(year from age((e.started_at at time zone tz)::date, ct.dob))::integer into age from public.contacts ct where ct.id = e.contact_id;
  newpt := app.is_new_patient(e.contact_id, e.started_at);
  tele := e.visit_type = 'Telehealth visit';
  preventive := e.visit_type = 'Annual physical' or dx = 'Z00.00';
  if preventive then
    em := case when kind = 'medicare' then case when newpt then 'G0438' else 'G0439' end
               else case when newpt then '9938' else '9939' end || case when age < 40 then '5' when age < 65 then '6' else '7' end end;
    dxs := array['Z00.00'];
  else
    -- A viral cold is a self-limited problem with over-the-counter care: straightforward. The rest are low complexity.
    em := case when newpt then '9920' else '9921' end || case when dx = 'J06.9' then '2' else '3' end;
    dxs := array[dx];
  end if;
  lines := jsonb_build_array(jsonb_build_object('code', em, 'modifiers', case when tele and kind <> 'medicare' then '["95"]'::jsonb else '[]'::jsonb end, 'pointers', '[1]'::jsonb));
  if not tele then
    if dx = 'J02.0' then lines := lines || jsonb_build_object('code', '87880', 'modifiers', '["QW"]'::jsonb, 'pointers', '[1]'::jsonb); end if;
    if dx = 'N30.00' then lines := lines || jsonb_build_object('code', '81002', 'modifiers', '[]'::jsonb, 'pointers', '[1]'::jsonb); end if;
    -- Labs drawn or run in the office at a follow-up (a new patient's labs are ordered for later).
    if dx = 'E11.9' and e.visit_type <> 'New patient visit' then lines := lines || jsonb_build_object('code', '83036', 'modifiers', '["QW"]'::jsonb, 'pointers', '[1]'::jsonb); end if;
    if dx in ('I10', 'E03.9') and e.visit_type <> 'New patient visit' then lines := lines || jsonb_build_object('code', '36415', 'modifiers', '[]'::jsonb, 'pointers', '[1]'::jsonb); end if;
  end if;
  -- Medicare's add-on for being the patient's ongoing care for a chronic condition.
  if kind = 'medicare' and not newpt and not preventive and dx in ('I10', 'E11.9', 'E78.5', 'E03.9', 'J45.20') then
    lines := lines || jsonb_build_object('code', 'G2211', 'modifiers', '[]'::jsonb, 'pointers', '[1]'::jsonb);
  end if;
  return jsonb_build_object('pos', case when tele then '10' else '11' end, 'diagnoses', to_jsonb(dxs), 'lines', lines);
end $$;

-- The insurer's answer, the way it would come back: contracted rates, the
-- patient's copay or coinsurance, the rest written off; or a denial.
create or replace function app.demo_adjudicate(p_claim uuid, p_outcome text, p_on timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.claims; py public.payers; pol public.insurance_policies; l public.claim_lines; v_allowed numeric; v_pr numeric; adj jsonb; lines jsonb := '[]'; reason text;
begin
  select * into c from public.claims where id = p_claim;
  select * into py from public.payers where id = c.payer_id;
  select * into pol from public.insurance_policies where id = c.policy_id;
  for l in select * from public.claim_lines where claim_id = c.id order by line_no loop
    if p_outcome like 'denied%' or (p_outcome = 'partial' and l.line_no > 1) then
      reason := case when p_outcome = 'partial' then '96' else split_part(p_outcome, '_', 2) end;
      lines := lines || jsonb_build_object('line_no', l.line_no, 'paid', 0, 'allowed', 0,
                                           'adjustments', jsonb_build_array(jsonb_build_object('group', 'CO', 'reason', reason, 'amount', l.charge)));
      continue;
    end if;
    select r.allowed into v_allowed from public.payer_rates r where r.payer_id = c.payer_id and r.code = l.code;
    v_allowed := least(coalesce(v_allowed, round(l.charge * 0.6, 2)), l.charge);
    v_pr := 0; reason := null;
    if py.kind = 'medicare' and l.code !~ '^G04(38|39)$' then v_pr := round(v_allowed * 0.2, 2); reason := '2';
    elsif py.kind = 'commercial' and l.code ~ '^992' then v_pr := least(coalesce(pol.copay, 0), v_allowed); reason := '3';
    end if;
    adj := '[]';
    if l.charge - v_allowed > 0 then adj := adj || jsonb_build_object('group', 'CO', 'reason', '45', 'amount', l.charge - v_allowed); end if;
    if v_pr > 0 then adj := adj || jsonb_build_object('group', 'PR', 'reason', reason, 'amount', v_pr); end if;
    lines := lines || jsonb_build_object('line_no', l.line_no, 'paid', v_allowed - v_pr, 'allowed', v_allowed, 'adjustments', adj);
  end loop;
  perform app.post_claim(c.id, jsonb_build_object(
    'status_code', case when p_outcome like 'denied%' then '4' else '1' end,
    'payer_claim_number', to_char(p_on, 'YYDDD') || lpad(c.number::text, 7, '0'),
    'adjudicated_at', p_on, 'lines', lines));
end $$;

create or replace function app.seed_clinic_claims(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; today date; r record; cid uuid; coding jsonb; age_days integer; outcome text; i integer := 0; d date; b uuid;
  sub_at timestamptz; has_errors boolean;
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  -- The practice saw its patients before it moved to StatXD; only the ones
  -- booked as new patients are new. (Their old visits aren't in the system.)
  update public.contacts c set prior_visit_on = today - (200 + abs(hashtext(c.id::text)) % 700)
   where c.workspace_id = ws and not exists (select 1 from public.appointments a join public.services s on s.id = a.service_id
                                              where a.contact_id = c.id and s.name = 'New patient visit');
  for r in
    select e.id, e.contact_id, e.provider_id, e.started_at, (e.started_at at time zone w.timezone)::date as dos, pol.id as pol_id, pol.payer_id
      from public.encounters e
      left join lateral (select p.id, p.payer_id from public.insurance_policies p where p.contact_id = e.contact_id and p.active order by p.id limit 1) pol on true
     where e.workspace_id = ws and e.status = 'signed'
     order by e.started_at
  loop
    age_days := today - r.dos;
    -- The last couple of days are still in the coding queue.
    continue when age_days < 2;
    if r.pol_id is null then
      update public.encounters set billing = 'self_pay' where id = r.id;
      continue;
    end if;
    i := i + 1;
    coding := app.demo_coding(r.id);
    insert into public.claims (workspace_id, encounter_id, contact_id, policy_id, payer_id, provider_id, service_date, place_of_service, diagnoses, created_at)
    values (ws, r.id, r.contact_id, r.pol_id, r.payer_id, r.provider_id, r.dos, coding ->> 'pos', app.text_list(coding -> 'diagnoses'), app.local_ts(w, r.dos + 1, 540))
    returning id into cid;
    insert into public.claim_lines (workspace_id, claim_id, line_no, code, modifiers, pointers, units, charge)
    select ws, cid, x.n, x.l ->> 'code', coalesce(app.text_list(x.l -> 'modifiers'), '{}'), coalesce(app.int_list(x.l -> 'pointers'), '{1}'), 1,
           coalesce((select f.charge from public.fee_schedule f where f.workspace_id = ws and f.code = x.l ->> 'code'), 0)
      from jsonb_array_elements(coding -> 'lines') with ordinality as x(l, n);
    update public.encounters set billing = 'claim' where id = r.id;
    perform app.claim_refresh(cid);
    perform app.claim_event(cid, 'created', 'Coded from the note');

    -- Recent claims with problems stay as drafts for someone to fix. Older ones went out long ago.
    select exists (select 1 from public.claims c, jsonb_array_elements(c.issues) x where c.id = cid and x ->> 'level' = 'error') into has_errors;
    continue when has_errors and age_days < 22;

    sub_at := app.local_ts(w, r.dos + 1, 600);
    -- Older claims are settled. The last few weeks hold the work: a denial or
    -- a partial payment here and there, claims out with the insurer, a few to send.
    outcome := case
      when age_days >= 30 then 'paid'
      when age_days >= 8 and i % 9 = 0 then 'denied_' || (array['16', '27', '50', '109'])[1 + (i / 9) % 4]
      when age_days >= 8 and i % 7 = 0 and jsonb_array_length(coding -> 'lines') > 1 then 'partial'
      when age_days >= 8 then 'paid'
      when age_days >= 4 then case when i % 2 = 0 then 'accepted' else 'submitted' end
      when i % 5 = 0 then 'rejected'
      else 'ready' end;
    if outcome = 'ready' then
      update public.claims set status = 'ready' where id = cid;
      perform app.claim_event(cid, 'ready', 'Passed the checks; ready to send');
      continue;
    end if;
    update public.claims set status = 'submitted', submitted_at = sub_at, issues = '[]' where id = cid;
    perform app.claim_event(cid, 'submitted', 'Sent to the clearinghouse');
    continue when outcome = 'submitted';
    if outcome = 'rejected' then
      update public.claims set status = 'rejected', denial = 'Subscriber ID not found' where id = cid;
      perform app.claim_event(cid, 'rejected', 'Rejected before reaching the insurer: subscriber ID not found. Check the member ID on the card and send it again');
      continue;
    end if;
    update public.claims set status = 'accepted' where id = cid;
    perform app.claim_event(cid, 'accepted', 'The clearinghouse accepted it and passed it to the insurer');
    continue when outcome = 'accepted';
    -- Insurers pay ten to eighteen days after a claim goes in, and never later than this week.
    perform app.demo_adjudicate(cid, outcome, least(sub_at + (10 + i % 9) * interval '1 day', app.local_ts(w, today - 1 - i % 3, 600)));
  end loop;

  -- One batch per day claims went out.
  for d in select distinct (c.submitted_at at time zone w.timezone)::date from public.claims c where c.workspace_id = ws and c.submitted_at is not null order by 1 loop
    insert into public.claim_batches (workspace_id, created_at, claim_count, total)
    select ws, min(c.submitted_at), count(*), sum(c.charge) from public.claims c
     where c.workspace_id = ws and (c.submitted_at at time zone w.timezone)::date = d
    returning id into b;
    update public.claims c set batch_id = b where c.workspace_id = ws and (c.submitted_at at time zone w.timezone)::date = d;
  end loop;

  -- The insurers' payments, one per insurer per day.
  insert into public.remittances (workspace_id, payer_id, payer_name, trace, paid_on, amount, claim_count, posted_at)
  select ws, x.payer_id, py.name, 'EFT' || lpad((abs(hashtext(py.name || x.d::text)) % 1000000000)::text, 9, '0'), x.d, sum(x.paid), count(*), x.d + interval '9 hours'
    from (select c.payer_id, c.paid, (c.adjudicated_at at time zone w.timezone)::date as d from public.claims c where c.workspace_id = ws and c.adjudicated_at is not null) x
    join public.payers py on py.id = x.payer_id
   group by x.payer_id, py.name, x.d;

  -- Each claim's history, at the times it happened.
  update public.claim_events ev set at = case ev.kind
      when 'created' then c.created_at
      when 'ready' then c.created_at + interval '20 minutes'
      when 'submitted' then c.submitted_at
      when 'accepted' then c.submitted_at + interval '2 hours'
      when 'rejected' then c.submitted_at + interval '3 hours'
      else coalesce(c.adjudicated_at, ev.at) end
    from public.claims c where ev.claim_id = c.id and c.workspace_id = ws;
  update public.claim_events ev set at = c.adjudicated_at + interval '5 minutes'
    from public.claims c where ev.claim_id = c.id and c.workspace_id = ws and ev.kind = 'patient';

  -- The patients' shares: dated when the insurer paid, and mostly settled if that was a while ago.
  update public.invoices i set issued_on = (c.adjudicated_at at time zone w.timezone)::date + 1, due_on = (c.adjudicated_at at time zone w.timezone)::date + 22,
                               created_at = c.adjudicated_at + interval '1 day'
    from public.claims c where c.patient_invoice_id = i.id and c.workspace_id = ws;
  insert into public.payments (workspace_id, invoice_id, amount, method, received_at)
  select ws, i.id, i.total, 'card', i.created_at + interval '9 days'
    from public.invoices i join public.claims c on c.patient_invoice_id = i.id
   where c.workspace_id = ws and i.issued_on < today - 25 and abs(hashtext(i.id::text)) % 10 < 8;
end $$;

-- For the demo's payments page: the claims one insurer has, with what's
-- needed to write the payment file it would send back. Demo workspaces only.
create or replace function public.demo_remit_claims(p_ws uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; py uuid; result jsonb;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not w.is_demo or not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Sample payment files are only in the demo'; end if;
  select c.payer_id into py from public.claims c
   where c.workspace_id = p_ws and c.status in ('submitted', 'accepted') and c.payer_id is not null
   group by c.payer_id order by count(*) desc limit 1;
  if py is null then raise exception 'No claims are out with an insurer right now. Send some first'; end if;
  select jsonb_build_object(
    'payer', (select jsonb_build_object('name', p.name, 'code', p.payer_code, 'kind', p.kind) from public.payers p where p.id = py),
    'practice', (select jsonb_build_object('legal_name', b.legal_name, 'npi', b.npi) from public.billing_profiles b where b.workspace_id = p_ws),
    'claims', coalesce(jsonb_agg(jsonb_build_object(
      'number', c.number, 'charge', c.charge, 'copay', coalesce(pol.copay, 0),
      'patient', jsonb_build_object('first_name', pt.first_name, 'last_name', pt.last_name, 'member_id', coalesce(pol.member_id, '')),
      'lines', (select jsonb_agg(jsonb_build_object('line_no', l.line_no, 'code', l.code, 'modifiers', to_jsonb(l.modifiers), 'charge', l.charge, 'units', l.units,
                                                    'allowed', (select r.allowed * l.units from public.payer_rates r where r.payer_id = py and r.code = l.code)) order by l.line_no)
                  from public.claim_lines l where l.claim_id = c.id)) order by c.number), '[]'))
    into result
    from public.claims c join public.contacts pt on pt.id = c.contact_id left join public.insurance_policies pol on pol.id = c.policy_id
   where c.workspace_id = p_ws and c.payer_id = py and c.status in ('submitted', 'accepted');
  return result;
end $$;
