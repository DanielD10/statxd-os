-- StatXD OS — a clinic's connections to the outside: claims, eligibility,
-- claim status and insurer payments through a clearinghouse (Stedi);
-- electronic prescribing (DoseSpot); lab orders and results; and video
-- visits (Daily). Each one that carries patient information switches on
-- for real patient data only under a signed business associate agreement.

alter table public.vendor_agreements drop constraint vendor_agreements_vendor_check;
alter table public.vendor_agreements add constraint vendor_agreements_vendor_check check (vendor in ('supabase', 'vercel', 'anthropic', 'twilio', 'paubox', 'stedi', 'dosespot', 'daily'));
insert into public.vendor_agreements (vendor, covers) values ('stedi', 'clearinghouse'), ('dosespot', 'erx'), ('daily', 'video');

-- Whether a clinic may send patient information to a kind of vendor: always for a demo or a clinic not
-- yet holding real patient data; otherwise only under a signed agreement.
create or replace function app.phi_ok(p_ws uuid, p_covers text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select w.industry <> 'clinic' or w.is_demo or not w.phi_enabled or app.baa(p_covers) from public.workspaces w where w.id = p_ws), false)
$$;

/* ═══════════════════════ the clearinghouse ═══════════════════════ */

alter table public.billing_profiles add column clearinghouse text not null default 'file' check (clearinghouse in ('file', 'stedi'));
alter table public.claims add column clearinghouse_ref text not null default '' check (length(clearinghouse_ref) <= 80),
  add column status_checked_at timestamptz,
  add column status_note text not null default '' check (length(status_note) <= 300);
alter table public.remittances add column source_id text unique check (length(source_id) <= 80);

-- Where the morning run left off reading the clearinghouse's inbound payments.
create table app.clearinghouse_poll (id boolean primary key default true check (id), polled_until timestamptz not null, page_token text);

-- The clearinghouse took the claim (or turned it away before it reached the insurer). No answer at all
-- (a timeout) leaves it sent: it may have gone through, so it's checked with the insurer, not sent twice.
create or replace function public.claim_clearinghouse(p_claim uuid, p_ok boolean, p_ref text, p_message text)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.claims;
begin
  select * into c from public.claims where id = p_claim;
  if c.id is null or not app.has_role(c.workspace_id, '{owner,manager,billing}') then raise exception 'Only billing sends claims'; end if;
  if p_ok is null then
    perform app.claim_event(c.id, 'clearinghouse', 'The clearinghouse didn''t answer. It may have gone through: ask the insurer before sending it again. ' || left(coalesce(p_message, ''), 200));
  elsif p_ok then
    update public.claims set clearinghouse_ref = left(coalesce(p_ref, ''), 80) where id = c.id;
    perform app.claim_event(c.id, 'clearinghouse', 'The clearinghouse took it for ' || coalesce((select name from public.payers where id = c.payer_id), 'the insurer') || coalesce('. Reference ' || nullif(p_ref, ''), ''));
  else
    update public.claims set status = 'rejected', denial = left(coalesce(nullif(p_message, ''), 'The clearinghouse turned it away'), 500) where id = c.id and status = 'submitted';
    perform app.claim_event(c.id, 'rejected', 'The clearinghouse turned it away: ' || left(coalesce(p_message, ''), 400));
  end if;
end $$;

-- What the insurer said when asked about a claim (a 277). Accepted and pending say where it is;
-- a rejection sends it back to be fixed. Payments still post from the 835.
create or replace function public.claim_status_note(p_claim uuid, p_category text, p_code text, p_text text, p_payer_claim_number text)
returns text language plpgsql security definer set search_path = '' as $$
declare c public.claims; cat text := upper(coalesce(p_category, '')); words text;
begin
  select * into c from public.claims where id = p_claim;
  if c.id is null or not app.has_role(c.workspace_id, '{owner,manager,billing}') then raise exception 'Only billing works claims'; end if;
  words := case
    when cat in ('A0', 'A1', 'A2') then 'Received and accepted'
    when cat like 'P%' then 'Pending at the insurer'
    when cat = 'F0' then 'Finalized'
    when cat = 'F1' then 'Finalized and paid'
    when cat = 'F2' then 'Finalized and denied'
    when cat in ('F3', 'F3F', 'F3N', 'F4') then 'Finalized, adjusted or forwarded'
    when cat in ('A3', 'A4', 'A6', 'A7', 'A8') then 'Rejected'
    when cat in ('D0', 'E0', 'E1', 'E2', 'E3', 'E4') then 'The insurer couldn''t find it or answer'
    else 'Answered' end;
  update public.claims
     set status_checked_at = now(),
         status_note = left(words || coalesce(': ' || nullif(trim(p_text), ''), ''), 300),
         payer_claim_number = coalesce(nullif(p_payer_claim_number, ''), payer_claim_number),
         status = case when cat in ('A0', 'A1', 'A2') and status = 'submitted' then 'accepted'
                       when cat in ('A3', 'A4', 'A6', 'A7', 'A8') and status in ('submitted', 'accepted') then 'rejected'
                       else status end,
         denial = case when cat in ('A3', 'A4', 'A6', 'A7', 'A8') then left(coalesce(nullif(trim(p_text), ''), 'Rejected by the insurer'), 500) else denial end
   where id = c.id;
  perform app.claim_event(c.id, 'status', left(words || ' (' || cat || coalesce('/' || nullif(p_code, ''), '') || ')' || coalesce(': ' || nullif(trim(p_text), ''), ''), 400));
  return words;
