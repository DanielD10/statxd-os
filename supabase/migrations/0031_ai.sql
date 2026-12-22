/* ═══════════════════════ AI at work ═══════════════════════
   The scribe's speech vendor (Deepgram, which signs its own agreement before real patients' voices go
   to it), the checks behind "Out of the ordinary" on Today, the scribe itself, and AIDE's second look
   at a claim with the appeal letter it drafts. Out of the ordinary compares money in (down or up),
   no-shows, write-offs, denied claims, voided bills and stock thrown out against the weeks before, so
   the owner hears about a change before it shows up in the month's numbers.
*/

alter table public.vendor_agreements drop constraint vendor_agreements_vendor_check;
alter table public.vendor_agreements add constraint vendor_agreements_vendor_check check (vendor in ('supabase', 'vercel', 'anthropic', 'twilio', 'paubox', 'stedi', 'dosespot', 'daily', 'deepgram'));
insert into public.vendor_agreements (vendor, covers) values ('deepgram', 'speech') on conflict do nothing;

-- Each check compares the latest stretch with the same length of time, averaged over the eight before
-- it. A finding needs both a real change and enough to matter, so a quiet week isn't an alarm.
create or replace function public.anomalies(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workspaces; out jsonb := '[]'; now_v numeric; was numeric; n integer; m integer; t0 timestamptz := now();
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then return '[]'::jsonb; end if;
  select * into w from public.workspaces where id = p_ws;
  if not found then return '[]'::jsonb; end if;

  -- Money in: this week against a usual week.
  select coalesce(sum(amount) filter (where received_at > t0 - interval '7 days'), 0),
         coalesce(sum(amount) filter (where received_at <= t0 - interval '7 days'), 0) / 8
    into now_v, was
    from public.payments where workspace_id = p_ws and method not in ('write_off', 'gift_card') and received_at > t0 - interval '63 days';
  if was >= 500 and now_v < was * 0.6 then
    out := out || jsonb_build_object('kind', 'money_down', 'title', 'Money in is down this week',
      'detail', app.money_text(now_v) || ' came in over the last seven days, against about ' || app.money_text(was) || ' in a usual week.', 'link', 'money');
  elsif was >= 500 and now_v > was * 2 then
    out := out || jsonb_build_object('kind', 'money_up', 'title', 'Money in is up this week',
      'detail', app.money_text(now_v) || ' came in over the last seven days, against about ' || app.money_text(was) || ' in a usual week.', 'link', 'money');
  end if;

  -- No-shows: the last two weeks against the rate before.
  select count(*) filter (where status = 'no_show' and starts_at > t0 - interval '14 days'), count(*) filter (where starts_at > t0 - interval '14 days')
    into n, m from public.appointments where workspace_id = p_ws and starts_at > t0 - interval '126 days' and starts_at < t0;
  select coalesce(count(*) filter (where status = 'no_show')::numeric / nullif(count(*), 0), 0) into was
    from public.appointments where workspace_id = p_ws and starts_at > t0 - interval '126 days' and starts_at <= t0 - interval '14 days';
  if n >= 4 and m > 0 and n::numeric / m > greatest(was * 2, 0.08) then
    out := out || jsonb_build_object('kind', 'no_shows', 'title', 'More people are missing appointments',
      'detail', n || ' of ' || m || ' booked in the last two weeks didn''t come, ' || round(100.0 * n / m) || '%, against '
                || case when round(100 * was) = 0 then 'almost none' else 'about ' || round(100 * was) || '%' end || ' before.', 'link', 'schedule');
  end if;

  -- Write-offs: the last month against a usual month.
  select coalesce(sum(amount) filter (where received_at > t0 - interval '30 days'), 0), coalesce(sum(amount) filter (where received_at <= t0 - interval '30 days'), 0) / 3
    into now_v, was from public.payments where workspace_id = p_ws and method = 'write_off' and received_at > t0 - interval '120 days';
  if now_v >= 200 and now_v > was * 2 then
    out := out || jsonb_build_object('kind', 'write_offs', 'title', 'More is being written off',
      'detail', app.money_text(now_v) || ' written off in the last 30 days, against about ' || app.money_text(was) || ' in a usual month.', 'link', 'collections');
  end if;

  -- Denied claims, at a clinic.
  if w.industry = 'clinic' then
    select count(*) filter (where status = 'denied' and adjudicated_at > t0 - interval '30 days'), count(*) filter (where adjudicated_at > t0 - interval '30 days')
      into n, m from public.claims where workspace_id = p_ws and adjudicated_at > t0 - interval '120 days';
    select coalesce(count(*) filter (where status = 'denied')::numeric / nullif(count(*), 0), 0) into was
      from public.claims where workspace_id = p_ws and adjudicated_at > t0 - interval '120 days' and adjudicated_at <= t0 - interval '30 days';
    if n >= 3 and m > 0 and n::numeric / m > greatest(was * 1.5, 0.05) then
      out := out || jsonb_build_object('kind', 'denials', 'title', 'More claims are being denied',
        'detail', n || ' of ' || m || ' claims decided in the last 30 days were denied, ' || round(100.0 * n / m) || '%, against '
                  || case when round(100 * was) = 0 then 'almost none' else 'about ' || round(100 * was) || '%' end || ' before.', 'link', 'claims');
    end if;
  end if;

  -- Bills voided: a handful in a week is worth knowing about.
  select count(distinct i.id) into n
    from public.audit_log a join public.invoices i on i.id::text = a.row_id
   where a.workspace_id = p_ws and a.table_name = 'invoices' and a.action = 'update' and 'status' = any (a.changed) and a.at > t0 - interval '7 days'
     and i.workspace_id = p_ws and i.status = 'void' and i.total > 0;
  if n >= 3 then
    out := out || jsonb_build_object('kind', 'voids', 'title', n || ' bills were voided this week', 'detail', 'Voids take money off the books. Make sure each one was meant.', 'link', 'billing');
  end if;

  -- Stock thrown out: the last month at cost, against a usual month.
  select coalesce(sum(-sm.qty * coalesce(it.cost, 0)) filter (where sm.created_at > t0 - interval '30 days'), 0),
         coalesce(sum(-sm.qty * coalesce(it.cost, 0)) filter (where sm.created_at <= t0 - interval '30 days'), 0) / 3
    into now_v, was
    from public.stock_moves sm join public.items it on it.id = sm.item_id
   where sm.workspace_id = p_ws and sm.reason = 'waste' and sm.created_at > t0 - interval '120 days';
  if now_v >= 100 and now_v > was * 2 then
    out := out || jsonb_build_object('kind', 'waste', 'title', 'More stock is going to waste',
      'detail', app.money_text(now_v) || ' thrown out at cost in the last 30 days, against about ' || app.money_text(was) || ' in a usual month.', 'link', 'inventory');
  end if;

  return out;
end $$;
revoke all on function public.anomalies(uuid) from public, anon;
grant execute on function public.anomalies(uuid) to authenticated;

/* ═══════════════════════ the scribe ═══════════════════════
   The visit is recorded in short parts. Each part is turned into text as it arrives, and only the text
   is kept: the audio never is. When the visit ends, AIDE drafts the note from the transcript, and the
   provider picks which parts of the draft go into the note, reads it over and signs it. Signing deletes
   the transcript; the signed note is the record. Like the rest of the chart, these tables are reached only
   through the functions below, which check the role and log each look.
*/

alter table public.clinical_notes add column scribe_drafted boolean not null default false;

create table public.scribe_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  encounter_id uuid not null references public.encounters (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  started_by uuid default auth.uid(),
  status text not null default 'recording' check (status in ('recording', 'ready', 'used', 'discarded')),
  -- The demo's scripted visit, for trying the scribe without a microphone.
  sample boolean not null default false,
  -- The provider confirmed the patient agreed to being recorded.
  consented boolean not null default false,
  draft jsonb,
  drafted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.scribe_sessions (encounter_id, created_at desc);
create index on public.scribe_sessions (status, updated_at) where status in ('recording', 'ready', 'used');

create table public.scribe_parts (
  session_id uuid not null references public.scribe_sessions (id) on delete cascade,
  seq integer not null check (seq between 0 and 99),
  body text not null check (length(body) <= 60000),
  seconds integer not null default 0 check (seconds between 0 and 3600),
  created_at timestamptz not null default now(),
  primary key (session_id, seq)
);

alter table public.scribe_sessions enable row level security;
alter table public.scribe_parts enable row level security;
revoke all on public.scribe_sessions, public.scribe_parts from anon, authenticated;
create trigger audit after insert or update or delete on public.scribe_sessions for each row execute function app.audit();

-- Transcripts nobody finished with don't linger: three days after the last word, they're gone.
create or replace function app.scribe_tidy(p_ws uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.scribe_parts p using public.scribe_sessions s
   where p.session_id = s.id and s.status in ('recording', 'ready', 'used') and s.updated_at < now() - interval '3 days' and (p_ws is null or s.workspace_id = p_ws);
  update public.scribe_sessions set status = case when status = 'used' then 'used' else 'discarded' end, draft = null, updated_at = now()
   where status in ('recording', 'ready', 'used') and (draft is not null or status <> 'used')
     and updated_at < now() - interval '3 days' and (p_ws is null or workspace_id = p_ws);
end $$;

-- A provider of the session's workspace, or nobody.
create or replace function app.scribe_session(p_session uuid) returns public.scribe_sessions
language plpgsql stable security definer set search_path = '' as $$
declare s public.scribe_sessions;
begin
  select * into s from public.scribe_sessions where id = p_session;
  if s.id is null or not app.has_role(s.workspace_id, '{owner,provider}') then raise exception 'Not found'; end if;
  return s;
end $$;

create or replace function public.scribe_start(p_encounter uuid, p_sample boolean default false, p_consent boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare e public.encounters; v_id uuid;
begin
  select * into e from public.encounters where id = p_encounter;
  if e.id is null or not app.has_role(e.workspace_id, '{owner,provider}') then raise exception 'Only providers record visits'; end if;
  if e.status <> 'open' then raise exception 'This visit''s note is already signed'; end if;
  if coalesce(p_sample, false) and not (select w.is_demo from public.workspaces w where w.id = e.workspace_id) then raise exception 'Sample visits are for the demo'; end if;
  if not coalesce(p_sample, false) and not coalesce(p_consent, false) then raise exception 'Confirm the patient agreed to being recorded'; end if;
  perform app.scribe_tidy(e.workspace_id);
  -- One recording per visit at a time: a new one replaces the last.
  delete from public.scribe_parts p using public.scribe_sessions s where p.session_id = s.id and s.encounter_id = e.id and s.status in ('recording', 'ready', 'used');
  update public.scribe_sessions set status = case when status = 'used' then 'used' else 'discarded' end, draft = null, updated_at = now()
   where encounter_id = e.id and status in ('recording', 'ready', 'used');
  insert into public.scribe_sessions (workspace_id, encounter_id, contact_id, sample, consented)
  values (e.workspace_id, e.id, e.contact_id, coalesce(p_sample, false), coalesce(p_consent, false)) returning id into v_id;
  return v_id;
end $$;

-- One part of the recording, as text. Parts can arrive out of order or twice; the number keeps them straight.
create or replace function public.scribe_part(p_session uuid, p_seq integer, p_body text, p_seconds integer)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.scribe_sessions := app.scribe_session(p_session);
begin
  if s.status <> 'recording' then raise exception 'This recording has ended. Start a new one.'; end if;
  if s.created_at < now() - interval '4 hours' then raise exception 'This recording is too old to add to. Start a new one.'; end if;
  insert into public.scribe_parts (session_id, seq, body, seconds)
  values (s.id, p_seq, left(coalesce(p_body, ''), 60000), greatest(0, least(coalesce(p_seconds, 0), 3600)))
  on conflict (session_id, seq) do update set body = excluded.body, seconds = excluded.seconds;
  update public.scribe_sessions set updated_at = now() where id = s.id;
end $$;

-- What the chart shows for an open visit: the latest recording, its transcript and its draft. Logged.
create or replace function public.scribe_view(p_encounter uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e public.encounters; s public.scribe_sessions;
begin
  select * into e from public.encounters where id = p_encounter;
  if e.id is null or e.status <> 'open' or not app.has_role(e.workspace_id, '{owner,provider}') then return null; end if;
  select * into s from public.scribe_sessions where encounter_id = e.id and status in ('recording', 'ready', 'used') order by created_at desc limit 1;
  if s.id is null then return null; end if;
  perform app.chart_log(e.workspace_id, e.contact_id, '{scribe}');
  return jsonb_build_object('id', s.id, 'status', s.status, 'sample', s.sample, 'draft', s.draft, 'drafted_at', s.drafted_at, 'created_at', s.created_at,
    'parts', (select count(*) from public.scribe_parts p where p.session_id = s.id),
    'seconds', (select coalesce(sum(p.seconds), 0) from public.scribe_parts p where p.session_id = s.id),
    'transcript', (select coalesce(string_agg(p.body, E'\n\n' order by p.seq), '') from public.scribe_parts p where p.session_id = s.id));
end $$;

-- Everything AIDE needs to draft the note: the transcript and the chart facts that keep it from contradicting them. Logged.
create or replace function public.scribe_context(p_session uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.scribe_sessions := app.scribe_session(p_session); e public.encounters; c public.contacts; n public.clinical_notes;
begin
  select * into e from public.encounters where id = s.encounter_id;
  select * into c from public.contacts where id = s.contact_id;
  select * into n from public.clinical_notes where encounter_id = e.id;
  perform app.chart_log(s.workspace_id, s.contact_id, '{scribe,note,allergies,medications,vitals}');
  return jsonb_build_object(
    'status', s.status, 'encounter_status', e.status, 'sample', s.sample,
    'transcript', (select coalesce(string_agg(p.body, E'\n\n[Next part of the recording]\n' order by p.seq), '') from public.scribe_parts p where p.session_id = s.id),
    'visit_type', e.visit_type, 'reason', e.reason,
    'patient', jsonb_build_object('age', extract(year from age(c.dob))::int, 'sex', c.sex, 'lang', c.lang),
    'note', jsonb_build_object('subjective', n.subjective, 'objective', n.objective, 'assessment', n.assessment, 'plan', n.plan, 'instructions', n.instructions),
    'vitals', (select jsonb_strip_nulls(jsonb_build_object('temp_f', v.temp_f, 'hr', v.hr, 'bp', case when v.bp_sys is not null then v.bp_sys || '/' || v.bp_dia end, 'spo2', v.spo2, 'weight_lb', v.weight_lb))
                 from public.vitals v where v.encounter_id = e.id order by v.taken_at desc limit 1),
    'allergies', (select coalesce(jsonb_agg(a.substance || coalesce(' (' || nullif(a.reaction, '') || ')', '')), '[]') from public.allergies a where a.contact_id = c.id),
    'medications', (select coalesce(jsonb_agg(trim(m.name || ' ' || m.dose || ' ' || m.frequency)), '[]') from public.medications m where m.contact_id = c.id and m.status = 'active'));
end $$;

create or replace function public.scribe_draft_save(p_session uuid, p_draft jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.scribe_sessions := app.scribe_session(p_session);
begin
  if s.status not in ('recording', 'ready') then raise exception 'This recording is closed'; end if;
  if jsonb_typeof(p_draft) <> 'object' then raise exception 'The draft didn''t come back right'; end if;
  update public.scribe_sessions set draft = p_draft, drafted_at = now(), status = 'ready', updated_at = now() where id = s.id;
end $$;

-- The draft goes into the note in the provider's own form, and only when they save or sign it does it
-- reach the chart (the note save in chart_action marks the session used and the note scribe-drafted).

create or replace function public.scribe_discard(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.scribe_sessions := app.scribe_session(p_session);
begin
  delete from public.scribe_parts where session_id = s.id;
  update public.scribe_sessions set status = case when status = 'used' then 'used' else 'discarded' end, draft = null, updated_at = now() where id = s.id;
end $$;

-- Signing the note ends the recording's life: the transcript and draft are deleted.
create or replace function app.scribe_signed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'signed' and old.status is distinct from 'signed' then
    delete from public.scribe_parts p using public.scribe_sessions s where p.session_id = s.id and s.encounter_id = new.id;
    update public.scribe_sessions set draft = null, status = case when status = 'used' then 'used' else 'discarded' end, updated_at = now()
     where encounter_id = new.id and (draft is not null or status in ('recording', 'ready'));
  end if;
  return null;
end $$;
create trigger scribe_signed after update of status on public.encounters for each row execute function app.scribe_signed();

revoke all on function app.scribe_tidy(uuid), app.scribe_session(uuid) from public, anon, authenticated;
revoke all on function public.scribe_start(uuid, boolean, boolean), public.scribe_part(uuid, integer, text, integer), public.scribe_view(uuid),
  public.scribe_context(uuid), public.scribe_draft_save(uuid, jsonb), public.scribe_discard(uuid) from public, anon;
grant execute on function public.scribe_start(uuid, boolean, boolean), public.scribe_part(uuid, integer, text, integer), public.scribe_view(uuid),
  public.scribe_context(uuid), public.scribe_draft_save(uuid, jsonb), public.scribe_discard(uuid) to authenticated;

/* ═══════════════════════ claims: AIDE's read and the appeal letter ═══════════════════════ */

alter table public.claims
  add column ai_review jsonb,
  add column appeal_letter text not null default '' check (length(appeal_letter) <= 20000);

create or replace function public.claim_ai_save(p_claim uuid, p_review jsonb default null, p_appeal text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.claims;
begin
  select * into c from public.claims where id = p_claim;
  if c.id is null or not app.has_role(c.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  if p_review is not null and jsonb_typeof(p_review) <> 'object' then raise exception 'The review didn''t come back right'; end if;
  update public.claims set ai_review = coalesce(p_review, ai_review), appeal_letter = coalesce(left(p_appeal, 20000), appeal_letter) where id = c.id;
end $$;
revoke all on function public.claim_ai_save(uuid, jsonb, text) from public, anon;
grant execute on function public.claim_ai_save(uuid, jsonb, text) to authenticated;
