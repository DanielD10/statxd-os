/* ═══════════════════════ oil and gas: the field app and the RRC's Form PR ═══════════════════════
   Gauge readings taken where there's no signal, kept on the phone and sent when there is: each one
   carries its own id, so sending twice saves it once, and the time it was taken, so a newer reading
   from the office isn't overwritten by an older one from a truck. And the Railroad Commission's
   monthly production report, worked out from the gauge sheet, balanced lease by lease, and written
   as the RRC's EDI upload file.
*/

/* ─────────────── readings from the field ─────────────── */

alter table public.well_readings add column client_id uuid unique;

-- Readings queued on a phone, sent in a batch. Each row: client_id, well_id, day, the numbers, and
-- captured_at (when it was taken). Returns what happened to each, in the order sent.
create or replace function public.readings_sync(p_ws uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb; w public.workspaces; out jsonb := '[]'; cid uuid; wid uuid; d date; at timestamptz; cur public.well_readings; today date;
begin
  if not app.is_member(p_ws) then raise exception 'Not allowed'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 200 then raise exception 'Send at most 200 readings at a time'; end if;
  select * into w from public.workspaces where id = p_ws;
  today := (now() at time zone w.timezone)::date;
  for r in select value from jsonb_array_elements(p_rows) loop
    begin
      cid := (r ->> 'client_id')::uuid;
      wid := (r ->> 'well_id')::uuid;
      d := (r ->> 'day')::date;
      at := least(coalesce((r ->> 'captured_at')::timestamptz, now()), now());
      if exists (select 1 from public.well_readings where client_id = cid) then
        out := out || jsonb_build_object('client_id', cid, 'status', 'duplicate');
        continue;
      end if;
      if not exists (select 1 from public.wells where id = wid and workspace_id = p_ws) then raise exception 'That well isn''t in this business'; end if;
      if d > today then raise exception 'That day hasn''t happened yet'; end if;
      if d < today - 62 then raise exception 'That''s more than two months back; enter it on the gauge sheet'; end if;
      if coalesce(nullif(r ->> 'hours', '')::numeric, 24) not between 0 and 24 then raise exception 'A day has 24 hours'; end if;
      select * into cur from public.well_readings where well_id = wid and day = d;
      if cur.id is not null and cur.recorded_at > at then
        out := out || jsonb_build_object('client_id', cid, 'status', 'kept_newer');
        continue;
      end if;
      insert into public.well_readings (workspace_id, well_id, day, oil_bbl, gas_mcf, water_bbl, tubing_psi, casing_psi, hours_on, down_reason, note, recorded_by, recorded_at, client_id)
      values (p_ws, wid, d, coalesce(nullif(r ->> 'oil', '')::numeric, 0), coalesce(nullif(r ->> 'gas', '')::numeric, 0), coalesce(nullif(r ->> 'water', '')::numeric, 0),
              nullif(r ->> 'tubing', '')::integer, nullif(r ->> 'casing', '')::integer, coalesce(nullif(r ->> 'hours', '')::numeric, 24),
              case when r ->> 'reason' in ('power', 'pump', 'flowline', 'weather', 'workover', 'market', 'frozen', 'testing', 'other') then r ->> 'reason' else '' end,
              left(coalesce(r ->> 'note', ''), 300), auth.uid(), at, cid)
      on conflict (well_id, day) do update set
        oil_bbl = excluded.oil_bbl, gas_mcf = excluded.gas_mcf, water_bbl = excluded.water_bbl, tubing_psi = excluded.tubing_psi, casing_psi = excluded.casing_psi,
        hours_on = excluded.hours_on, down_reason = excluded.down_reason, note = excluded.note, recorded_by = excluded.recorded_by,
        recorded_at = excluded.recorded_at, client_id = excluded.client_id;
      out := out || jsonb_build_object('client_id', cid, 'status', 'saved');
    exception when others then
      out := out || jsonb_build_object('client_id', r ->> 'client_id', 'status', 'error', 'message', sqlerrm);
    end;
  end loop;
  return out;
end $$;

/* ─────────────── the RRC's monthly production report ─────────────── */

alter table public.oil_settings add column rrc_operator text not null default '' check (rrc_operator ~ '^([0-9]{6})?$');
alter table public.oil_settings add column rrc_agent_id text not null default '' check (length(rrc_agent_id) <= 9);
alter table public.oil_settings add column rrc_agent_name text not null default '' check (length(rrc_agent_name) <= 50);
alter table public.oil_settings add column rrc_agent_email text not null default '' check (length(rrc_agent_email) <= 50);
alter table public.oil_settings add column rrc_agent_phone text not null default '' check (rrc_agent_phone ~ '^([0-9]{10})?$');
-- Where a lease's oil and gas usually go, to start each month's report from.
alter table public.leases add column oil_disposition text not null default '1' check (oil_disposition in ('0', '1', '2'));
alter table public.leases add column gas_disposition text not null default '2' check (gas_disposition in ('1', '2', '3', '10'));

create table public.pr_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  lease_id uuid not null references public.leases (id) on delete cascade,
  cycle date not null check (extract(day from cycle) = 1),
  lease_type text not null check (lease_type in ('O', 'G')),
  -- From the gauge sheet: gas in mcf, oil or condensate in whole barrels.
  gas_produced integer not null default 0 check (gas_produced >= 0),
  liq_produced integer not null default 0 check (liq_produced >= 0),
  -- Where it went, by the RRC's disposition codes, and remarks the codes call for.
  gas_disp jsonb not null default '{}',
  liq_disp jsonb not null default '{}',
  remarks jsonb not null default '{}',
  beginning_storage integer not null default 0 check (beginning_storage >= 0),
  ending_storage integer not null default 0 check (ending_storage >= 0),
  checked boolean not null default false,
  filed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (lease_id, cycle)
);
create index on public.pr_reports (workspace_id, cycle);
alter table public.pr_reports enable row level security;
create policy pr_reports_read on public.pr_reports for select to authenticated using (app.is_member(workspace_id));
revoke insert, update, delete on public.pr_reports from anon, authenticated;
create trigger audit after insert or update or delete on public.pr_reports for each row execute function app.audit();

