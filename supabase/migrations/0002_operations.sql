-- StatXD OS — operations: inventory moves, and the four industries on top of the core.

/* ═══════════════════════ inventory ═══════════════════════ */

-- Takes stock off the shelf. Lot-tracked items are drawn first-expiring-first,
-- and expired lots are never handed out: a dose past its date can't be given.
create or replace function app.take_stock(p_item uuid, p_qty numeric, p_reason text, p_ref_type text, p_ref_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare it public.items; remaining numeric := p_qty; l record; take numeric;
begin
  select * into it from public.items where id = p_item;
  if it.id is null then raise exception 'No such item'; end if;
  if p_qty <= 0 then raise exception 'Quantity must be more than zero'; end if;
  if not it.track_lots then
    insert into public.stock_moves (workspace_id, item_id, qty, reason, ref_type, ref_id)
    values (it.workspace_id, p_item, -p_qty, p_reason, p_ref_type, p_ref_id);
    return;
  end if;
  for l in
    select * from public.stock_lots
     where item_id = p_item and qty > 0 and (expires_on is null or expires_on >= current_date)
     order by expires_on nulls last, received_at
     for update
  loop
    exit when remaining <= 0;
    take := least(l.qty, remaining);
    insert into public.stock_moves (workspace_id, item_id, lot_id, qty, reason, ref_type, ref_id)
    values (it.workspace_id, p_item, l.id, -take, p_reason, p_ref_type, p_ref_id);
    remaining := remaining - take;
  end loop;
  if remaining > 0 then
    raise exception 'Not enough unexpired % on hand (short %)', it.name, remaining;
  end if;
end $$;

create or replace function public.receive_stock(p_item uuid, p_qty numeric, p_lot text default '', p_expires date default null, p_cost numeric default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare it public.items; v_lot uuid;
begin
  select * into it from public.items where id = p_item;
  if it.id is null or not app.is_member(it.workspace_id) then raise exception 'Not allowed'; end if;
  if p_qty <= 0 then raise exception 'Quantity must be more than zero'; end if;
  if it.track_lots then
    if coalesce(p_lot, '') = '' then raise exception '% is tracked by lot: enter the lot number', it.name; end if;
    insert into public.stock_lots (workspace_id, item_id, lot, expires_on) values (it.workspace_id, p_item, p_lot, p_expires) returning id into v_lot;
  end if;
  insert into public.stock_moves (workspace_id, item_id, lot_id, qty, reason, note)
  values (it.workspace_id, p_item, v_lot, p_qty, 'receive', coalesce(nullif(p_lot, ''), ''));
  if p_cost is not null then update public.items set cost = p_cost where id = p_item; end if;
  return v_lot;
end $$;

-- Using, wasting or counting: one function, so every change is a move with a reason.
create or replace function public.change_stock(p_item uuid, p_reason text, p_qty numeric, p_note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare it public.items; diff numeric;
begin
  select * into it from public.items where id = p_item;
  if it.id is null or not app.is_member(it.workspace_id) then raise exception 'Not allowed'; end if;
  if p_reason in ('use', 'waste') then
    perform app.take_stock(p_item, p_qty, p_reason, null, null);
  elsif p_reason = 'count' then
    if it.track_lots then raise exception 'Count lot-tracked items lot by lot'; end if;
    diff := p_qty - it.on_hand;
    if diff <> 0 then
      insert into public.stock_moves (workspace_id, item_id, qty, reason, note) values (it.workspace_id, p_item, diff, 'count', p_note);
    end if;
  else
    raise exception 'Unknown reason %', p_reason;
  end if;
end $$;

-- Everything below its reorder point becomes a draft purchase order, one per supplier.
create or replace function public.draft_reorders(p_ws uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare s record; po uuid; n integer := 0;
begin
  if not app.has_role(p_ws, '{owner,manager,staff,front_desk,provider}') then raise exception 'Not allowed'; end if;
  for s in
    select distinct i.supplier_id from public.items i
     where i.workspace_id = p_ws and i.active and i.on_hand <= i.reorder_point and i.reorder_qty > 0
       and not exists (
         select 1 from public.purchase_order_lines l join public.purchase_orders p on p.id = l.po_id
          where l.item_id = i.id and p.status in ('draft', 'sent'))
  loop
    insert into public.purchase_orders (workspace_id, supplier_id, notes) values (p_ws, s.supplier_id, 'Drafted from low stock') returning id into po;
    insert into public.purchase_order_lines (workspace_id, po_id, item_id, qty, unit_cost)
    select p_ws, po, i.id, greatest(i.reorder_qty, i.reorder_point * 2 - i.on_hand), i.cost
      from public.items i
     where i.workspace_id = p_ws and i.active and i.on_hand <= i.reorder_point and i.reorder_qty > 0
       and i.supplier_id is not distinct from s.supplier_id
       and not exists (
         select 1 from public.purchase_order_lines l join public.purchase_orders p on p.id = l.po_id
          where l.item_id = i.id and p.status in ('draft', 'sent') and p.id <> po);
    update public.purchase_orders set total = (select coalesce(sum(qty * unit_cost), 0) from public.purchase_order_lines where po_id = po) where id = po;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.receive_po(p_po uuid, p_lots jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare p public.purchase_orders; l record; lot jsonb;
begin
  select * into p from public.purchase_orders where id = p_po for update;
  if p.id is null or not app.is_member(p.workspace_id) then raise exception 'Not allowed'; end if;
  if p.status = 'received' then raise exception 'Already received'; end if;
  for l in select pl.*, i.track_lots from public.purchase_order_lines pl join public.items i on i.id = pl.item_id where pl.po_id = p_po loop
    lot := p_lots -> l.id::text;
    perform public.receive_stock(
      l.item_id, l.qty - l.received_qty,
      case when l.track_lots then coalesce(lot ->> 'lot', 'PO-' || p.number) else '' end,
      nullif(lot ->> 'expires', '')::date,
      l.unit_cost);
    update public.purchase_order_lines set received_qty = qty where id = l.id;
  end loop;
  update public.purchase_orders set status = 'received', received_at = now() where id = p_po;
end $$;

/* ═══════════════════════ schedule to billing ═══════════════════════ */

-- Finishing an appointment bills it: one tap from the chair or the exam room to an invoice.
create or replace function public.complete_appointment(p_appt uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare a public.appointments; inv uuid; svc public.services;
begin
  select * into a from public.appointments where id = p_appt for update;
  if a.id is null or not app.is_member(a.workspace_id) then raise exception 'Not allowed'; end if;
  if a.invoice_id is not null then return a.invoice_id; end if;
  select * into svc from public.services where id = a.service_id;
  insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, due_on)
  values (a.workspace_id, 'invoice', a.contact_id, 'open', 0, current_date) returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price)
  values (a.workspace_id, inv, 'service', coalesce(svc.name, nullif(a.title, ''), 'Visit'), 1, a.price);
  update public.appointments set status = 'completed', invoice_id = inv where id = p_appt;
  return inv;
end $$;

/* ═══════════════════════ clinics: the chart ═══════════════════════ */

create table public.insurance_policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  payer text not null,
  member_id text not null default '',
  group_no text not null default '',
  relationship text not null default 'self',
  active boolean not null default true
);

create table public.encounters (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  appointment_id uuid references public.appointments (id) on delete set null,
  provider_id uuid references public.staff (id) on delete set null,
  visit_type text not null default 'Visit',
  reason text not null default '',
  status text not null default 'open' check (status in ('open', 'signed')),
  started_at timestamptz not null default now(),
  signed_at timestamptz,
  signed_by uuid
);

create table public.clinical_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  encounter_id uuid not null unique references public.encounters (id) on delete cascade,
  subjective text not null default '',
  objective text not null default '',
  assessment text not null default '',
  plan text not null default '',
  codes jsonb not null default '[]',
  instructions text not null default '',
  status text not null default 'draft' check (status in ('draft', 'signed')),
  addenda jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

create table public.vitals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  encounter_id uuid references public.encounters (id) on delete set null,
  taken_at timestamptz not null default now(),
  temp_f numeric(4, 1),
  hr integer,
  bp_sys integer,
  bp_dia integer,
  spo2 integer,
  weight_lb numeric(5, 1)
);

create table public.problems (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  icd10 text not null default '',
  description text not null,
  status text not null default 'active' check (status in ('active', 'resolved')),
  noted_on date not null default current_date
);

create table public.medications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  name text not null,
  dose text not null default '',
  frequency text not null default '',
  status text not null default 'active' check (status in ('active', 'stopped')),
  started_on date not null default current_date
);

create table public.allergies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  substance text not null,
  reaction text not null default '',
  severity text not null default 'moderate' check (severity in ('mild', 'moderate', 'severe'))
);

