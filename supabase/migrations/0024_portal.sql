-- StatXD OS — the customer side: a personal link where each customer (or
-- patient) sees their appointments, pays bills, fills out forms and signs
-- documents; online forms built from templates; and e-signatures with a
-- record of who signed what, when and from where, sealed with a hash.

/* ═══════════════════════ links ═══════════════════════ */

alter table public.contacts add column portal_token text unique check (portal_token is null or portal_token ~ '^[A-Za-z0-9_-]{24}$');
-- A change order is an estimate for added work on a job that's already sold.
alter table public.invoices add column change_order boolean not null default false;

alter table public.outbox drop constraint outbox_kind_check;
alter table public.outbox add constraint outbox_kind_check check (kind in ('confirm', 'moved', 'reminder', 'soon', 'no_show', 'waitlist', 'reply', 'dunning', 'promise', 'plan', 'form'));

create or replace function app.new_token() returns text
language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_')
$$;

-- A clinic's portal opens only after the patient's birth date: tries, to stop guessing, and the short sessions a right answer opens.
create table app.portal_tries (contact_id uuid not null, at timestamptz not null default now());
create index on app.portal_tries (contact_id, at);
create table app.portal_sessions (key_hash text primary key, contact_id uuid not null, expires_at timestamptz not null);

-- The customer's own link, made once and kept.
create or replace function app.portal_token(p_contact uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  select portal_token into t from public.contacts where id = p_contact;
  if t is null then
    t := app.new_token();
    update public.contacts set portal_token = t where id = p_contact;
  end if;
  return t;
end $$;

create or replace function public.portal_link(p_ws uuid, p_contact uuid)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  if not exists (select 1 from public.contacts where id = p_contact and workspace_id = p_ws) then raise exception 'That person isn''t in this business'; end if;
  return app.portal_token(p_contact);
end $$;

-- A new link, when the old one went somewhere it shouldn't have. The old one stops working at once.
create or replace function public.portal_reset(p_ws uuid, p_contact uuid)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager,front_desk}') then raise exception 'Not allowed'; end if;
  update public.contacts set portal_token = null where id = p_contact and workspace_id = p_ws;
  if not found then raise exception 'That person isn''t in this business'; end if;
  delete from app.portal_sessions where contact_id = p_contact;
  return app.portal_token(p_contact);
end $$;

/* ═══════════════════════ forms ═══════════════════════ */

create table public.form_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  kind text not null default 'custom' check (kind in ('intake', 'consent', 'waiver', 'agreement', 'custom')),
  intro text not null default '' check (length(intro) <= 2000),
  -- The terms a signer agrees to, shown above the signature.
  body text not null default '' check (length(body) <= 20000),
  -- [{key, label, type: text|long|date|phone|email|yes_no|choice|check, required, options, help}]
  fields jsonb not null default '[]' check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) <= 60),
  needs_signature boolean not null default true,
  -- Texted on its own when someone books for the first time.
  auto_send boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.form_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  template_id uuid references public.form_templates (id) on delete set null,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  kind text not null default 'form' check (kind in ('form', 'estimate')),
  invoice_id uuid references public.invoices (id) on delete cascade,
  title text not null check (length(title) between 1 and 120),
  token text not null unique check (token ~ '^[A-Za-z0-9_-]{24}$'),
  status text not null default 'sent' check (status in ('sent', 'viewed', 'completed', 'declined', 'void')),
  -- The document exactly as it was sent, so a later change to the template can't change what was signed.
  snapshot jsonb not null,
  answers jsonb,
  -- A drawn signature is kept as pen strokes on a 600 by 200 pad (M and L moves only), never as markup.
  sign_method text check (sign_method in ('drawn', 'typed')),
  sign_path text check (sign_path is null or (sign_path ~ '^M[0-9 .ML]*$' and length(sign_path) <= 60000)),
  signer_name text check (length(signer_name) <= 120),
  signer_ip text check (length(signer_ip) <= 80),
  signer_agent text check (length(signer_agent) <= 400),
  doc_hash text,
  decline_reason text check (length(decline_reason) <= 500),
  created_at timestamptz not null default now(),
  viewed_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz not null default now() + interval '30 days'
);
create index form_requests_contact on public.form_requests (contact_id, created_at desc);
create index form_requests_open on public.form_requests (workspace_id, status, created_at desc);

create table public.form_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  request_id uuid not null references public.form_requests (id) on delete cascade,
  event text not null check (event in ('created', 'texted', 'viewed', 'signed', 'declined', 'voided')),
  detail text not null default '' check (length(detail) <= 400),
  at timestamptz not null default now()
);
create index form_events_request on public.form_events (request_id, at);