create or replace function app.pr_total(p jsonb) returns numeric
language sql immutable set search_path = '' as $$
  select coalesce(sum(value::numeric), 0) from jsonb_each_text(coalesce(p, '{}'))
$$;

-- The month's report for each lease with an RRC number, worked out from the gauge sheet. A report
-- already there keeps what someone entered; its production is brought up to date. Dispositions start
-- as: everything produced went the lease's usual way, and the tanks ended where they began.
create or replace function public.pr_prepare(p_ws uuid, p_cycle date)
returns integer language plpgsql security definer set search_path = '' as $$
declare l record; cyc date := date_trunc('month', p_cycle)::date; gas integer; liq integer; typ text; beg integer; rep public.pr_reports; n integer := 0;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Only an owner, manager or the office prepares the production report'; end if;
  if cyc >= date_trunc('month', now())::date then raise exception 'Report a month once it''s over'; end if;
  for l in select * from public.leases where workspace_id = p_ws and active and rrc_number <> '' order by name loop
    select coalesce(round(sum(r.gas_mcf)), 0), coalesce(round(sum(r.oil_bbl)), 0),
           case when bool_or(wl.kind = 'oil') then 'O' when bool_or(wl.kind = 'gas') then 'G' end
      into gas, liq, typ
      from public.wells wl left join public.well_readings r on r.well_id = wl.id and r.day >= cyc and r.day < (cyc + interval '1 month')::date
     where wl.lease_id = l.id and wl.kind in ('oil', 'gas');
    if typ is null then continue; end if;
    select coalesce(p.ending_storage, 0) into beg from public.pr_reports p where p.lease_id = l.id and p.cycle = (cyc - interval '1 month')::date;
    select * into rep from public.pr_reports where lease_id = l.id and cycle = cyc;
    if rep.id is null then
      insert into public.pr_reports (workspace_id, lease_id, cycle, lease_type, gas_produced, liq_produced, gas_disp, liq_disp, beginning_storage, ending_storage)
      values (p_ws, l.id, cyc, typ, gas, liq,
              case when gas > 0 then jsonb_build_object(l.gas_disposition, gas) else '{}' end,
              case when liq > 0 then jsonb_build_object(l.oil_disposition, liq) else '{}' end,
              coalesce(beg, 0), coalesce(beg, 0));
    elsif rep.filed_at is null then
      update public.pr_reports set lease_type = typ, gas_produced = gas, liq_produced = liq, beginning_storage = coalesce(beg, 0),
             -- Not touched by hand yet: the suggestion follows the new numbers.
             gas_disp = case when not checked then case when gas > 0 then jsonb_build_object(l.gas_disposition, gas) else '{}' end else gas_disp end,
             liq_disp = case when not checked then case when liq > 0 then jsonb_build_object(l.oil_disposition, liq) else '{}' end else liq_disp end,
             ending_storage = case when not checked then coalesce(beg, 0) else ending_storage end,
             updated_at = now()
       where id = rep.id;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- A lease's report as checked against the tank gauges and run tickets. It has to balance: storage at