create table public.immunizations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  item_id uuid references public.items (id) on delete set null,
  lot_id uuid references public.stock_lots (id) on delete set null,
  vaccine text not null,
  lot text not null default '',
  expires_on date,
  site text not null default '',
  given_at timestamptz not null default now(),
  given_by uuid
);

create table public.refill_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  medication text not null,
  pharmacy text not null default '',
  question text not null default '',
  status text not null default 'with_nurse' check (status in ('with_nurse', 'approved', 'denied')),
  source text not null default 'phone',
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- No one reads or writes a chart table directly. Every read and write goes
-- through the two functions below, which check the role and log the access.
do $$
declare t text;
begin
  foreach t in array array['insurance_policies', 'encounters', 'clinical_notes', 'vitals', 'problems', 'medications', 'allergies', 'immunizations', 'refill_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;

-- A signed note is locked. Corrections are addenda, with who and when.
create or replace function app.lock_signed_note() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'signed' and (
       new.subjective is distinct from old.subjective or new.objective is distinct from old.objective
    or new.assessment is distinct from old.assessment or new.plan is distinct from old.plan
    or new.codes is distinct from old.codes or new.status <> 'signed') then
    raise exception 'This note is signed. Add an addendum instead.';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger lock_signed_note before update on public.clinical_notes for each row execute function app.lock_signed_note();

create or replace function app.chart_log(ws uuid, contact uuid, sections text[])
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed)
  values (ws, auth.uid(), 'view', 'chart', contact::text, sections)