alter table public.form_templates enable row level security;
alter table public.form_requests enable row level security;
alter table public.form_events enable row level security;
create policy form_templates_read on public.form_templates for select to authenticated using (app.is_member(workspace_id));
create policy form_templates_add on public.form_templates for insert to authenticated with check (app.has_role(workspace_id, '{owner,manager}'));
create policy form_templates_change on public.form_templates for update to authenticated using (app.has_role(workspace_id, '{owner,manager}'));
create policy form_requests_read on public.form_requests for select to authenticated using (app.is_member(workspace_id));
create policy form_events_read on public.form_events for select to authenticated using (app.is_member(workspace_id));
revoke insert, update, delete on public.form_requests, public.form_events from anon, authenticated;
revoke delete on public.form_templates from anon, authenticated;
-- Answers can hold health information, so they're read only through form_open, which logs every look.
revoke select on public.form_requests from anon, authenticated;
grant select (id, workspace_id, template_id, contact_id, kind, invoice_id, title, token, status, snapshot, sign_method, sign_path, signer_name,
  signer_ip, signer_agent, doc_hash, decline_reason, created_at, viewed_at, completed_at, expires_at) on public.form_requests to authenticated;
create trigger audit after insert or update or delete on public.form_templates for each row execute function app.audit();
create trigger audit after insert or update or delete on public.form_requests for each row execute function app.audit();

create or replace function app.form_event(p_request uuid, p_event text, p_detail text default '')
returns void language sql security definer set search_path = '' as $$
  insert into public.form_events (workspace_id, request_id, event, detail)
  select r.workspace_id, r.id, p_event, left(coalesce(p_detail, ''), 400) from public.form_requests r where r.id = p_request
$$;

create or replace function app.my_name(p_ws uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select nullif(name, '') from public.members where workspace_id = p_ws and user_id = auth.uid()), 'Staff')
$$;

create or replace function app.form_snapshot(t public.form_templates) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('name', t.name, 'kind', t.kind, 'intro', t.intro, 'body', t.body, 'fields', t.fields, 'needs_signature', t.needs_signature)
$$;

