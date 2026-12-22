-- StatXD OS — QuickBooks Online. For a business whose accountant lives in
-- QuickBooks: each day's books go over as one journal entry of totals by
-- account. Nothing about a customer or patient leaves; only account totals.
-- Tokens are sealed by the server before they're stored.

create table public.qbo_connections (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  realm_id text not null check (realm_id ~ '^[0-9]{1,30}$'),
  company_name text not null default '' check (length(company_name) <= 200),
  sandbox boolean not null default false,
  tokens text not null,
  sync_from date,
  connected_by uuid default auth.uid(),
  connected_at timestamptz not null default now(),
  last_sync_at timestamptz,
  last_error text not null default '' check (length(last_error) <= 500)
);

create table public.qbo_accounts (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  account_id uuid not null references public.ledger_accounts (id) on delete cascade,
  qbo_id text not null,
  qbo_name text not null default '',
  primary key (workspace_id, account_id)
);

create table public.qbo_days (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  qbo_id text,
  sync_token text,
  hash text not null,
  synced_at timestamptz not null default now(),
  primary key (workspace_id, day)
);

do $$
declare t text;
begin
  foreach t in array array['qbo_connections', 'qbo_accounts', 'qbo_days'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.has_role(workspace_id, ''{owner,manager}''))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.has_role(workspace_id, ''{owner,manager}''))', t || '_add', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.has_role(workspace_id, ''{owner,manager}''))', t || '_change', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_role(workspace_id, ''{owner,manager}''))', t || '_remove', t);
  end loop;
end $$;
create trigger audit after insert or update or delete on public.qbo_connections for each row execute function app.audit();

-- Each day's movement by account, for the days that have any.
create or replace function public.qbo_day_totals(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can send the books to QuickBooks'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('day', d.day, 'lines', d.lines) order by d.day)
      from (select x.day, jsonb_agg(jsonb_build_object('account', x.account_id, 'net', x.net) order by x.account_id) as lines
              from (select je.entry_date as day, jl.account_id, sum(jl.debit - jl.credit) as net
                      from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
                     where je.workspace_id = p_ws and je.entry_date between p_from and p_to
                     group by 1, 2 having sum(jl.debit - jl.credit) <> 0) x
             group by x.day) d), '[]');
end $$;

revoke all on function public.qbo_day_totals(uuid, date, date) from public, anon;
grant execute on function public.qbo_day_totals(uuid, date, date) to authenticated;