$$;

-- The chart, as much of it as your role may see. Every call is logged.
create or replace function public.get_chart(p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts; r public.member_role; clinical boolean; result jsonb;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null then raise exception 'Not found'; end if;
  r := app.role_in(c.workspace_id);
  if r is null or r not in ('owner', 'provider', 'front_desk', 'billing') then
    raise exception 'Your role can''t open charts';
  end if;
  clinical := r in ('owner', 'provider');
  result := jsonb_build_object(
    'patient', to_jsonb(c),
    'role', r,
    'insurance', coalesce((select jsonb_agg(to_jsonb(i) order by i.active desc) from public.insurance_policies i where i.contact_id = p_contact), '[]'),
    'refills', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from public.refill_requests x where x.contact_id = p_contact), '[]'),
    'encounters', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'visit_type', e.visit_type, 'reason', case when clinical then e.reason else '' end, 'status', e.status,
        'started_at', e.started_at, 'signed_at', e.signed_at,
        'provider', (select s.name from public.staff s where s.id = e.provider_id),
        'codes', (select n.codes from public.clinical_notes n where n.encounter_id = e.id),
        'note', case when clinical then (select to_jsonb(n) from public.clinical_notes n where n.encounter_id = e.id) end
      ) order by e.started_at desc)
      from public.encounters e where e.contact_id = p_contact), '[]'));
  if clinical then
    result := result || jsonb_build_object(
      'allergies', coalesce((select jsonb_agg(to_jsonb(a)) from public.allergies a where a.contact_id = p_contact), '[]'),
      'medications', coalesce((select jsonb_agg(to_jsonb(m) order by m.status, m.name) from public.medications m where m.contact_id = p_contact), '[]'),
      'problems', coalesce((select jsonb_agg(to_jsonb(p) order by p.status, p.noted_on desc) from public.problems p where p.contact_id = p_contact), '[]'),
      'vitals', coalesce((select jsonb_agg(to_jsonb(v) order by v.taken_at desc) from (select * from public.vitals v where v.contact_id = p_contact order by v.taken_at desc limit 8) v), '[]'),
      'immunizations', coalesce((select jsonb_agg(to_jsonb(i) order by i.given_at desc) from public.immunizations i where i.contact_id = p_contact), '[]'));
  end if;
  perform app.chart_log(c.workspace_id, p_contact,
    case when clinical then '{demographics,insurance,refills,encounters,notes,allergies,medications,problems,vitals,immunizations}'::text[]
         else '{demographics,insurance,refills,encounters}'::text[] end);
  return result;
end $$;