-- Send a form to someone: a copy of the template as it is now, and a link only they get.
create or replace function public.form_send(p_ws uuid, p_template uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t public.form_templates; r public.form_requests;
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  select * into t from public.form_templates where id = p_template and workspace_id = p_ws and active;
  if t.id is null then raise exception 'Pick a form'; end if;
  if not exists (select 1 from public.contacts where id = p_contact and workspace_id = p_ws) then raise exception 'That person isn''t in this business'; end if;
  -- The same form still waiting on them goes again, rather than a second copy.
  select * into r from public.form_requests
   where contact_id = p_contact and template_id = t.id and status in ('sent', 'viewed') and expires_at > now() + interval '7 days'
   order by created_at desc limit 1;
  if r.id is null then
    insert into public.form_requests (workspace_id, template_id, contact_id, kind, title, token, snapshot)
    values (p_ws, t.id, p_contact, 'form', t.name, app.new_token(), app.form_snapshot(t))
    returning * into r;
    perform app.form_event(r.id, 'created', app.my_name(p_ws));
  end if;
  return jsonb_build_object('id', r.id, 'token', r.token, 'title', r.title);
end $$;

-- An estimate or change order to accept and sign: its lines and totals as they stand now.
create or replace function public.estimate_send(p_ws uuid, p_invoice uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.invoices; r public.form_requests; what text; title text; w public.workspaces; j text;
begin
  if not app.has_role(p_ws, '{owner,manager,front_desk,billing}') then raise exception 'Not allowed'; end if;
  select * into i from public.invoices where id = p_invoice and workspace_id = p_ws;
  if i.id is null or i.kind <> 'estimate' then raise exception 'Only an estimate goes out for signature'; end if;
  if i.contact_id is null then raise exception 'Pick who the estimate is for first'; end if;
  if i.total <= 0 then raise exception 'Add lines to the estimate first'; end if;
  if i.status <> 'open' then raise exception 'That estimate was already %', i.status; end if;
  select * into w from public.workspaces where id = p_ws;
  select jb.title into j from public.jobs jb where jb.id = i.job_id;
  what := case when i.change_order then 'change order' else 'estimate' end;
  title := case when i.change_order then 'Change order' else 'Estimate' end || ' #' || i.number;
  -- Only one live copy: an earlier one still waiting is called off.
  update public.form_requests set status = 'void' where invoice_id = i.id and status in ('sent', 'viewed');
  insert into public.form_requests (workspace_id, contact_id, kind, invoice_id, title, token, snapshot)
  values (p_ws, i.contact_id, 'estimate', i.id, title, app.new_token(),
          jsonb_build_object('name', title, 'kind', 'estimate', 'change_order', i.change_order, 'job', j, 'issued_on', i.issued_on, 'notes', i.notes,
                             'lines', coalesce((select jsonb_agg(jsonb_build_object('description', l.description, 'qty', l.qty, 'unit_price', l.unit_price, 'amount', round(l.qty * l.unit_price, 2)) order by l.id)
                                                 from public.invoice_lines l where l.invoice_id = i.id), '[]'),
                             'subtotal', i.subtotal, 'tax', i.tax, 'total', i.total,
                             'body', 'By signing, I accept this ' || what || ' from ' || w.name || ' for ' || to_char(i.total, 'FM$999,999,990.00') || ' and authorize the work it describes.',
                             'needs_signature', true, 'fields', '[]'::jsonb))
  returning * into r;
  perform app.form_event(r.id, 'created', app.my_name(p_ws));
  return jsonb_build_object('id', r.id, 'token', r.token, 'title', r.title);
end $$;

create or replace function public.form_void(p_request uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.form_requests;
begin
  select * into r from public.form_requests where id = p_request;
  if r.id is null or not app.is_member(r.workspace_id) then raise exception 'Not allowed'; end if;
  if r.status not in ('sent', 'viewed') then raise exception 'Only a form that hasn''t been signed can be called off'; end if;
  update public.form_requests set status = 'void' where id = r.id;
  perform app.form_event(r.id, 'voided', app.my_name(r.workspace_id));
end $$;

-- The answers on a form, for someone in the business. A clinic's intake answers are medical, so only
-- the owner and providers read them there, as with a chart. Every look is logged.
create or replace function public.form_open(p_request uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.form_requests; role public.member_role; w public.workspaces;
begin
  select * into r from public.form_requests where id = p_request;
  if r.id is null then raise exception 'Not found'; end if;
  role := app.role_in(r.workspace_id);
  if role is null then raise exception 'Not allowed'; end if;
  select * into w from public.workspaces where id = r.workspace_id;
  if w.industry = 'clinic' and r.snapshot ->> 'kind' = 'intake' and role not in ('owner', 'provider') then
    return jsonb_build_object('answers', null, 'hidden', true);
  end if;
  if r.answers is not null then
    insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (r.workspace_id, auth.uid(), 'view', 'form', r.id::text, null);
  end if;
  return jsonb_build_object('answers', r.answers, 'hidden', false);
end $$;

-- Everything sent and signed, answers included, for the owner's full export.
create or replace function public.forms_export(p_ws uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if app.role_in(p_ws) is distinct from 'owner' then raise exception 'Only the owner can export everything'; end if;
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at) from public.form_requests r where r.workspace_id = p_ws), '[]');
end $$;

-- The app texts the link itself; this notes that it did.
create or replace function public.form_texted(p_request uuid, p_detail text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.form_requests;
begin
  select * into r from public.form_requests where id = p_request;
  if r.id is null or not app.is_member(r.workspace_id) then raise exception 'Not allowed'; end if;
  perform app.form_event(r.id, 'texted', app.my_name(r.workspace_id) || coalesce('. ' || nullif(p_detail, ''), ''));
end $$;

-- A first booking sends the forms marked to go out on their own, a few minutes after the confirmation
-- and outside quiet hours. The text isn't tied to the visit, so moving the visit doesn't call it off.
create or replace function app.auto_forms() returns trigger
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; c public.contacts; t public.form_templates; r public.form_requests; es boolean; tx public.auto_texts;
begin
  if current_setting('app.seeding', true) = 'on' or current_setting('app.importing', true) = 'on' then return null; end if;
  if new.contact_id is null or new.status <> 'booked' or new.starts_at < now() then return null; end if;
  if exists (select 1 from public.appointments a where a.contact_id = new.contact_id and a.id <> new.id and a.status <> 'cancelled') then return null; end if;
  select * into w from public.workspaces where id = new.workspace_id;
  select * into c from public.contacts where id = new.contact_id;
  es := c.lang = 'es';
  tx := app.texts_for(w.id);
  for t in select * from public.form_templates where workspace_id = w.id and active and auto_send order by created_at, name loop
    continue when exists (select 1 from public.form_requests x where x.contact_id = c.id and x.template_id = t.id and x.status in ('sent', 'viewed', 'completed'));
    insert into public.form_requests (workspace_id, template_id, contact_id, kind, title, token, snapshot)
    values (w.id, t.id, c.id, 'form', t.name, app.new_token(), app.form_snapshot(t))
    returning * into r;
    perform app.form_event(r.id, 'created', 'Sent on its own for the first visit');
    if c.phone is not null and not c.sms_opt_out then
      perform app.enqueue(w.id, c.id, null, 'form',
        w.name || ': ' || case when es then 'antes de su cita, llene ' else 'before your visit, please fill out ' end || t.name || ': {link}',
        app.send_time(now() + interval '3 minutes', w.timezone, tx.quiet_start, tx.quiet_end), 'form:' || r.id, 'sign:' || r.token);
    end if;
  end loop;
  return null;
end $$;
create trigger auto_forms after insert on public.appointments for each row execute function app.auto_forms();

/* ═══════════════════════ signing (no login: the link is the key) ═══════════════════════ */

create or replace function app.sign_request(p_token text) returns public.form_requests
language plpgsql stable security definer set search_path = '' as $$
declare r public.form_requests;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then return null; end if;
  select * into r from public.form_requests where token = p_token;
  return r;
end $$;

create or replace function public.sign_view(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.form_requests; w public.workspaces; c public.contacts;
begin
  r := app.sign_request(p_token);
  if r.id is null then return null; end if;
  select * into w from public.workspaces where id = r.workspace_id;
  select * into c from public.contacts where id = r.contact_id;
  if r.status = 'sent' and r.expires_at > now() then
    update public.form_requests set status = 'viewed', viewed_at = now() where id = r.id;
    perform app.form_event(r.id, 'viewed');
    r.status := 'viewed';
  end if;
  return jsonb_build_object(
    'title', r.title, 'kind', r.kind,
    'status', case when r.status in ('sent', 'viewed') and r.expires_at <= now() then 'expired' else r.status end,
    'snapshot', r.snapshot, 'first_name', c.first_name, 'full_name', trim(c.first_name || ' ' || c.last_name), 'lang', c.lang,
    'business', jsonb_build_object('name', w.name, 'phone', w.phone, 'address', w.address, 'industry', w.industry, 'timezone', w.timezone, 'demo', w.is_demo),
    'signed', case when r.status = 'completed' then jsonb_build_object('name', r.signer_name, 'method', r.sign_method, 'path', r.sign_path, 'at', r.completed_at, 'hash', r.doc_hash) end,
    'portal', c.portal_token);
end $$;

create or replace function public.sign_submit(p_token text, p_answers jsonb, p_method text, p_path text, p_name text, p_agree boolean, p_ip text default '', p_agent text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.form_requests; f jsonb; v text; missing text[] := '{}'; ans jsonb := '{}'; h text; at timestamptz := clock_timestamp(); signs boolean;
        nm text := left(trim(coalesce(p_name, '')), 120); biz text;
begin
  r := app.sign_request(p_token);
  if r.id is null then raise exception 'That link isn''t right'; end if;
  select name into biz from public.workspaces where id = r.workspace_id;
  if r.status = 'completed' then raise exception 'This was already signed'; end if;
  if r.status not in ('sent', 'viewed') then raise exception 'This was called off. Ask % for a new link', biz; end if;
  if r.expires_at <= now() then raise exception 'This link has expired. Ask % for a new one', biz; end if;
  if p_answers is not null and jsonb_typeof(p_answers) <> 'object' then raise exception 'Those answers didn''t come through. Try again'; end if;
  -- Only the questions on the form are kept, as text, and every required one needs an answer.
  for f in select * from jsonb_array_elements(coalesce(r.snapshot -> 'fields', '[]')) loop
    v := left(trim(coalesce(p_answers ->> (f ->> 'key'), '')), 4000);
    if coalesce((f ->> 'required')::boolean, false) and (v = '' or (f ->> 'type' = 'check' and v <> 'yes')) then missing := missing || (f ->> 'label'); end if;
    if f ->> 'type' = 'date' and v <> '' and v !~ '^\d{4}-\d{2}-\d{2}$' then raise exception '% needs a date', f ->> 'label'; end if;
    if f ->> 'type' in ('choice', 'yes_no') and v <> '' and not (case when f ->> 'type' = 'yes_no' then '["Yes", "No"]'::jsonb else coalesce(f -> 'options', '[]') end) ? v then
      raise exception 'Pick one of the choices for %', f ->> 'label';
    end if;
    if f ->> 'type' = 'check' and v not in ('', 'yes') then raise exception 'Check the box for %', f ->> 'label'; end if;
    ans := ans || jsonb_build_object(f ->> 'key', v);
  end loop;
  if cardinality(missing) > 0 then raise exception 'Still needed: %', array_to_string(missing, ', '); end if;
  signs := coalesce((r.snapshot ->> 'needs_signature')::boolean, true);
  if length(nm) < 2 then raise exception 'Type your full name'; end if;
  if signs then
    if not coalesce(p_agree, false) then raise exception 'Check the box to agree to sign electronically'; end if;
    if p_method is null or p_method not in ('drawn', 'typed') then raise exception 'Sign in the box, or type your signature'; end if;
    if p_method = 'drawn' and (p_path is null or p_path !~ '^M[0-9 .ML]*$' or length(p_path) < 24 or length(p_path) > 60000) then raise exception 'Sign in the box'; end if;
  end if;
  -- The seal: the document as sent, the answers, the signature and the moment, hashed together.
  h := encode(extensions.digest(r.snapshot::text || ans::text || nm || coalesce(p_method, '') || coalesce(p_path, '') || at::text, 'sha256'), 'hex');
  update public.form_requests
     set status = 'completed', answers = ans, sign_method = case when signs then p_method end, sign_path = case when signs and p_method = 'drawn' then p_path end,
         signer_name = nm, signer_ip = nullif(left(coalesce(p_ip, ''), 80), ''), signer_agent = nullif(left(coalesce(p_agent, ''), 400), ''),
         doc_hash = h, completed_at = at
   where id = r.id;
  perform app.form_event(r.id, 'signed', 'By ' || nm || coalesce(' from ' || nullif(left(p_ip, 80), ''), ''));
  -- A signed estimate is accepted the same way as at the desk: it becomes the invoice, line for line.
  if r.kind = 'estimate' and exists (select 1 from public.invoices where id = r.invoice_id and status = 'open') then
    perform app.estimate_to_invoice(r.invoice_id);
  end if;
  insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
  values (r.workspace_id, r.contact_id, 'in', left(case when r.kind = 'estimate' then 'Signed and accepted ' when signs then 'Filled out and signed ' else 'Filled out ' end || r.title, 1600), 'web', 'received', null);
  return jsonb_build_object('hash', h, 'at', at);
end $$;

create or replace function public.sign_decline(p_token text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.form_requests;
begin
  r := app.sign_request(p_token);
  if r.id is null or r.status not in ('sent', 'viewed') or r.expires_at <= now() then raise exception 'This can''t be declined now'; end if;
  update public.form_requests set status = 'declined', decline_reason = nullif(left(trim(coalesce(p_reason, '')), 500), ''), completed_at = now() where id = r.id;
  perform app.form_event(r.id, 'declined', left(coalesce(p_reason, ''), 400));
  if r.kind = 'estimate' then update public.invoices set status = 'declined' where id = r.invoice_id and status = 'open'; end if;
  insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
  values (r.workspace_id, r.contact_id, 'in', left('Declined ' || r.title || coalesce(': ' || nullif(trim(p_reason), ''), ''), 1600), 'web', 'received', null);
end $$;

/* ═══════════════════════ the portal ═══════════════════════ */

-- Who a portal link belongs to, and whether it may open. A clinic's needs the patient's birth date first.
create or replace function app.portal_contact(p_token text, p_session text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.contacts; w public.workspaces;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then return null; end if;
  select * into c from public.contacts where portal_token = p_token and not archived;
  if c.id is null then return null; end if;
  select * into w from public.workspaces where id = c.workspace_id;
  if w.industry = 'clinic' then
    if c.dob is null then return jsonb_build_object('no_dob', true, 'business', w.name, 'phone', w.phone); end if;
    if p_session is null or not exists (select 1 from app.portal_sessions s where s.key_hash = encode(extensions.digest(p_session, 'sha256'), 'hex') and s.contact_id = c.id and s.expires_at > now()) then
      return jsonb_build_object('need_dob', true, 'business', w.name, 'phone', w.phone, 'first_name', c.first_name,
                                'locked', (select count(*) from app.portal_tries t where t.contact_id = c.id and t.at > now() - interval '1 hour') >= 5);
    end if;
  end if;
  return jsonb_build_object('contact', c.id, 'workspace', w.id);
end $$;

-- Five wrong birth dates in an hour lock the page for the rest of that hour. A right one opens it for 30 minutes.
create or replace function public.portal_unlock(p_token text, p_dob date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts; k text; tries integer;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24}$' then return null; end if;
  select * into c from public.contacts where portal_token = p_token and not archived;
  if c.id is null or c.dob is null then return null; end if;
  select count(*) into tries from app.portal_tries t where t.contact_id = c.id and t.at > now() - interval '1 hour';
  if tries >= 5 then return jsonb_build_object('locked', true); end if;
  if p_dob is distinct from c.dob then
    insert into app.portal_tries (contact_id) values (c.id);
    return jsonb_build_object('wrong', true, 'locked', tries + 1 >= 5);
  end if;
  delete from app.portal_sessions where expires_at < now();
  k := app.new_token() || app.new_token();
  insert into app.portal_sessions (key_hash, contact_id, expires_at) values (encode(extensions.digest(k, 'sha256'), 'hex'), c.id, now() + interval '30 minutes');
  return jsonb_build_object('session', k);
end $$;

create or replace function public.portal_view(p_token text, p_session text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g jsonb; c public.contacts; w public.workspaces; pay text; ap jsonb;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not g ? 'contact' then return g; end if;
  select * into c from public.contacts where id = (g ->> 'contact')::uuid;
  select * into w from public.workspaces where id = c.workspace_id;
  -- Autopay (app.portal_autopay, with the cards in 0025_cards).
  ap := app.portal_autopay(w.id, c.id);
  -- Bills are paid, and cards saved for autopay, through the same pay link as collections.
  if coalesce((ap ->> 'offered')::boolean, false)
     or exists (select 1 from public.invoices i where i.contact_id = c.id and i.status = 'open' and i.kind in ('invoice', 'sale') and i.total > i.paid) then
    insert into public.collection_accounts (workspace_id, contact_id) values (w.id, c.id) on conflict do nothing;
    select pay_token into pay from public.collection_accounts where workspace_id = w.id and contact_id = c.id;
    if pay is null then
      pay := app.new_token();
      update public.collection_accounts set pay_token = pay where workspace_id = w.id and contact_id = c.id;
    end if;
  end if;
  return jsonb_build_object(
    'first_name', c.first_name, 'lang', c.lang, 'pay', pay, 'autopay', ap,
    'business', jsonb_build_object('name', w.name, 'phone', w.phone, 'address', w.address, 'industry', w.industry, 'timezone', w.timezone, 'slug', w.slug, 'demo', w.is_demo,
                                   'books_online', w.public_page and app.books_online(w)),
    'upcoming', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'starts_at', a.starts_at, 'minutes', round(extract(epoch from a.ends_at - a.starts_at) / 60),
                                                               'what', coalesce(s.name, nullif(a.title, ''), 'Appointment'), 'with', f.name,
                                                               'can_cancel', a.starts_at > now() + interval '24 hours') order by a.starts_at)
                           from public.appointments a left join public.services s on s.id = a.service_id left join public.staff f on f.id = a.staff_id
                          where a.contact_id = c.id and a.status = 'booked' and a.starts_at > now()), '[]'),
    'past', coalesce((select jsonb_agg(jsonb_build_object('starts_at', x.starts_at, 'what', x.what) order by x.starts_at desc) from (
        select a.starts_at, coalesce(s.name, nullif(a.title, ''), 'Appointment') what from public.appointments a left join public.services s on s.id = a.service_id
         where a.contact_id = c.id and a.status = 'completed' order by a.starts_at desc limit 6) x), '[]'),
    'bills', coalesce((select jsonb_agg(jsonb_build_object('number', i.number, 'issued_on', i.issued_on, 'due_on', i.due_on, 'total', i.total,
                                                            'owed', i.total - i.paid, 'status', i.status) order by i.issued_on desc, i.number desc)
                        from public.invoices i where i.contact_id = c.id and i.kind in ('invoice', 'sale') and i.status in ('open', 'paid') and i.issued_on > current_date - 400), '[]'),
    'forms', coalesce((select jsonb_agg(jsonb_build_object('token', r.token, 'title', r.title, 'kind', r.kind,
                                                            'status', case when r.status in ('sent', 'viewed') and r.expires_at <= now() then 'expired' else r.status end,
                                                            'at', coalesce(r.completed_at, r.created_at))
                                         order by r.status in ('sent', 'viewed') and r.expires_at > now() desc, r.created_at desc, r.title)
                        from public.form_requests r where r.contact_id = c.id and r.status <> 'void'), '[]'));
end $$;

create or replace function public.portal_cancel(p_token text, p_session text, p_appointment uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare g jsonb; a public.appointments; tz text;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not g ? 'contact' then raise exception 'This page timed out. Open it again'; end if;
  select * into a from public.appointments where id = p_appointment and contact_id = (g ->> 'contact')::uuid and status = 'booked';
  if a.id is null then raise exception 'That appointment can''t be cancelled here'; end if;
  if a.starts_at <= now() + interval '24 hours' then raise exception 'It''s less than a day away. Please call to cancel'; end if;
  update public.appointments set status = 'cancelled', notes = trim(notes || ' Cancelled by them online.') where id = a.id;
  select timezone into tz from public.workspaces where id = a.workspace_id;
  insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
  values (a.workspace_id, a.contact_id, 'in', 'Cancelled their ' || to_char(a.starts_at at time zone tz, 'FMMon FMDD "at" FMHH12:MI AM') || ' appointment online', 'web', 'received', null);
end $$;

create or replace function public.portal_message(p_token text, p_session text, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare g jsonb; c public.contacts;
begin
  g := app.portal_contact(p_token, p_session);
  if g is null or not g ? 'contact' then raise exception 'This page timed out. Open it again'; end if;
  if length(trim(coalesce(p_body, ''))) = 0 then raise exception 'Write a message first'; end if;
  select * into c from public.contacts where id = (g ->> 'contact')::uuid;
  if (select count(*) from public.messages m where m.contact_id = c.id and m.channel = 'web' and m.direction = 'in' and m.created_at > now() - interval '1 hour') >= 10 then
    raise exception 'That''s a lot of messages at once. Please call instead';
  end if;
  insert into public.messages (workspace_id, contact_id, direction, body, channel, status, author)
  values (c.workspace_id, c.id, 'in', left(trim(p_body), 1600), 'web', 'received', null);
end $$;

/* ═══════════════════════ starter forms, by trade ═══════════════════════ */

create or replace function app.seed_forms(p_ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces;
begin
  select * into w from public.workspaces where id = p_ws;
  if exists (select 1 from public.form_templates where workspace_id = p_ws) then return; end if;
  insert into public.form_templates (workspace_id, name, kind, intro, body, fields, needs_signature, auto_send)
  select p_ws, x.name, x.kind, x.intro, x.body, x.fields::jsonb, x.sign, x.auto from (values
    ('clinic', 'New patient intake', 'intake', 'Fill this out before your first visit so we have what we need.', '',
     '[{"key":"preferred_name","label":"Name you go by","type":"text"},{"key":"dob","label":"Date of birth","type":"date","required":true},
       {"key":"phone","label":"Best phone number","type":"phone","required":true},{"key":"emergency","label":"Emergency contact, name and phone","type":"text","required":true},
       {"key":"pharmacy","label":"Pharmacy you use","type":"text"},{"key":"meds","label":"Medicines you take now","type":"long","help":"Name and dose, one per line."},
       {"key":"allergies","label":"Allergies","type":"long","required":true,"help":"Medicines, foods, latex. Write none if you have none."},{"key":"reason","label":"What brings you in?","type":"long"}]', true, true),
    ('clinic', 'Consent to treat and privacy notice', 'consent', '',
     'I consent to examination and treatment by the providers of this practice. I have been offered a copy of the Notice of Privacy Practices, which explains how my health information may be used and shared. I understand I may revoke this consent in writing at any time.',
     '[{"key":"notice","label":"I received or was offered the Notice of Privacy Practices","type":"check","required":true}]', true, true),
    ('clinic', 'Financial policy', 'agreement', '',
     'I am responsible for charges not paid by my insurance, including copays, coinsurance and deductibles. Payment is due at the time of service unless other arrangements are made. Accounts unpaid after 90 days may be sent to collections.',
     '[]', true, false),
    ('wellness', 'Health questionnaire', 'intake', 'A few questions before your first session.', '',
     '[{"key":"goals","label":"What are your goals?","type":"long"},{"key":"heart","label":"Has a doctor ever said you have a heart condition?","type":"yes_no","required":true},
       {"key":"chest","label":"Do you feel pain in your chest during physical activity?","type":"yes_no","required":true},
       {"key":"injuries","label":"Injuries or surgeries we should know about","type":"long"},{"key":"pregnant","label":"Are you pregnant?","type":"choice","options":["No","Yes","Prefer not to say"]},
       {"key":"emergency","label":"Emergency contact, name and phone","type":"text","required":true}]', false, true),
    ('wellness', 'Liability waiver', 'waiver', '',
     'I understand that exercise, training and bodywork carry a risk of injury. I take on these risks voluntarily and release the business, its staff and owners from liability for injury arising from my participation, except where caused by their gross negligence. I confirm I am in good health or have my doctor''s approval to take part.',
     '[{"key":"read","label":"I have read and understand this waiver","type":"check","required":true}]', true, true),
    ('salon', 'Service consent', 'consent', '',
     'I understand chemical services such as color, perms and relaxers can cause skin sensitivity or unexpected results, and I have told my stylist about allergies and recent treatments.',
     '[{"key":"allergies","label":"Allergies or sensitivities","type":"long"},{"key":"patch","label":"Patch test","type":"choice","options":["I had a patch test","I decline a patch test"],"required":true}]', true, false),
    ('contractor', 'Work authorization', 'agreement', '',
     'I authorize the contractor to perform the work described in the accepted estimate at the property listed. I confirm I own the property or am authorized to approve work on it. Payment terms: a 50% deposit to schedule, with the balance due on completion. Changes to the scope are made by signed change order.',
     '[{"key":"address","label":"Property address","type":"text","required":true},{"key":"access","label":"Gate codes, pets or access notes","type":"long"}]', true, false),
    ('home_services', 'Work authorization', 'agreement', '',
     'I authorize the technician to perform the work described. Payment is due when the work is complete.',
     '[{"key":"address","label":"Service address","type":"text","required":true}]', true, false),
    ('auto', 'Repair authorization', 'agreement', '',
     'I authorize the repairs described in the estimate. Any additional repair needs my approval first, and the shop may keep the vehicle until repairs are paid for.',
     '[{"key":"vehicle","label":"Year, make and model","type":"text","required":true},{"key":"mileage","label":"Mileage","type":"text"}]', true, false),
    ('restaurant', 'Catering agreement', 'agreement', '',
     'A 50% deposit holds the date. The final headcount is due three days before the event. Cancelling within 48 hours of the event forfeits the deposit.',
     '[{"key":"date","label":"Event date","type":"date","required":true},{"key":"guests","label":"Number of guests","type":"text","required":true},{"key":"notes","label":"Menu and allergy notes","type":"long"}]', true, false),
    ('oil_gas', 'Site safety acknowledgment', 'consent', '',
     'I have received the site safety orientation. I will wear the required PPE, follow H2S procedures, and stop work when conditions are unsafe.',
     '[{"key":"company","label":"Company","type":"text","required":true},{"key":"h2s","label":"Is your H2S certification current?","type":"yes_no","required":true}]', true, false)
  ) as x(industry, name, kind, intro, body, fields, sign, auto)
  where x.industry = w.industry::text;
end $$;

create or replace function app.seed_forms_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.seed_forms(new.id);
  return null;
end $$;
create trigger seed_forms after insert on public.workspaces for each row execute function app.seed_forms_trigger();
select app.seed_forms(id) from public.workspaces;

-- A few forms already out and signed in each demo, so the portal and the person page have something to show.
create or replace function app.seed_portal(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.form_templates; c record; r uuid; n integer := 0; pen text :=
  'M48 132 L56 118 L66 98 L76 84 L84 80 L88 88 L86 108 L80 132 L76 146 L84 136 L98 112 L112 96 L122 94 L124 106 L118 128 L120 140 L132 128 L146 108 L158 100 L164 108 L160 126 L168 132 L184 118 L198 104 L210 100 L214 110 L206 128 L214 134 L232 120 L250 110 L268 108 L284 116 L300 118 L330 110 M300 150 L360 146 L430 144 L520 146';
begin
  for c in select id, first_name, last_name from public.contacts where workspace_id = ws and not archived order by created_at limit 4 loop
    n := n + 1;
    for t in select * from public.form_templates where workspace_id = ws and active order by auto_send desc, name limit case when n <= 2 then 2 else 1 end loop
      insert into public.form_requests (workspace_id, template_id, contact_id, title, token, snapshot, status, created_at)
      values (ws, t.id, c.id, t.name, app.new_token(), app.form_snapshot(t), 'sent', now() - (n * 2 || ' days')::interval)
      returning id into r;
      insert into public.form_events (workspace_id, request_id, event, detail, at) values (ws, r, 'created', 'Demo owner', now() - (n * 2 || ' days')::interval);
      if n <= 2 then
        update public.form_requests
           set status = 'completed', viewed_at = created_at + interval '2 hours', completed_at = created_at + interval '2 hours 6 minutes',
               answers = (select coalesce(jsonb_object_agg(f ->> 'key', case f ->> 'type' when 'check' then 'yes' when 'yes_no' then 'No' when 'date' then '1984-05-02'
                                                                       when 'choice' then f -> 'options' ->> 0 when 'phone' then '2105550142' else 'On file' end), '{}')
                            from jsonb_array_elements(t.fields) f),
               sign_method = case when t.needs_signature then 'drawn' end, sign_path = case when t.needs_signature then pen end,
               signer_name = c.first_name || ' ' || c.last_name, signer_ip = '203.0.113.' || (20 + n),
               signer_agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
               doc_hash = encode(extensions.digest(r::text || c.id::text, 'sha256'), 'hex')
         where id = r;
        insert into public.form_events (workspace_id, request_id, event, detail, at)
        select ws, r, e.ev, e.detail, fr.created_at + e.after
          from public.form_requests fr,
               (values ('texted', 'Demo owner', interval '1 minute'), ('viewed', '', interval '2 hours'),
                       ('signed', 'By ' || c.first_name || ' ' || c.last_name || ' from 203.0.113.' || (20 + n), interval '2 hours 6 minutes')) e(ev, detail, after)
         where fr.id = r;
      end if;
    end loop;
  end loop;
end $$;

grant execute on function public.sign_view(text), public.sign_submit(text, jsonb, text, text, text, boolean, text, text), public.sign_decline(text, text),
  public.portal_unlock(text, date), public.portal_view(text, text), public.portal_cancel(text, text, uuid), public.portal_message(text, text, text) to anon, authenticated;
revoke all on function public.portal_link(uuid, uuid), public.portal_reset(uuid, uuid), public.form_send(uuid, uuid, uuid), public.estimate_send(uuid, uuid),
  public.form_void(uuid), public.form_texted(uuid, text), public.form_open(uuid), public.forms_export(uuid) from public, anon;
grant execute on function public.portal_link(uuid, uuid), public.portal_reset(uuid, uuid), public.form_send(uuid, uuid, uuid), public.estimate_send(uuid, uuid),
  public.form_void(uuid), public.form_texted(uuid, text), public.form_open(uuid), public.forms_export(uuid) to authenticated;