-- the start, plus what was produced, is what went out plus storage at the end; and every mcf of gas
-- produced is accounted for.
create or replace function public.pr_save(p_report uuid, p_gas jsonb, p_liq jsonb, p_remarks jsonb, p_ending integer)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.pr_reports; k text; v text;
begin
  select * into r from public.pr_reports where id = p_report;
  if r.id is null or not app.has_role(r.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  if r.filed_at is not null then raise exception 'That report was filed; correct it with the RRC'; end if;
  for k, v in select key, value from jsonb_each_text(coalesce(p_gas, '{}')) loop
    if k not in ('1', '2', '3', '5', '6', '7', '8', '10', '11') then raise exception 'Gas disposition code % isn''t one the RRC takes', k; end if;
    if v !~ '^[0-9]{1,9}$' then raise exception 'Gas is in whole mcf'; end if;
  end loop;
  for k, v in select key, value from jsonb_each_text(coalesce(p_liq, '{}')) loop
    if k not in ('0', '1', '2', '3', '4', '5', '6', '71', '72', '73', '74', '75', '8') then raise exception 'Oil disposition code % isn''t one the RRC takes', k; end if;
    if v !~ '^[0-9]{1,7}$' then raise exception 'Oil is in whole barrels'; end if;
  end loop;
  if coalesce(p_ending, -1) < 0 then raise exception 'Enter what''s in the tanks at the end of the month'; end if;
  if app.pr_total(p_gas) <> r.gas_produced then
    raise exception 'Gas doesn''t balance: % mcf produced, % accounted for', r.gas_produced, app.pr_total(p_gas);
  end if;
  if r.beginning_storage + r.liq_produced <> app.pr_total(p_liq) + p_ending then
    raise exception 'Oil doesn''t balance: % in the tanks plus % produced is %, but % went out and % is left',
      r.beginning_storage, r.liq_produced, r.beginning_storage + r.liq_produced, app.pr_total(p_liq), p_ending;
  end if;
  if coalesce((p_gas ->> '10')::numeric, 0) > 0 and coalesce(trim(p_remarks ->> 'gas10'), '') = '' then raise exception 'Say why gas was flared: AR, AE, EP or EX'; end if;
  if coalesce((p_gas ->> '11')::numeric, 0) > 0 and coalesce(trim(p_remarks ->> 'gas11'), '') = '' then raise exception 'Say why gas was vented: AR, AE, EP or EX'; end if;
  if coalesce((p_liq ->> '75')::numeric, 0) > 0 and coalesce(trim(p_remarks ->> 'liq75'), '') = '' then raise exception 'Explain the oil under Other'; end if;
  update public.pr_reports set gas_disp = coalesce(p_gas, '{}'), liq_disp = coalesce(p_liq, '{}'), remarks = coalesce(p_remarks, '{}'),
         ending_storage = p_ending, checked = true, updated_at = now()
   where id = r.id;
end $$;

create or replace function public.pr_settings(p_ws uuid, p_operator text, p_agent_id text, p_agent_name text, p_agent_email text, p_agent_phone text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager sets this'; end if;
  insert into public.oil_settings (workspace_id, rrc_operator, rrc_agent_id, rrc_agent_name, rrc_agent_email, rrc_agent_phone)
  values (p_ws, trim(p_operator), upper(trim(p_agent_id)), trim(p_agent_name), lower(trim(p_agent_email)), regexp_replace(p_agent_phone, '\D', '', 'g'))
  on conflict (workspace_id) do update set rrc_operator = excluded.rrc_operator, rrc_agent_id = excluded.rrc_agent_id, rrc_agent_name = excluded.rrc_agent_name,
    rrc_agent_email = excluded.rrc_agent_email, rrc_agent_phone = excluded.rrc_agent_phone;
end $$;

-- Once the file's been uploaded to the RRC, the month's reports are marked filed and locked.
create or replace function public.pr_filed(p_ws uuid, p_cycle date)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  if exists (select 1 from public.pr_reports where workspace_id = p_ws and cycle = date_trunc('month', p_cycle)::date and not checked) then
    raise exception 'Check every lease first';
  end if;
  update public.pr_reports set filed_at = now() where workspace_id = p_ws and cycle = date_trunc('month', p_cycle)::date and filed_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.readings_sync(uuid, jsonb), public.pr_prepare(uuid, date), public.pr_save(uuid, jsonb, jsonb, jsonb, integer),
  public.pr_settings(uuid, text, text, text, text, text), public.pr_filed(uuid, date) from public, anon;
grant execute on function public.readings_sync(uuid, jsonb), public.pr_prepare(uuid, date), public.pr_save(uuid, jsonb, jsonb, jsonb, integer),
  public.pr_settings(uuid, text, text, text, text, text), public.pr_filed(uuid, date) to authenticated;

/* ─────────────── the demo ─────────────── */

-- The demo operator's RRC numbers are made up, in the RRC's shapes, so the file can be seen.
create or replace function app.seed_field(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; i integer := 0;
begin
  insert into public.oil_settings (workspace_id, rrc_operator, rrc_agent_id, rrc_agent_name, rrc_agent_email, rrc_agent_phone)
  values (ws, '123456', 'DEMO01', 'Demo Filer', 'filer@example.com', '2105550100')
  on conflict (workspace_id) do update set rrc_operator = excluded.rrc_operator, rrc_agent_id = excluded.rrc_agent_id, rrc_agent_name = excluded.rrc_agent_name,
    rrc_agent_email = excluded.rrc_agent_email, rrc_agent_phone = excluded.rrc_agent_phone;
  for l in select le.id, le.rrc_number, le.district, not exists (select 1 from public.wells w where w.lease_id = le.id and w.kind = 'oil') as gas_only
             from public.leases le where le.workspace_id = ws order by le.name loop
    i := i + 1;
    -- An oil lease number is five digits; a gas well's ID is six.
    update public.leases set
      rrc_number = case when l.gas_only then (200000 + i * 4111)::text else (10000 + i * 731)::text end,
      district = case when district in ('01', '02', '03', '04', '05', '06', '6E', '7B', '7C', '08', '8A', '09', '10') then district else '01' end,
      oil_disposition = case when i % 2 = 0 then '0' else '1' end, gas_disposition = case when i % 3 = 0 then '3' else '2' end
     where id = l.id;
  end loop;
end $$;