-- Writing to a chart. Clinical entries need a provider or the owner; the
-- front desk can file insurance and take refill requests, nothing more.
create or replace function public.chart_action(p_contact uuid, p_kind text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.contacts; r public.member_role; ws uuid; me uuid := auth.uid(); new_id uuid;
  e public.encounters; n public.clinical_notes; it public.items; lot public.stock_lots; staff_id uuid;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null then raise exception 'Not found'; end if;
  ws := c.workspace_id;
  r := app.role_in(ws);
  if r is null then raise exception 'Not allowed'; end if;
  if p_kind in ('insurance', 'refill_request', 'eligibility') then
    if r not in ('owner', 'provider', 'front_desk', 'billing') then raise exception 'Your role can''t do that'; end if;
  elsif r not in ('owner', 'provider') then
    raise exception 'Only providers can write clinical entries';
  end if;
  select s.id into staff_id from public.staff s where s.workspace_id = ws and s.user_id = me limit 1;

  case p_kind
    when 'insurance' then
      -- The insurer can come from the practice's payer list (billing) or be typed in.
      insert into public.insurance_policies (workspace_id, contact_id, payer, payer_id, member_id, group_no, relationship, subscriber_name, copay, coinsurance, deductible)
      select ws, p_contact, coalesce((select py.name from public.payers py where py.id = nullif(p_data ->> 'payer_id', '')::uuid and py.workspace_id = ws), p_data ->> 'payer'),
             (select py.id from public.payers py where py.id = nullif(p_data ->> 'payer_id', '')::uuid and py.workspace_id = ws),
             coalesce(p_data ->> 'member_id', ''), coalesce(p_data ->> 'group_no', ''), coalesce(nullif(p_data ->> 'relationship', ''), 'self'),
             coalesce(p_data ->> 'subscriber_name', ''), coalesce(nullif(p_data ->> 'copay', '')::numeric, 0),
             coalesce(nullif(p_data ->> 'coinsurance', '')::numeric, 0), coalesce(nullif(p_data ->> 'deductible', '')::numeric, 0)
      returning insurance_policies.id into new_id;
      update public.insurance_policies set active = false
       where contact_id = p_contact and id <> new_id and active and coalesce(nullif(p_data ->> 'replace', ''), 'true') = 'true';
    when 'eligibility' then
      -- What the insurer said when the front desk checked: covered or not, and what the patient pays.
      update public.insurance_policies set
        eligibility = case when p_data ->> 'status' in ('active', 'inactive') then p_data ->> 'status' else 'unknown' end,
        copay = coalesce(nullif(p_data ->> 'copay', '')::numeric, copay),
        coinsurance = coalesce(nullif(p_data ->> 'coinsurance', '')::numeric, coinsurance),
        deductible = coalesce(nullif(p_data ->> 'deductible', '')::numeric, deductible),
        deductible_met = coalesce(nullif(p_data ->> 'deductible_met', '')::numeric, deductible_met),
        eligibility_note = coalesce(p_data ->> 'note', eligibility_note),
        checked_at = now(), checked_by = me
       where insurance_policies.id = (p_data ->> 'policy_id')::uuid and contact_id = p_contact
      returning insurance_policies.id into new_id;
      if new_id is null then raise exception 'No such insurance on this chart'; end if;
    when 'refill_request' then
      insert into public.refill_requests (workspace_id, contact_id, medication, pharmacy, question, source)
      values (ws, p_contact, p_data ->> 'medication', coalesce(p_data ->> 'pharmacy', ''), coalesce(p_data ->> 'question', ''), coalesce(p_data ->> 'source', 'phone'))
      returning refill_requests.id into new_id;
    when 'refill_decide' then
      update public.refill_requests set status = p_data ->> 'status', decided_at = now()
       where refill_requests.id = (p_data ->> 'id')::uuid and contact_id = p_contact and (p_data ->> 'status') in ('approved', 'denied')
      returning refill_requests.id into new_id;
    when 'allergy' then
      insert into public.allergies (workspace_id, contact_id, substance, reaction, severity)
      values (ws, p_contact, p_data ->> 'substance', coalesce(p_data ->> 'reaction', ''), coalesce(p_data ->> 'severity', 'moderate')) returning allergies.id into new_id;
    when 'medication' then
      insert into public.medications (workspace_id, contact_id, name, dose, frequency)
      values (ws, p_contact, p_data ->> 'name', coalesce(p_data ->> 'dose', ''), coalesce(p_data ->> 'frequency', '')) returning medications.id into new_id;
    when 'medication_stop' then
      update public.medications set status = 'stopped' where medications.id = (p_data ->> 'id')::uuid and contact_id = p_contact returning medications.id into new_id;
    when 'problem' then
      insert into public.problems (workspace_id, contact_id, icd10, description)
      values (ws, p_contact, coalesce(p_data ->> 'icd10', ''), p_data ->> 'description') returning problems.id into new_id;
    when 'vitals' then
      insert into public.vitals (workspace_id, contact_id, encounter_id, temp_f, hr, bp_sys, bp_dia, spo2, weight_lb)
      values (ws, p_contact, nullif(p_data ->> 'encounter_id', '')::uuid, nullif(p_data ->> 'temp_f', '')::numeric, nullif(p_data ->> 'hr', '')::int,
              nullif(p_data ->> 'bp_sys', '')::int, nullif(p_data ->> 'bp_dia', '')::int, nullif(p_data ->> 'spo2', '')::int, nullif(p_data ->> 'weight_lb', '')::numeric)
      returning vitals.id into new_id;
    when 'encounter' then
      insert into public.encounters (workspace_id, contact_id, appointment_id, provider_id, visit_type, reason)
      values (ws, p_contact, nullif(p_data ->> 'appointment_id', '')::uuid, coalesce(nullif(p_data ->> 'provider_id', '')::uuid, staff_id),
              coalesce(p_data ->> 'visit_type', 'Visit'), coalesce(p_data ->> 'reason', ''))
      returning encounters.id into new_id;
      insert into public.clinical_notes (workspace_id, encounter_id) values (ws, new_id);
    when 'note_save', 'note_sign' then
      select * into e from public.encounters where encounters.id = (p_data ->> 'encounter_id')::uuid and contact_id = p_contact;
      if e.id is null then raise exception 'No such visit'; end if;
      update public.clinical_notes set
        subjective = coalesce(p_data ->> 'subjective', subjective),
        objective = coalesce(p_data ->> 'objective', objective),
        assessment = coalesce(p_data ->> 'assessment', assessment),
        plan = coalesce(p_data ->> 'plan', plan),
        codes = coalesce(p_data -> 'codes', codes),
        instructions = coalesce(p_data ->> 'instructions', instructions),
        status = case when p_kind = 'note_sign' then 'signed' else status end,
        -- The provider put the scribe's draft in the form (0031): saving it is when it reaches the chart.
        scribe_drafted = scribe_drafted or coalesce(p_data ->> 'scribe_session', '') <> ''
      where encounter_id = e.id returning * into n;
      if coalesce(p_data ->> 'scribe_session', '') <> '' then
        update public.scribe_sessions set status = 'used', updated_at = now()
         where scribe_sessions.id = (p_data ->> 'scribe_session')::uuid and scribe_sessions.encounter_id = e.id and scribe_sessions.status = 'ready';
      end if;
      if p_kind = 'note_sign' then
        if coalesce(n.assessment, '') = '' or coalesce(n.plan, '') = '' then raise exception 'A note needs an assessment and a plan before it''s signed'; end if;
        update public.encounters set status = 'signed', signed_at = now(), signed_by = me where encounters.id = e.id;
      end if;
      new_id := n.id;
    when 'addendum' then
      update public.clinical_notes set addenda = addenda || jsonb_build_array(jsonb_build_object('text', p_data ->> 'text', 'by', me, 'at', now()))
       where encounter_id = (p_data ->> 'encounter_id')::uuid and status = 'signed' returning clinical_notes.id into new_id;
      if new_id is null then raise exception 'Addenda go on signed notes'; end if;
    when 'immunization' then
      -- The dose comes out of inventory: the lot is checked, decremented and recorded on the chart in one step.
      select * into it from public.items where items.id = (p_data ->> 'item_id')::uuid and workspace_id = ws;
      if it.id is null then raise exception 'No such vaccine in inventory'; end if;
      perform app.take_stock(it.id, 1, 'use', 'immunization', p_contact);
      select l.* into lot from public.stock_moves m join public.stock_lots l on l.id = m.lot_id
       where m.item_id = it.id and m.ref_type = 'immunization' and m.ref_id = p_contact order by m.created_at desc limit 1;
      insert into public.immunizations (workspace_id, contact_id, item_id, lot_id, vaccine, lot, expires_on, site, given_by)
      values (ws, p_contact, it.id, lot.id, it.name, coalesce(lot.lot, ''), lot.expires_on, coalesce(p_data ->> 'site', ''), me)
      returning immunizations.id into new_id;
    else
      raise exception 'Unknown chart action %', p_kind;
  end case;
  return jsonb_build_object('id', new_id);
end $$;

/* ═══════════════════════ restaurants and coffee ═══════════════════════ */

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  category text not null default '',
  price numeric(10, 2) not null default 0 check (price >= 0),
  station text not null default 'kitchen' check (station in ('kitchen', 'bar', 'counter')),
  active boolean not null default true
);