end $$;

-- Posting an insurer's payment file, shared by billing's upload and the clearinghouse run.
create or replace function app.remit_post_core(p_ws uuid, p_remit jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.remittances; cl jsonb; c public.claims; posted integer := 0; unmatched jsonb := '[]'; py uuid;
begin
  if nullif(p_remit ->> 'source_id', '') is not null and exists (select 1 from public.remittances where source_id = p_remit ->> 'source_id') then
    return jsonb_build_object('duplicate', true, 'posted', 0, 'unmatched', '[]'::jsonb, 'payer', p_remit ->> 'payer_name');
  end if;
  select id into py from public.payers where workspace_id = p_ws and (payer_code = coalesce(nullif(p_remit ->> 'payer_code', ''), '#') or name = p_remit ->> 'payer_name') limit 1;
  insert into public.remittances (workspace_id, payer_id, payer_name, trace, paid_on, amount, file, source_id)
  values (p_ws, py, coalesce((select p.name from public.payers p where p.id = py), p_remit ->> 'payer_name', ''), coalesce(p_remit ->> 'trace', ''), nullif(p_remit ->> 'paid_on', '')::date,
          coalesce(nullif(p_remit ->> 'amount', '')::numeric, 0), coalesce(p_remit ->> 'file', ''), nullif(p_remit ->> 'source_id', ''))
  returning * into r;
  for cl in select * from jsonb_array_elements(coalesce(p_remit -> 'claims', '[]')) loop
    select * into c from public.claims where workspace_id = p_ws and number::text = cl ->> 'claim_number'
       and status in ('submitted', 'accepted', 'appealed', 'denied', 'partial') order by created_at desc limit 1;
    if c.id is null then
      unmatched := unmatched || jsonb_build_object('claim_number', cl ->> 'claim_number', 'paid', cl ->> 'paid');
      continue;
    end if;
    perform app.post_claim(c.id, cl || jsonb_build_object('adjudicated_at', coalesce(p_remit ->> 'paid_on', now()::text)));
    perform app.claim_event(c.id, 'remit', 'Posted from ' || coalesce(nullif(r.payer_name, ''), 'the insurer') || '''s payment ' || coalesce(p_remit ->> 'trace', ''));
    posted := posted + 1;
  end loop;
  update public.remittances set claim_count = posted where id = r.id;
  return jsonb_build_object('id', r.id, 'posted', posted, 'unmatched', unmatched, 'payer', r.payer_name);
end $$;

create or replace function public.remit_post(p_ws uuid, p_remit jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Only billing posts payments'; end if;
  return app.remit_post_core(p_ws, p_remit);
end $$;

-- The clearinghouse run: an inbound payment file, sent to the practice whose NPI it's paid to.
create or replace function public.remit_post_routed(p_key text, p_npi text, p_tin text, p_remit jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ws uuid; v_tin text := regexp_replace(coalesce(p_tin, ''), '\D', '', 'g');
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;
  select b.workspace_id into ws from public.billing_profiles b join public.workspaces w on w.id = b.workspace_id
   where b.clearinghouse = 'stedi' and not w.is_demo
     and ((p_npi <> '' and b.npi = p_npi) or (v_tin <> '' and regexp_replace(coalesce(b.tin, ''), '\D', '', 'g') = v_tin))
   order by (b.npi = p_npi) desc limit 1;
  if ws is null then return jsonb_build_object('unrouted', true); end if;
  return app.remit_post_core(ws, p_remit) || jsonb_build_object('workspace_id', ws);
end $$;

create or replace function public.clearinghouse_poll_state(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_build_object('polled_until', polled_until, 'page_token', page_token) from app.clearinghouse_poll),
                  jsonb_build_object('polled_until', now() - interval '3 days', 'page_token', null));
end $$;

create or replace function public.clearinghouse_poll_save(p_key text, p_until timestamptz, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.cron_ok(p_key) then raise exception 'Not allowed'; end if;
  insert into app.clearinghouse_poll (id, polled_until, page_token) values (true, p_until, p_token)
  on conflict (id) do update set polled_until = excluded.polled_until, page_token = excluded.page_token;
end $$;

/* ═══════════════════════ electronic prescribing ═══════════════════════ */

-- DoseSpot: the practice is a clinic in DoseSpot and each prescriber a user there. The clinic key
-- is sealed by the app before it's stored, like bank numbers.
create table public.erx_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  clinic_id text not null check (clinic_id ~ '^[0-9]{1,12}$'),
  clinic_key_sealed text not null,
  updated_at timestamptz not null default now()
);
alter table public.staff add column dosespot_user_id text check (dosespot_user_id ~ '^[0-9]{1,12}$');
alter table public.contacts add column dosespot_patient_id text check (dosespot_patient_id ~ '^[0-9]{1,12}$');
alter table public.erx_settings enable row level security;
create policy erx_settings_read on public.erx_settings for select to authenticated using (app.has_role(workspace_id, '{owner}'));
revoke insert, update, delete on public.erx_settings from anon, authenticated;

create or replace function public.erx_connect(p_ws uuid, p_clinic text, p_sealed_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner connects e-prescribing'; end if;
  if (select industry from public.workspaces where id = p_ws) <> 'clinic' then raise exception 'E-prescribing is for clinics'; end if;
  insert into public.erx_settings (workspace_id, clinic_id, clinic_key_sealed) values (p_ws, p_clinic, p_sealed_key)
  on conflict (workspace_id) do update set clinic_id = excluded.clinic_id, clinic_key_sealed = excluded.clinic_key_sealed, updated_at = now();
end $$;

-- What the server needs to open DoseSpot for one prescriber and patient; logged like a chart opening.
create or replace function public.erx_open(p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts; s public.erx_settings; me public.staff; r public.member_role;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null then raise exception 'Not found'; end if;
  r := app.role_in(c.workspace_id);
  if r is null or r not in ('owner', 'provider') then raise exception 'Only providers prescribe'; end if;
  if not app.phi_ok(c.workspace_id, 'erx') then raise exception 'E-prescribing waits on StatXD''s signed agreement with DoseSpot'; end if;
  select * into s from public.erx_settings where workspace_id = c.workspace_id;
  if s.workspace_id is null then raise exception 'E-prescribing isn''t connected. The owner adds the practice''s DoseSpot clinic in Settings'; end if;
  -- The prescriber is the person signed in, through their team record.
  select * into me from public.staff st where st.workspace_id = c.workspace_id and st.user_id = auth.uid() limit 1;
  if me.dosespot_user_id is null then raise exception 'Your DoseSpot prescriber number isn''t on your team record yet'; end if;
  perform app.chart_log(c.workspace_id, c.id, '{erx}');
  return jsonb_build_object('clinic_id', s.clinic_id, 'clinic_key_sealed', s.clinic_key_sealed, 'user_id', me.dosespot_user_id,
    'patient', jsonb_build_object('id', c.dosespot_patient_id, 'first_name', c.first_name, 'last_name', c.last_name, 'dob', c.dob, 'sex', c.sex,
                                  'phone', c.phone, 'address', c.address, 'city', c.city, 'state', c.state, 'zip', c.zip));
end $$;

/* ═══════════════════════ labs ═══════════════════════ */

create table public.lab_orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  encounter_id uuid references public.encounters (id) on delete set null,
  provider_id uuid references public.staff (id) on delete set null,
  lab text not null default 'In-house' check (length(lab) between 1 and 60),
  -- [{code, name}] — LOINC or the lab's own codes.
  tests jsonb not null check (jsonb_typeof(tests) = 'array' and jsonb_array_length(tests) between 1 and 40),
  diagnoses text[] not null default '{}',
  priority text not null default 'routine' check (priority in ('routine', 'stat')),
  fasting boolean not null default false,
  status text not null default 'ordered' check (status in ('ordered', 'collected', 'sent', 'resulted', 'reviewed', 'cancelled')),
  accession text not null default '' check (length(accession) <= 40),
  notes text not null default '' check (length(notes) <= 1000),
  ordered_at timestamptz not null default now(),
  collected_at timestamptz,
  resulted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid,
  review_note text not null default '' check (length(review_note) <= 1000)
);
create trigger number_lab before insert on public.lab_orders for each row execute function app.number_row();
create index on public.lab_orders (workspace_id, status, ordered_at desc);

create table public.lab_results (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id uuid not null references public.lab_orders (id) on delete cascade,
  code text not null default '' check (length(code) <= 40),
  name text not null check (length(name) between 1 and 120),
  value text not null default '' check (length(value) <= 200),
  units text not null default '' check (length(units) <= 40),
  ref_range text not null default '' check (length(ref_range) <= 60),
  -- H/L high or low, HH/LL critical, A abnormal, N or blank normal.
  flag text not null default '' check (flag in ('', 'N', 'H', 'L', 'HH', 'LL', 'A')),
  final boolean not null default true,
  observed_at timestamptz,
  note text not null default '' check (length(note) <= 500)
);
create index on public.lab_results (order_id);

alter table public.lab_orders enable row level security;
alter table public.lab_results enable row level security;
-- The front desk tracks where an order is; only the owner and providers read results.
create policy lab_orders_read on public.lab_orders for select to authenticated using (app.has_role(workspace_id, '{owner,provider,front_desk}'));
create policy lab_results_read on public.lab_results for select to authenticated using (app.has_role(workspace_id, '{owner,provider}'));
revoke insert, update, delete on public.lab_orders, public.lab_results from anon, authenticated;
create trigger audit after insert or update or delete on public.lab_orders for each row execute function app.audit();
create trigger audit after insert or update or delete on public.lab_results for each row execute function app.audit();

create or replace function public.lab_order(p_contact uuid, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.contacts; v_id uuid; prov uuid;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null or not app.has_role(c.workspace_id, '{owner,provider}') then raise exception 'Only providers order labs'; end if;
  if jsonb_typeof(p_data -> 'tests') <> 'array' or jsonb_array_length(p_data -> 'tests') = 0 then raise exception 'Pick at least one test'; end if;
  prov := coalesce((select st.id from public.staff st where st.id = nullif(p_data ->> 'provider_id', '')::uuid and st.workspace_id = c.workspace_id),
                   (select st.id from public.staff st where st.workspace_id = c.workspace_id and st.user_id = auth.uid() limit 1));
  insert into public.lab_orders (workspace_id, contact_id, encounter_id, provider_id, lab, tests, diagnoses, priority, fasting, notes)
  values (c.workspace_id, c.id, nullif(p_data ->> 'encounter_id', '')::uuid, prov, coalesce(nullif(trim(p_data ->> 'lab'), ''), 'In-house'),
          (select jsonb_agg(jsonb_build_object('code', left(coalesce(t ->> 'code', ''), 40), 'name', left(t ->> 'name', 120))) from jsonb_array_elements(p_data -> 'tests') t where coalesce(t ->> 'name', '') <> ''),
          coalesce(array(select upper(trim(x)) from jsonb_array_elements_text(coalesce(p_data -> 'diagnoses', '[]')) x where trim(x) <> ''), '{}'),
          case when p_data ->> 'priority' = 'stat' then 'stat' else 'routine' end, coalesce((p_data ->> 'fasting')::boolean, false), left(coalesce(p_data ->> 'notes', ''), 1000))
  returning id into v_id;
  return v_id;
end $$;

-- Collected, sent, cancelled: the order moves along. The front desk may mark a specimen collected or sent.
create or replace function public.lab_step(p_order uuid, p_step text, p_accession text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.lab_orders;
begin
  select * into o from public.lab_orders where id = p_order;
  if o.id is null or not app.has_role(o.workspace_id, '{owner,provider,front_desk}') then raise exception 'Not allowed'; end if;
  if p_step = 'collected' and o.status = 'ordered' then
    update public.lab_orders set status = 'collected', collected_at = now(), accession = coalesce(nullif(trim(p_accession), ''), accession) where id = o.id;
  elsif p_step = 'sent' and o.status in ('ordered', 'collected') then
    update public.lab_orders set status = 'sent', collected_at = coalesce(collected_at, now()), accession = coalesce(nullif(trim(p_accession), ''), accession) where id = o.id;
  elsif p_step = 'cancelled' and o.status in ('ordered', 'collected', 'sent') then
    update public.lab_orders set status = 'cancelled' where id = o.id;
  else
    raise exception 'That order can''t go to that step now';
  end if;
end $$;

-- Results, typed in or read from the lab's HL7 file. Adding results marks the order resulted.
create or replace function public.lab_results_add(p_order uuid, p_results jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare o public.lab_orders; r jsonb; n integer := 0;
begin
  select * into o from public.lab_orders where id = p_order;
  if o.id is null or not app.has_role(o.workspace_id, '{owner,provider}') then raise exception 'Only providers enter results'; end if;
  if o.status = 'cancelled' then raise exception 'That order was cancelled'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]')) loop
    continue when coalesce(trim(r ->> 'name'), '') = '';
    insert into public.lab_results (workspace_id, order_id, code, name, value, units, ref_range, flag, final, observed_at, note)
    values (o.workspace_id, o.id, left(coalesce(r ->> 'code', ''), 40), left(trim(r ->> 'name'), 120), left(coalesce(r ->> 'value', ''), 200), left(coalesce(r ->> 'units', ''), 40),
            left(coalesce(r ->> 'ref_range', ''), 60), case when upper(coalesce(r ->> 'flag', '')) in ('', 'N', 'H', 'L', 'HH', 'LL', 'A') then upper(coalesce(r ->> 'flag', '')) else 'A' end,
            coalesce((r ->> 'final')::boolean, true), coalesce(nullif(r ->> 'observed_at', '')::timestamptz, now()), left(coalesce(r ->> 'note', ''), 500));
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'No results in it'; end if;
  update public.lab_orders set status = case when status = 'reviewed' then 'reviewed' else 'resulted' end, resulted_at = now(), collected_at = coalesce(collected_at, now()) where id = o.id;
  return n;
end $$;

create or replace function public.lab_review(p_order uuid, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.lab_orders;
begin
  select * into o from public.lab_orders where id = p_order;
  if o.id is null or not app.has_role(o.workspace_id, '{owner,provider}') then raise exception 'Only providers review results'; end if;
  if o.status <> 'resulted' then raise exception 'Only results waiting on review can be signed off'; end if;
  update public.lab_orders set status = 'reviewed', reviewed_at = now(), reviewed_by = auth.uid(), review_note = left(coalesce(p_note, ''), 1000) where id = o.id;
end $$;

-- A lab file's order number is StatXD's; this finds the order it belongs to.
create or replace function public.lab_find(p_ws uuid, p_number integer)
returns uuid language sql stable security definer set search_path = '' as $$
  select o.id from public.lab_orders o where o.workspace_id = p_ws and o.number = p_number and app.has_role(p_ws, '{owner,provider}')
$$;

-- A patient's labs, read through here so every look is logged with the chart's.
create or replace function public.labs_for(p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts; r public.member_role; clinical boolean;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null then raise exception 'Not found'; end if;
  r := app.role_in(c.workspace_id);
  if r is null or r not in ('owner', 'provider', 'front_desk') then raise exception 'Your role can''t see labs'; end if;
  clinical := r in ('owner', 'provider');
  perform app.chart_log(c.workspace_id, c.id, case when clinical then '{labs,lab_results}'::text[] else '{labs}'::text[] end);
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', o.id, 'number', o.number, 'lab', o.lab, 'tests', o.tests, 'diagnoses', o.diagnoses, 'priority', o.priority, 'fasting', o.fasting,
      'status', o.status, 'accession', o.accession, 'notes', o.notes, 'ordered_at', o.ordered_at, 'collected_at', o.collected_at,
      'resulted_at', o.resulted_at, 'reviewed_at', o.reviewed_at, 'review_note', case when clinical then o.review_note end,
      'provider', (select s.name from public.staff s where s.id = o.provider_id),
      'results', case when clinical then coalesce((select jsonb_agg(to_jsonb(x) - 'workspace_id' order by x.name) from public.lab_results x where x.order_id = o.id), '[]') end)
    order by o.ordered_at desc) from public.lab_orders o where o.contact_id = c.id), '[]');
end $$;

-- What the clearinghouse needs to ask an insurer about a patient's coverage. Logged like a chart look.
create or replace function public.eligibility_ask(p_policy uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare p public.insurance_policies; c public.contacts;
begin
  select * into p from public.insurance_policies where id = p_policy;
  if p.id is null then raise exception 'Not found'; end if;
  select * into c from public.contacts where id = p.contact_id;
  if not app.has_role(c.workspace_id, '{owner,provider,front_desk,billing}') then raise exception 'Your role can''t do that'; end if;
  perform app.chart_log(c.workspace_id, c.id, '{eligibility}');
  return jsonb_build_object(
    'contact_id', c.id, 'active', p.active, 'payer', p.payer, 'member_id', p.member_id, 'relationship', p.relationship,
    'subscriber_name', p.subscriber_name, 'subscriber_dob', p.subscriber_dob,
    'payer_code', (select y.payer_code from public.payers y where y.id = p.payer_id),
    'payer_name', coalesce((select y.name from public.payers y where y.id = p.payer_id), p.payer),
    'patient', jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'dob', c.dob),
    'practice', (select jsonb_build_object('name', b.legal_name, 'npi', b.npi) from public.billing_profiles b where b.workspace_id = c.workspace_id));
end $$;
revoke all on function public.eligibility_ask(uuid) from public, anon;
grant execute on function public.eligibility_ask(uuid) to authenticated;

-- The requisition that goes with the specimen: who, what, why, and who pays. Logged like a chart look.
create or replace function public.lab_requisition(p_order uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.lab_orders; c public.contacts;
begin
  select * into o from public.lab_orders where id = p_order;
  if o.id is null or not app.has_role(o.workspace_id, '{owner,provider,front_desk}') then raise exception 'Not found'; end if;
  select * into c from public.contacts where id = o.contact_id;
  perform app.chart_log(o.workspace_id, c.id, '{labs,requisition}');
  return jsonb_build_object(
    'order', to_jsonb(o) - 'workspace_id' - 'review_note',
    'patient', jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'dob', c.dob, 'sex', c.sex, 'phone', c.phone,
                                  'address', c.address, 'city', c.city, 'state', c.state, 'zip', c.zip),
    'insurance', (select jsonb_build_object('payer', p.payer, 'member_id', p.member_id, 'group_no', p.group_no, 'relationship', p.relationship, 'subscriber_name', p.subscriber_name)
                    from public.insurance_policies p where p.contact_id = c.id and p.active order by p.id limit 1),
    'provider', (select jsonb_build_object('name', s.name, 'npi', s.npi) from public.staff s where s.id = o.provider_id),
    'practice', (select jsonb_build_object('name', coalesce(nullif(b.legal_name, ''), w.name), 'npi', b.npi, 'address', b.address, 'city', b.city, 'state', b.state,
                                           'zip', b.zip, 'phone', coalesce(b.phone, w.phone))
                   from public.workspaces w left join public.billing_profiles b on b.workspace_id = w.id where w.id = o.workspace_id));
end $$;

-- What's waiting on the providers: results to read, abnormal first.
create or replace function public.labs_to_review(p_ws uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,provider}') then return '[]'; end if;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), 'view', 'lab_queue', null, null);
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'contact_id', o.contact_id,
      'patient', (select c.first_name || ' ' || c.last_name from public.contacts c where c.id = o.contact_id),
      'tests', o.tests, 'resulted_at', o.resulted_at,
      'abnormal', (select count(*) from public.lab_results x where x.order_id = o.id and x.flag not in ('', 'N')),
      'critical', (select count(*) from public.lab_results x where x.order_id = o.id and x.flag in ('HH', 'LL')))
    order by (select count(*) from public.lab_results x where x.order_id = o.id and x.flag in ('HH', 'LL')) desc, o.resulted_at)
    from public.lab_orders o where o.workspace_id = p_ws and o.status = 'resulted'), '[]');
end $$;

-- The demo clinic's connections: claims go straight to the clearinghouse (simulated), and its labs on an
-- ordinary morning: a critical potassium and a high cholesterol waiting on a provider, a normal blood
-- count already signed off, an A1c out at Quest, and a urine sample just taken.
create or replace function app.seed_clinic_connect(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c uuid[]; prov uuid; o uuid;
begin
  update public.billing_profiles set clearinghouse = 'stedi', receiver_id = 'STEDI', receiver_name = 'Stedi' where workspace_id = ws;
  c := array(select id from public.contacts where workspace_id = ws and not archived and dob is not null order by created_at limit 5);
  prov := (select id from public.staff where workspace_id = ws and active and title ilike '%MD%' order by name limit 1);
  if prov is null then prov := (select id from public.staff where workspace_id = ws and active order by name limit 1); end if;
  if cardinality(c) < 5 then return; end if;

  insert into public.lab_orders (workspace_id, contact_id, provider_id, lab, tests, diagnoses, fasting, status, accession, ordered_at, collected_at, resulted_at)
  values (ws, c[1], prov, 'Quest Diagnostics', '[{"code":"24323-8","name":"Comprehensive metabolic panel"},{"code":"57698-3","name":"Lipid panel"}]', '{I10,E78.5}', true,
          'resulted', 'QD48213307', now() - interval '3 days', now() - interval '3 days', now() - interval '5 hours') returning id into o;
  insert into public.lab_results (workspace_id, order_id, code, name, value, units, ref_range, flag, observed_at) values
    (ws, o, '2345-7', 'Glucose', '118', 'mg/dL', '65-99', 'H', now() - interval '3 days'),
    (ws, o, '2823-3', 'Potassium', '4.4', 'mmol/L', '3.5-5.3', '', now() - interval '3 days'),
    (ws, o, '2160-0', 'Creatinine', '0.92', 'mg/dL', '0.60-1.29', '', now() - interval '3 days'),
    (ws, o, '2093-3', 'Cholesterol, total', '232', 'mg/dL', '<200', 'H', now() - interval '3 days'),
    (ws, o, '13457-7', 'LDL cholesterol', '151', 'mg/dL', '<100', 'H', now() - interval '3 days'),
    (ws, o, '2085-9', 'HDL cholesterol', '44', 'mg/dL', '>39', '', now() - interval '3 days');

  insert into public.lab_orders (workspace_id, contact_id, provider_id, lab, tests, diagnoses, priority, status, accession, ordered_at, collected_at, resulted_at)
  values (ws, c[2], prov, 'LabCorp', '[{"code":"51990-0","name":"Basic metabolic panel"}]', '{N18.3}', 'stat', 'resulted', 'LC77120554',
          now() - interval '1 day', now() - interval '1 day', now() - interval '2 hours') returning id into o;
  insert into public.lab_results (workspace_id, order_id, code, name, value, units, ref_range, flag, observed_at) values
    (ws, o, '2823-3', 'Potassium', '6.4', 'mmol/L', '3.5-5.3', 'HH', now() - interval '1 day'),
    (ws, o, '2951-2', 'Sodium', '138', 'mmol/L', '135-146', '', now() - interval '1 day'),
    (ws, o, '2160-0', 'Creatinine', '1.84', 'mg/dL', '0.60-1.29', 'H', now() - interval '1 day');

  insert into public.lab_orders (workspace_id, contact_id, provider_id, lab, tests, status, ordered_at, collected_at, resulted_at, reviewed_at, review_note)
  values (ws, c[3], prov, 'In-house', '[{"code":"58410-2","name":"Complete blood count"}]', 'reviewed', now() - interval '9 days', now() - interval '9 days',
          now() - interval '8 days', now() - interval '8 days', 'Normal. Told the patient by phone.') returning id into o;
  insert into public.lab_results (workspace_id, order_id, code, name, value, units, ref_range, flag, observed_at) values
    (ws, o, '6690-2', 'White blood cells', '6.8', 'K/uL', '3.8-10.8', '', now() - interval '9 days'),
    (ws, o, '718-7', 'Hemoglobin', '13.9', 'g/dL', '13.2-17.1', '', now() - interval '9 days'),
    (ws, o, '777-3', 'Platelets', '248', 'K/uL', '140-400', '', now() - interval '9 days');

  insert into public.lab_orders (workspace_id, contact_id, provider_id, lab, tests, diagnoses, status, accession, ordered_at, collected_at)
  values (ws, c[4], prov, 'Quest Diagnostics', '[{"code":"4548-4","name":"Hemoglobin A1c"}]', '{E11.9}', 'sent', 'QD48219980', now() - interval '1 day', now() - interval '1 day');
  insert into public.lab_orders (workspace_id, contact_id, provider_id, lab, tests, diagnoses, status, ordered_at, collected_at)
  values (ws, c[5], prov, 'In-house', '[{"code":"24356-8","name":"Urinalysis"}]', '{N39.0}', 'collected', now() - interval '40 minutes', now() - interval '30 minutes');
end $$;

/* ═══════════════════════ video visits ═══════════════════════ */

alter table public.appointments add column video boolean not null default false,
  add column video_room text check (video_room ~ '^[A-Za-z0-9_-]{6,60}$'),
  add column video_token text unique check (video_token ~ '^[A-Za-z0-9_-]{24}$');

-- The patient's link to their video visit, made once per visit.
create or replace function public.video_link(p_appt uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare a public.appointments;
begin
  select * into a from public.appointments where id = p_appt;
  if a.id is null or not app.is_member(a.workspace_id) then raise exception 'Not allowed'; end if;
  if not a.video then raise exception 'That isn''t a video visit'; end if;
  if a.video_token is null then
    update public.appointments set video_token = app.new_token() where id = a.id returning video_token into a.video_token;
  end if;
  return a.video_token;
end $$;

create or replace function public.video_room_set(p_appt uuid, p_room text)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.appointments;
begin
  select * into a from public.appointments where id = p_appt;
  if a.id is null or not app.is_member(a.workspace_id) then raise exception 'Not allowed'; end if;
  if not app.phi_ok(a.workspace_id, 'video') then raise exception 'Video visits wait on StatXD''s signed agreement with its video service'; end if;
  update public.appointments set video_room = p_room where id = a.id and video_room is null;
end $$;

-- What the patient's visit page shows, and the room it opens. The room opens 15 minutes ahead and closes an hour after.
create or replace function public.video_view(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.appointments; w public.workspaces; c public.contacts;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then return null; end if;
  select * into a from public.appointments where video_token = p_token;
  if a.id is null then return null; end if;
  select * into w from public.workspaces where id = a.workspace_id;
  select * into c from public.contacts where id = a.contact_id;
  return jsonb_build_object(
    'business', jsonb_build_object('name', w.name, 'phone', w.phone, 'timezone', w.timezone, 'demo', w.is_demo),
    'first_name', c.first_name, 'starts_at', a.starts_at, 'ends_at', a.ends_at, 'status', a.status,
    'with', (select s.name from public.staff s where s.id = a.staff_id),
    'room', case when a.status in ('booked', 'checked_in', 'in_progress') and now() between a.starts_at - interval '15 minutes' and a.ends_at + interval '1 hour' then a.video_room end,
    'open', a.status in ('booked', 'checked_in', 'in_progress') and now() between a.starts_at - interval '15 minutes' and a.ends_at + interval '1 hour');
end $$;

-- The reminder texts for a video visit carry the patient's way in.
create or replace function app.video_text() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a public.appointments; es boolean;
begin
  if new.appointment_id is null or new.kind not in ('reminder', 'soon') or new.link_token is not null then return new; end if;
  select * into a from public.appointments where id = new.appointment_id;
  if a.id is null or not a.video then return new; end if;
  if a.video_token is null then
    update public.appointments set video_token = app.new_token() where id = a.id returning video_token into a.video_token;
  end if;
  select c.lang = 'es' into es from public.contacts c where c.id = new.contact_id;
  new.link_token := 'visit:' || a.video_token;
  new.body := new.body || case when es then ' Es por video: entre aquí desde 15 minutos antes: {link}' else ' It''s a video visit: join here from 15 minutes before: {link}' end;
  return new;
end $$;
create trigger video_text before insert on public.outbox for each row execute function app.video_text();

-- On the patient's own page: the link into each upcoming video visit, behind the same gate as the page.
create or replace function public.portal_videos(p_token text, p_session text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g jsonb; cid uuid;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not (g ? 'contact') then return '{}'::jsonb; end if;
  cid := (g ->> 'contact')::uuid;
  update public.appointments set video_token = app.new_token()
   where contact_id = cid and video and video_token is null and status in ('booked', 'checked_in', 'in_progress') and ends_at > now();
  return coalesce((select jsonb_object_agg(a.id, a.video_token) from public.appointments a
                    where a.contact_id = cid and a.video and a.status in ('booked', 'checked_in', 'in_progress') and a.ends_at + interval '1 hour' > now()), '{}'::jsonb);
end $$;
grant execute on function public.portal_videos(text, text) to anon, authenticated;

-- Telehealth visits in the demo clinic are video visits.
update public.appointments a set video = true
  from public.workspaces w where w.id = a.workspace_id and w.industry = 'clinic' and (a.title ilike '%telehealth%' or exists (select 1 from public.services s where s.id = a.service_id and s.name ilike '%telehealth%'));
create or replace function app.video_flag() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.title ilike '%telehealth%' or new.title ilike '%video%'
      or exists (select 1 from public.services s where s.id = new.service_id and (s.name ilike '%telehealth%' or s.name ilike '%video%'))) then
    new.video := true;
  end if;
  return new;
end $$;
create trigger video_flag before insert on public.appointments for each row execute function app.video_flag();

grant execute on function public.video_view(text) to anon, authenticated;
grant execute on function public.remit_post_routed(text, text, text, jsonb), public.clearinghouse_poll_state(text), public.clearinghouse_poll_save(text, timestamptz, text) to anon, authenticated;
revoke all on function public.claim_clearinghouse(uuid, boolean, text, text), public.claim_status_note(uuid, text, text, text, text), public.erx_connect(uuid, text, text),
  public.erx_open(uuid), public.lab_order(uuid, jsonb), public.lab_step(uuid, text, text), public.lab_results_add(uuid, jsonb), public.lab_review(uuid, text),
  public.lab_find(uuid, integer), public.labs_for(uuid), public.labs_to_review(uuid), public.lab_requisition(uuid), public.video_link(uuid), public.video_room_set(uuid, text) from public, anon;
grant execute on function public.claim_clearinghouse(uuid, boolean, text, text), public.claim_status_note(uuid, text, text, text, text), public.erx_connect(uuid, text, text),
  public.erx_open(uuid), public.lab_order(uuid, jsonb), public.lab_step(uuid, text, text), public.lab_results_add(uuid, jsonb), public.lab_review(uuid, text),
  public.lab_find(uuid, integer), public.labs_for(uuid), public.labs_to_review(uuid), public.lab_requisition(uuid), public.video_link(uuid), public.video_room_set(uuid, text) to authenticated;