-- What a dish is made of. Selling the dish takes the ingredients off the shelf.
create table public.recipe_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  menu_item_id uuid not null references public.menu_items (id) on delete cascade,
  item_id uuid not null references public.items (id) on delete cascade,
  qty numeric(10, 3) not null check (qty > 0)
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  contact_id uuid references public.contacts (id) on delete set null,
  customer_name text not null default '',
  channel text not null default 'counter' check (channel in ('counter', 'online', 'phone', 'aide')),
  status text not null default 'new' check (status in ('new', 'preparing', 'ready', 'completed', 'cancelled')),
  placed_at timestamptz not null default now(),
  ready_at timestamptz,
  subtotal numeric(10, 2) not null default 0,
  tax numeric(10, 2) not null default 0,
  total numeric(10, 2) not null default 0,
  paid boolean not null default false,
  stock_applied boolean not null default false,
  notes text not null default ''
);
create index on public.orders (workspace_id, placed_at desc);

create table public.order_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  menu_item_id uuid references public.menu_items (id) on delete set null,
  name text not null,
  qty integer not null default 1 check (qty > 0),
  unit_price numeric(10, 2) not null default 0,
  notes text not null default ''
);

create trigger number_order before insert on public.orders for each row execute function app.number_row();

create or replace function app.order_lines_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o uuid := coalesce(new.order_id, old.order_id); sub numeric; rate numeric;
begin
  select coalesce(sum(qty * unit_price), 0) into sub from public.order_lines where order_id = o;
  select w.tax_rate into rate from public.orders x join public.workspaces w on w.id = x.workspace_id where x.id = o;
  update public.orders set subtotal = round(sub, 2), tax = round(sub * rate, 2), total = round(sub * (1 + rate), 2) where id = o;
  return null;
end $$;
create trigger order_lines_total after insert or update or delete on public.order_lines for each row execute function app.order_lines_changed();

-- When the kitchen finishes an order, the recipes come off the shelf. Once.
create or replace function app.order_done() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if new.status in ('ready', 'completed') and old.status not in ('ready', 'completed') and new.ready_at is null then
    new.ready_at := now();
  end if;
  if new.status = 'completed' and not old.stock_applied then
    for r in
      select rl.item_id, sum(rl.qty * ol.qty) as qty
        from public.order_lines ol join public.recipe_lines rl on rl.menu_item_id = ol.menu_item_id
       where ol.order_id = new.id group by rl.item_id
    loop
      insert into public.stock_moves (workspace_id, item_id, qty, reason, ref_type, ref_id)
      values (new.workspace_id, r.item_id, -r.qty, 'sale', 'order', new.id);
    end loop;
    new.stock_applied := true;
  end if;
  return new;
end $$;
create trigger order_done before update on public.orders for each row execute function app.order_done();

/* ═══════════════════════ contractors ═══════════════════════ */

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  contact_id uuid references public.contacts (id) on delete set null,
  title text not null,
  address text not null default '',
  kind text not null default '',
  stage text not null default 'lead' check (stage in ('lead', 'estimating', 'scheduled', 'in_progress', 'punch_list', 'complete', 'lost')),
  value numeric(12, 2) not null default 0,
  starts_on date,
  ends_on date,
  crew uuid[] not null default '{}',
  notes text not null default '',
  created_at timestamptz not null default now()
);
create trigger number_job before insert on public.jobs for each row execute function app.number_row();
alter table public.invoices add constraint invoices_job_fk foreign key (job_id) references public.jobs (id) on delete set null;

-- Materials go from the shelf to a job, so every job shows what it really cost.
create or replace function public.issue_to_job(p_job uuid, p_item uuid, p_qty numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare j public.jobs;
begin
  select * into j from public.jobs where id = p_job;
  if j.id is null or not app.is_member(j.workspace_id) then raise exception 'Not allowed'; end if;
  if not exists (select 1 from public.items where id = p_item and workspace_id = j.workspace_id) then raise exception 'No such item'; end if;
  perform app.take_stock(p_item, p_qty, 'job', 'job', p_job);
end $$;

-- An accepted estimate becomes the invoice, line for line.
create or replace function public.invoice_from_estimate(p_estimate uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare est public.invoices;
begin
  select * into est from public.invoices where id = p_estimate and kind = 'estimate';
  if est.id is null or not app.has_role(est.workspace_id, '{owner,manager,billing,front_desk}') then raise exception 'Not allowed'; end if;
  if est.status = 'accepted' then raise exception 'Already invoiced'; end if;
  return app.estimate_to_invoice(p_estimate);
end $$;

create or replace function app.estimate_to_invoice(p_estimate uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare est public.invoices; inv uuid;
begin
  select * into est from public.invoices where id = p_estimate and kind = 'estimate';
  insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, due_on, notes)
  values (est.workspace_id, 'invoice', est.contact_id, est.job_id, 'open', est.tax_rate, current_date + 30, 'From estimate #' || est.number)
  returning id into inv;
  insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable)
  select workspace_id, inv, kind, description, qty, unit_price, taxable from public.invoice_lines where invoice_id = p_estimate;
  update public.invoices set status = 'accepted' where id = p_estimate;
  return inv;
end $$;

/* ═══════════════════════ salons, massage and gyms ═══════════════════════ */

create table public.membership_plans (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  price numeric(10, 2) not null check (price >= 0),
  period text not null default 'month' check (period in ('month', 'year', 'pack')),
  visits integer check (visits is null or visits > 0),
  active boolean not null default true
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  plan_id uuid not null references public.membership_plans (id) on delete restrict,
  status text not null default 'active' check (status in ('active', 'paused', 'cancelled')),
  started_on date not null default current_date,
  renews_on date,
  visits_left integer
);

create table public.check_ins (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  membership_id uuid references public.memberships (id) on delete set null,
  at timestamptz not null default now(),
  by_user uuid default auth.uid()
);

-- The front desk scans or searches; this decides whether they're in.
create or replace function public.check_in(p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts; m record; today date;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null or not app.is_member(c.workspace_id) then raise exception 'Not allowed'; end if;
  -- "Today" is the gym's today, not the server's.
  select (now() at time zone w.timezone)::date into today from public.workspaces w where w.id = c.workspace_id;
  select ms.*, p.name as plan, p.period into m
    from public.memberships ms join public.membership_plans p on p.id = ms.plan_id
   where ms.contact_id = p_contact and ms.status = 'active'
   order by (ms.renews_on is null or ms.renews_on >= today) desc, ms.started_on desc limit 1;
  if m.id is null then
    return jsonb_build_object('ok', false, 'reason', 'No active membership. Sell a plan or a drop-in.');
  end if;
  if m.renews_on is not null and m.renews_on < today then
    return jsonb_build_object('ok', false, 'reason', 'Membership lapsed on ' || to_char(m.renews_on, 'Mon DD') || '. Renew to check in.');
  end if;
  if m.visits_left is not null and m.visits_left <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'No visits left on the ' || m.plan || '.');
  end if;
  if exists (select 1 from public.check_ins where contact_id = p_contact and at > now() - interval '2 hours') then
    return jsonb_build_object('ok', false, 'reason', 'Already checked in within the last two hours.');
  end if;
  if m.visits_left is not null then update public.memberships set visits_left = visits_left - 1 where id = m.id; end if;
  insert into public.check_ins (workspace_id, contact_id, membership_id) values (c.workspace_id, p_contact, m.id);
  return jsonb_build_object('ok', true, 'plan', m.plan, 'visits_left', case when m.visits_left is null then null else m.visits_left - 1 end);
end $$;

do $$
declare t text;
begin
  foreach t in array array['menu_items', 'recipe_lines', 'orders', 'order_lines', 'jobs', 'membership_plans', 'memberships', 'check_ins'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(workspace_id))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.is_member(workspace_id))', t || '_add', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.is_member(workspace_id)) with check (app.is_member(workspace_id))', t || '_edit', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_role(workspace_id, ''{owner,manager}''))', t || '_delete', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;

grant execute on all functions in schema app to authenticated;
