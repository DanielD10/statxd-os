-- StatXD OS — the books: double-entry bookkeeping that keeps itself.
-- Every bill, payment, insurer check, order, stock move and payroll run posts
-- to the ledger as it happens. Expenses, vendor bills and the bank feed fill
-- in the rest. Reports read the ledger: profit and loss, balance sheet, trial
-- balance and the detail behind every account.
--
-- Nothing posts until an owner sets the books up with a start date and what
-- the business had on that day. From then on a change to something already
-- posted rewrites its entry, unless the entry is in a closed month or has
-- been matched to the bank: then the difference posts on its own, on the
-- first open day, so closed months and reconciled accounts never move.

/* ═══════════════════════ settings and the chart of accounts ═══════════════════════ */

create table public.books_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  start_date date not null,
  closed_through date,
  set_up_by uuid default auth.uid(),
  set_up_at timestamptz not null default now(),
  check (closed_through is null or closed_through >= start_date - 1)
);

create table public.ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  code text not null check (code ~ '^[0-9]{3,6}$'),
  name text not null check (length(name) between 1 and 80),
  type text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  detail text not null,
  -- The accounts the books post to by themselves; they can be renamed, not removed.
  system_key text check (system_key ~ '^[a-z_]{2,30}$'),
  description text not null default '' check (length(description) <= 200),
  last4 text check (last4 ~ '^[0-9]{4}$'),
  active boolean not null default true,
  qbo_id text,
  created_at timestamptz not null default now(),
  unique (workspace_id, code),
  check ((type = 'asset' and detail in ('bank', 'cash', 'clearing', 'receivable', 'inventory', 'fixed_asset', 'other_asset'))
      or (type = 'liability' and detail in ('credit_card', 'payable', 'sales_tax', 'payroll', 'loan', 'other_liability'))
      or (type = 'equity' and detail in ('equity', 'draws'))
      or (type = 'income' and detail in ('income', 'other_income'))
      or (type = 'expense' and detail in ('cogs', 'expense', 'other_expense')))
);
create unique index ledger_accounts_key on public.ledger_accounts (workspace_id, system_key) where system_key is not null;

/* ═══════════════════════ the journal ═══════════════════════ */

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  entry_date date not null,
  memo text not null default '' check (length(memo) <= 300),
  source text not null check (source in ('invoice', 'payment', 'claim', 'orders', 'stock', 'payroll', 'expense', 'bill', 'bill_payment', 'bank', 'manual', 'opening')),
  source_id uuid,
  source_day date,
  -- A later change to a closed or reconciled entry, posted on its own.
  adjusts boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create trigger number_entry before insert on public.journal_entries for each row execute function app.number_row();
create unique index journal_source on public.journal_entries (workspace_id, source, source_id) where source_id is not null and not adjusts;
create unique index journal_source_day on public.journal_entries (workspace_id, source, source_day) where source_day is not null and not adjusts;
create index journal_entries_date on public.journal_entries (workspace_id, entry_date);

create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  entry_id uuid not null references public.journal_entries (id) on delete cascade,
  account_id uuid not null references public.ledger_accounts (id),
  debit numeric(12, 2) not null default 0 check (debit >= 0),
  credit numeric(12, 2) not null default 0 check (credit >= 0),
  contact_id uuid references public.contacts (id) on delete set null,
  supplier_id uuid references public.suppliers (id) on delete set null,
  memo text not null default '' check (length(memo) <= 300),
  -- Seen on a bank statement: matched in the feed or ticked off in a reconciliation.
  cleared_on date,
  reconciliation_id uuid,
  check ((debit = 0) <> (credit = 0))
);
create index journal_lines_account on public.journal_lines (account_id);
create index journal_lines_entry on public.journal_lines (entry_id);

-- Every entry balances, checked when the transaction commits.
create or replace function app.entry_balanced() returns trigger
language plpgsql security definer set search_path = '' as $$
declare e uuid; d numeric; c numeric;
begin
  e := case when tg_op = 'DELETE' then old.entry_id else new.entry_id end;
  if not exists (select 1 from public.journal_entries where id = e) then return null; end if;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into d, c from public.journal_lines where entry_id = e;
  if d <> c then raise exception 'That entry doesn''t balance: debits % and credits %', d, c; end if;
  return null;
end $$;
create constraint trigger journal_balanced after insert or update or delete on public.journal_lines
  deferrable initially deferred for each row execute function app.entry_balanced();

/* ═══════════════════════ what the business spends ═══════════════════════ */

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  spent_on date not null,
  payee text not null default '' check (length(payee) <= 120),
  supplier_id uuid references public.suppliers (id) on delete set null,
  account_id uuid not null references public.ledger_accounts (id),
  paid_from uuid not null references public.ledger_accounts (id),
  amount numeric(12, 2) not null check (amount > 0),
  memo text not null default '' check (length(memo) <= 300),
  job_id uuid references public.jobs (id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index expenses_date on public.expenses (workspace_id, spent_on desc);

create table public.bills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  number integer,
  supplier_id uuid references public.suppliers (id) on delete set null,
  vendor text not null default '' check (length(vendor) <= 120),
  bill_date date not null,
  due_on date,
  ref text not null default '' check (length(ref) <= 60),
  memo text not null default '' check (length(memo) <= 300),
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  total numeric(12, 2) not null default 0,
  paid numeric(12, 2) not null default 0,
  po_id uuid references public.purchase_orders (id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create trigger number_bill before insert on public.bills for each row execute function app.number_row();

create table public.bill_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  bill_id uuid not null references public.bills (id) on delete cascade,
  account_id uuid not null references public.ledger_accounts (id),
  description text not null default '' check (length(description) <= 200),
  amount numeric(12, 2) not null check (amount <> 0)
);

create table public.bill_payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  bill_id uuid not null references public.bills (id) on delete cascade,
  paid_on date not null,
  amount numeric(12, 2) not null check (amount > 0),
  paid_from uuid not null references public.ledger_accounts (id),
  method text not null default 'ach' check (method in ('check', 'ach', 'card', 'cash', 'other')),
  ref text not null default '' check (length(ref) <= 60),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

/* ═══════════════════════ the bank feed and reconciliations ═══════════════════════ */

create table public.bank_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  account_id uuid not null references public.ledger_accounts (id) on delete cascade,
  posted_on date not null,
  description text not null check (length(description) between 1 and 300),
  -- Money in is positive: a deposit, or a payment toward a card.
  amount numeric(12, 2) not null check (amount <> 0),
  ref text not null default '',
  hash text not null,
  status text not null default 'new' check (status in ('new', 'matched', 'added', 'excluded')),
  -- Added: the entry it became. Matched: the journal lines point back at it (one deposit can be many payments).
  entry_id uuid references public.journal_entries (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (account_id, hash)
);
create index bank_lines_new on public.bank_lines (workspace_id, status, posted_on);
alter table public.journal_lines add column bank_line_id uuid references public.bank_lines (id) on delete set null;
create index journal_lines_bank on public.journal_lines (bank_line_id) where bank_line_id is not null;

-- What a description has meant before: "HEB SAN ANTONIO" is supplies.
create table public.bank_rules (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  match text not null check (length(match) between 2 and 60),
  account_id uuid not null references public.ledger_accounts (id) on delete cascade,
  payee text not null default '',
  used integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, match)
);

create table public.reconciliations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  account_id uuid not null references public.ledger_accounts (id) on delete cascade,
  statement_date date not null,
  statement_balance numeric(12, 2) not null,
  cleared_count integer not null default 0,
  done_by uuid default auth.uid(),
  done_at timestamptz not null default now(),
  unique (account_id, statement_date)
);

/* ═══════════════════════ who sees the books ═══════════════════════ */

do $$
declare t text;
begin
  foreach t in array array['books_settings', 'ledger_accounts', 'journal_entries', 'journal_lines', 'expenses', 'bills', 'bill_lines', 'bill_payments', 'bank_lines', 'bank_rules', 'reconciliations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing}''))', t || '_read', t);
  end loop;
  -- What people type in directly; the journal itself changes only through the functions below.
  foreach t in array array['expenses', 'bills', 'bill_lines', 'bill_payments'] loop
    execute format('create policy %I on public.%I for insert to authenticated with check (app.has_role(workspace_id, ''{owner,manager,billing}''))', t || '_add', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing}''))', t || '_change', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.has_role(workspace_id, ''{owner,manager,billing}''))', t || '_remove', t);
    execute format('create trigger audit after insert or update or delete on public.%I for each row execute function app.audit()', t);
  end loop;
end $$;
revoke insert, update, delete on public.books_settings, public.ledger_accounts, public.journal_entries, public.journal_lines, public.bank_lines, public.bank_rules, public.reconciliations from anon, authenticated;
create trigger audit after insert or update or delete on public.books_settings for each row execute function app.audit();
create trigger audit after insert or update or delete on public.ledger_accounts for each row execute function app.audit();
create trigger audit after insert or update or delete on public.reconciliations for each row execute function app.audit();

/* ═══════════════════════ posting ═══════════════════════ */

create or replace function app.acct(p_ws uuid, p_key text) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.id from public.ledger_accounts a where a.workspace_id = p_ws and a.system_key = p_key
$$;

create or replace function app.day_of(p_ws uuid, t timestamptz) returns date
language sql stable security definer set search_path = '' as $$
  select (t at time zone w.timezone)::date from public.workspaces w where w.id = p_ws
$$;

-- Demo builds post everything once at the end instead of row by row.
create or replace function app.books_quiet() returns boolean
language sql stable as $$ select coalesce(current_setting('app.books_quiet', true), '') = 'on' $$;

-- Post what a source should have in the ledger. p_lines: [{account, debit, credit, contact, supplier, memo}].
create or replace function app.post(p_ws uuid, p_source text, p_id uuid, p_day date, p_date date, p_memo text, p_lines jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.books_settings; main public.journal_entries; want jsonb; want_cmp jsonb; have jsonb; delta jsonb; locked boolean; e uuid; d date; bad integer;
begin
  select * into s from public.books_settings where workspace_id = p_ws;
  if s.workspace_id is null then return; end if;
  select count(*) into bad from jsonb_array_elements(coalesce(p_lines, '[]')) x
   where nullif(x ->> 'account', '') is null and coalesce((x ->> 'debit')::numeric, 0) - coalesce((x ->> 'credit')::numeric, 0) <> 0;
  if bad > 0 then raise exception 'The books are missing an account they post to. Restore it in the chart of accounts.'; end if;

  -- What this should post: one line per account and person, nothing before the books start.
  select coalesce(jsonb_agg(jsonb_build_object('a', g.a, 'c', g.c, 'v', g.v, 'n', g.n, 'm', g.m) order by g.a, g.c, g.v), '[]'),
         coalesce(jsonb_agg(jsonb_build_object('a', g.a, 'c', g.c, 'v', g.v, 'n', g.n) order by g.a, g.c, g.v), '[]')
    into want, want_cmp
    from (select (x ->> 'account')::uuid a, nullif(x ->> 'contact', '')::uuid c, nullif(x ->> 'supplier', '')::uuid v,
                 round(sum(coalesce((x ->> 'debit')::numeric, 0) - coalesce((x ->> 'credit')::numeric, 0)), 2) n, max(coalesce(x ->> 'memo', '')) m
            from jsonb_array_elements(coalesce(p_lines, '[]')) x
           where (p_date >= s.start_date or p_source = 'opening') and nullif(x ->> 'account', '') is not null
           group by 1, 2, 3) g
   where g.n <> 0;
  if (select coalesce(sum((x ->> 'n')::numeric), 0) from jsonb_array_elements(want) x) <> 0 then
    raise exception 'Posting % % doesn''t balance', p_source, coalesce(p_id::text, p_day::text);
  end if;

  -- What's there now: the entry and any later changes to it.
  select coalesce(jsonb_agg(jsonb_build_object('a', g.a, 'c', g.c, 'v', g.v, 'n', g.n) order by g.a, g.c, g.v), '[]') into have
    from (select jl.account_id a, jl.contact_id c, jl.supplier_id v, sum(jl.debit - jl.credit) n
            from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
           where je.workspace_id = p_ws and je.source = p_source and (je.source_id = p_id or (p_id is null and je.source_day = p_day))
           group by 1, 2, 3) g
   where g.n <> 0;
  select * into main from public.journal_entries je
   where je.workspace_id = p_ws and je.source = p_source and not je.adjusts and (je.source_id = p_id or (p_id is null and je.source_day = p_day));
  if want_cmp = have and (main.id is null or (main.entry_date = p_date and main.memo = left(p_memo, 300))) then return; end if;

  -- Closed months, reconciled lines and bank matches don't move.
  locked := main.id is not null and (
       (s.closed_through is not null and (main.entry_date <= s.closed_through or p_date <= s.closed_through))
    or exists (select 1 from public.journal_entries je where je.workspace_id = p_ws and je.source = p_source and je.adjusts
                and (je.source_id = p_id or (p_id is null and je.source_day = p_day)))
    or exists (select 1 from public.journal_lines jl where jl.entry_id = main.id and jl.cleared_on is not null));

  if not locked then
    if main.id is not null then delete from public.journal_lines where entry_id = main.id; end if;
    if want = '[]' then
      if main.id is not null then delete from public.journal_entries where id = main.id; end if;
      return;
    end if;
    if main.id is null then
      insert into public.journal_entries (workspace_id, entry_date, memo, source, source_id, source_day)
      values (p_ws, p_date, left(coalesce(p_memo, ''), 300), p_source, p_id, p_day) returning id into e;
    else
      update public.journal_entries set entry_date = p_date, memo = left(coalesce(p_memo, ''), 300) where id = main.id;
      e := main.id;
    end if;
    insert into public.journal_lines (workspace_id, entry_id, account_id, debit, credit, contact_id, supplier_id, memo)
    select p_ws, e, (x ->> 'a')::uuid, greatest((x ->> 'n')::numeric, 0), greatest(-(x ->> 'n')::numeric, 0),
           nullif(x ->> 'c', '')::uuid, nullif(x ->> 'v', '')::uuid, left(coalesce(x ->> 'm', ''), 300)
      from jsonb_array_elements(want) x;
    return;
  end if;

  -- The difference, on its own, on the first day that's still open.
  select jsonb_agg(jsonb_build_object('a', g.a, 'c', g.c, 'v', g.v, 'n', g.n)) into delta
    from (select a, c, v, sum(n) n from (
            select (x ->> 'a')::uuid a, nullif(x ->> 'c', '')::uuid c, nullif(x ->> 'v', '')::uuid v, (x ->> 'n')::numeric n from jsonb_array_elements(want) x
            union all
            select (x ->> 'a')::uuid, nullif(x ->> 'c', '')::uuid, nullif(x ->> 'v', '')::uuid, -(x ->> 'n')::numeric from jsonb_array_elements(have) x) u
           group by 1, 2, 3 having sum(n) <> 0) g;
  if delta is null then return; end if;
  d := greatest(p_date, coalesce(s.closed_through + 1, p_date), s.start_date);
  insert into public.journal_entries (workspace_id, entry_date, memo, source, source_id, source_day, adjusts)
  values (p_ws, d, left('Change to ' || coalesce(nullif(p_memo, ''), main.memo), 300), p_source, p_id, p_day, true) returning id into e;
  insert into public.journal_lines (workspace_id, entry_id, account_id, debit, credit, contact_id, supplier_id)
  select p_ws, e, (x ->> 'a')::uuid, greatest((x ->> 'n')::numeric, 0), greatest(-(x ->> 'n')::numeric, 0), nullif(x ->> 'c', '')::uuid, nullif(x ->> 'v', '')::uuid
    from jsonb_array_elements(delta) x;
end $$;

create or replace function app.person(p_contact uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select nullif(trim(c.first_name || ' ' || c.last_name), '') from public.contacts c where c.id = p_contact), 'a walk-in')
$$;

-- An invoice or sale: owed (or paid) money, income by what was sold, and sales tax.
create or replace function app.post_invoice(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare i public.invoices; lines jsonb; inc numeric; income uuid;
begin
  select * into i from public.invoices where id = p_id;
  if i.id is null or i.kind not in ('invoice', 'sale') or i.status in ('draft', 'void') or i.total = 0 then
    perform app.post(p_ws, 'invoice', p_id, null, coalesce(i.issued_on, current_date), '', '[]');
    return;
  end if;
  -- A balance brought over from the old system was income there: it's opening equity here.
  income := case when i.opening then app.acct(p_ws, 'opening') else app.acct(p_ws, 'income_service') end;
  select coalesce(jsonb_agg(jsonb_build_object('account', g.a, 'credit', g.amt)), '[]'), coalesce(sum(g.amt), 0) into lines, inc
    from (select case when i.opening then income
                      else coalesce(app.acct(p_ws, case l.kind when 'item' then 'income_product' when 'material' then 'income_materials'
                                                               when 'fee' then 'income_fees' when 'membership' then 'income_membership' else 'income_service' end), income) end a,
                 round(sum(l.qty * l.unit_price), 2) amt
            from public.invoice_lines l where l.invoice_id = i.id group by 1) g;
  lines := lines || jsonb_build_array(
    jsonb_build_object('account', app.acct(p_ws, 'ar'), 'debit', i.total, 'contact', i.contact_id),
    jsonb_build_object('account', app.acct(p_ws, 'sales_tax'), 'credit', i.tax),
    -- Cents lost to rounding stay with the income.
    jsonb_build_object('account', income, 'credit', i.total - i.tax - inc));
  perform app.post(p_ws, 'invoice', p_id, null, i.issued_on,
                   case when i.opening then 'Balance brought over, ' else case when i.kind = 'sale' then 'Sale ' else 'Invoice ' end || i.number || ', ' end || app.person(i.contact_id), lines);
end $$;

-- Money in against an invoice: card money waits in clearing for the payout, cash in the drawer,
-- checks until they're deposited, insurers straight to the bank; a write-off is bad debt.
create or replace function app.post_payment(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.payments; i public.invoices;
begin
  select * into p from public.payments where id = p_id;
  if p.id is null then perform app.post(p_ws, 'payment', p_id, null, current_date, '', '[]'); return; end if;
  select * into i from public.invoices where id = p.invoice_id;
  perform app.post(p_ws, 'payment', p_id, null, app.day_of(p_ws, p.received_at),
    case p.method when 'write_off' then 'Written off, invoice ' else 'Payment on invoice ' end || coalesce(i.number::text, '') || ', ' || app.person(i.contact_id),
    jsonb_build_array(
      jsonb_build_object('account', app.acct(p_ws, case p.method when 'card' then 'card_clearing' when 'cash' then 'cash' when 'insurance' then 'checking'
                                                                  when 'write_off' then 'bad_debt' else 'undeposited' end), 'debit', p.amount),
      jsonb_build_object('account', app.acct(p_ws, 'ar'), 'credit', p.amount, 'contact', i.contact_id)));
end $$;

-- An insurer's payment on a claim, deposited when it's adjudicated.
create or replace function app.post_claim(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  select cl.id, cl.number, cl.paid, cl.adjudicated_at, py.name payer into c
    from public.claims cl left join public.payers py on py.id = cl.payer_id where cl.id = p_id;
  if c.id is null or coalesce(c.paid, 0) <= 0 or c.adjudicated_at is null then
    perform app.post(p_ws, 'claim', p_id, null, current_date, '', '[]');
    return;
  end if;
  perform app.post(p_ws, 'claim', p_id, null, app.day_of(p_ws, c.adjudicated_at), 'Insurance payment, claim ' || c.number || coalesce(' from ' || c.payer, ''),
    jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'checking'), 'debit', c.paid),
                      jsonb_build_object('account', app.acct(p_ws, 'income_insurance'), 'credit', c.paid)));
end $$;

-- A restaurant's day of finished orders, as one entry.
create or replace function app.post_orders(p_ws uuid, p_day date)
returns void language plpgsql security definer set search_path = '' as $$
declare tz text; sub numeric; tax numeric; tot numeric; n integer;
begin
  select timezone into tz from public.workspaces where id = p_ws;
  select coalesce(sum(o.subtotal), 0), coalesce(sum(o.tax), 0), coalesce(sum(o.total), 0), count(*) into sub, tax, tot, n
    from public.orders o
   where o.workspace_id = p_ws and o.status = 'completed'
     and o.placed_at >= (p_day::timestamp at time zone tz) and o.placed_at < ((p_day + 1)::timestamp at time zone tz);
  perform app.post(p_ws, 'orders', null, p_day, p_day, n || ' order' || case when n = 1 then '' else 's' end || ', ' || to_char(p_day, 'Mon FMDD'),
    jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'undeposited'), 'debit', tot),
                      jsonb_build_object('account', app.acct(p_ws, 'income_service'), 'credit', tot - tax),
                      jsonb_build_object('account', app.acct(p_ws, 'sales_tax'), 'credit', tax)));
end $$;

-- A day of stock moves at cost: what was used or sold is cost of goods, received stock waits for its bill.
create or replace function app.post_stock(p_ws uuid, p_day date)
returns void language plpgsql security definer set search_path = '' as $$
declare tz text; v_all numeric; v_recv numeric; v_sold numeric; v_lost numeric;
begin
  select timezone into tz from public.workspaces where id = p_ws;
  select coalesce(round(sum(m.qty * i.cost), 2), 0),
         coalesce(round(sum(m.qty * i.cost) filter (where m.reason = 'receive'), 2), 0),
         coalesce(round(sum(m.qty * i.cost) filter (where m.reason in ('sale', 'use', 'job', 'return')), 2), 0),
         coalesce(round(sum(m.qty * i.cost) filter (where m.reason in ('waste', 'adjust', 'count')), 2), 0)
    into v_all, v_recv, v_sold, v_lost
    from public.stock_moves m join public.items i on i.id = m.item_id
   where m.workspace_id = p_ws and m.created_at >= (p_day::timestamp at time zone tz) and m.created_at < ((p_day + 1)::timestamp at time zone tz);
  perform app.post(p_ws, 'stock', null, p_day, p_day, 'Stock in and out, ' || to_char(p_day, 'Mon FMDD'),
    jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'inventory'), 'debit', v_all),
                      jsonb_build_object('account', app.acct(p_ws, 'received_unbilled'), 'credit', v_recv),
                      jsonb_build_object('account', app.acct(p_ws, 'cogs'), 'debit', -v_sold),
                      jsonb_build_object('account', app.acct(p_ws, 'shrinkage'), 'debit', -v_lost)));
end $$;

-- A payroll run once it's approved: wages and the employer's taxes as expenses, what was
-- withheld and owed in taxes as liabilities until they're paid, net pay out of checking.
-- Cash tips were paid by customers, so they're in gross pay but not in the wage expense.
create or replace function app.post_payroll(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.pay_runs; t record;
begin
  select * into r from public.pay_runs where id = p_id;
  if r.id is null or r.status not in ('approved', 'paid') then
    perform app.post(p_ws, 'payroll', p_id, null, coalesce(r.pay_date, current_date), '', '[]');
    return;
  end if;
  select coalesce(sum(s.net - s.reimbursements + s.fit + s.ss + s.medicare + s.addl_medicare + s.pretax + s.post_tax) filter (where s.kind = 'w2'), 0) wages,
         coalesce(sum(s.net - s.reimbursements) filter (where s.kind <> 'w2'), 0) contract,
         coalesce(sum(s.reimbursements), 0) reimb,
         coalesce(sum(s.net), 0) net,
         coalesce(sum(s.fit + s.ss + s.medicare + s.addl_medicare + s.employer_ss + s.employer_medicare), 0) fed,
         coalesce(sum(s.employer_ss + s.employer_medicare + s.futa + s.suta), 0) er,
         coalesce(sum(s.futa + s.suta), 0) unemp,
         coalesce(sum(s.pretax + s.post_tax), 0) ded
    into t from public.pay_stubs s where s.run_id = p_id;
  perform app.post(p_ws, 'payroll', p_id, null, r.pay_date, 'Payroll ' || r.number || ', paid ' || to_char(r.pay_date, 'Mon FMDD'),
    jsonb_build_array(
      jsonb_build_object('account', app.acct(p_ws, 'wages'), 'debit', t.wages),
      jsonb_build_object('account', app.acct(p_ws, 'contract_labor'), 'debit', t.contract),
      jsonb_build_object('account', app.acct(p_ws, 'reimbursements'), 'debit', t.reimb),
      jsonb_build_object('account', app.acct(p_ws, 'payroll_tax_expense'), 'debit', t.er),
      jsonb_build_object('account', app.acct(p_ws, 'checking'), 'credit', t.net),
      jsonb_build_object('account', app.acct(p_ws, 'payroll_taxes'), 'credit', t.fed),
      jsonb_build_object('account', app.acct(p_ws, 'unemployment'), 'credit', t.unemp),
      jsonb_build_object('account', app.acct(p_ws, 'deductions'), 'credit', t.ded)));
end $$;

create or replace function app.post_expense(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare x public.expenses;
begin
  select * into x from public.expenses where id = p_id;
  if x.id is null then perform app.post(p_ws, 'expense', p_id, null, current_date, '', '[]'); return; end if;
  perform app.post(p_ws, 'expense', p_id, null, x.spent_on, coalesce(nullif(x.payee, ''), 'Expense') || coalesce(': ' || nullif(x.memo, ''), ''),
    jsonb_build_array(jsonb_build_object('account', x.account_id, 'debit', x.amount, 'supplier', x.supplier_id),
                      jsonb_build_object('account', x.paid_from, 'credit', x.amount)));
end $$;

create or replace function app.post_bill(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.bills; lines jsonb;
begin
  select * into b from public.bills where id = p_id;
  if b.id is null or b.status = 'void' then perform app.post(p_ws, 'bill', p_id, null, coalesce(b.bill_date, current_date), '', '[]'); return; end if;
  select coalesce(jsonb_agg(jsonb_build_object('account', l.account_id, 'debit', l.amount, 'memo', l.description)), '[]') into lines from public.bill_lines l where l.bill_id = p_id;
  lines := lines || jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'ap'), 'credit', b.total, 'supplier', b.supplier_id));
  perform app.post(p_ws, 'bill', p_id, null, b.bill_date, 'Bill ' || b.number || ' from ' || coalesce(nullif(b.vendor, ''), 'a vendor') || coalesce(' (' || nullif(b.ref, '') || ')', ''), lines);
end $$;

create or replace function app.post_bill_payment(p_ws uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare bp public.bill_payments; b public.bills;
begin
  select * into bp from public.bill_payments where id = p_id;
  if bp.id is null then perform app.post(p_ws, 'bill_payment', p_id, null, current_date, '', '[]'); return; end if;
  select * into b from public.bills where id = bp.bill_id;
  perform app.post(p_ws, 'bill_payment', p_id, null, bp.paid_on, 'Paid bill ' || b.number || ' to ' || coalesce(nullif(b.vendor, ''), 'a vendor'),
    jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'ap'), 'debit', bp.amount, 'supplier', b.supplier_id),
                      jsonb_build_object('account', bp.paid_from, 'credit', bp.amount)));
end $$;

/* ═══════════════════════ posting as things happen ═══════════════════════ */

create or replace function app.books_on(p_ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not app.books_quiet() and exists (select 1 from public.books_settings s where s.workspace_id = p_ws)
$$;

create or replace function app.on_invoice() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.invoices := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) then perform app.post_invoice(r.workspace_id, r.id); end if;
  return null;
end $$;
create trigger books after insert or update or delete on public.invoices for each row execute function app.on_invoice();

create or replace function app.on_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.payments := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) then perform app.post_payment(r.workspace_id, r.id); end if;
  return null;
end $$;
create trigger books after insert or update or delete on public.payments for each row execute function app.on_payment();

create or replace function app.on_claim() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.claims := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) and (tg_op <> 'UPDATE' or new.paid is distinct from old.paid or new.adjudicated_at is distinct from old.adjudicated_at) then
    perform app.post_claim(r.workspace_id, r.id);
  end if;
  return null;
end $$;
create trigger books after insert or update or delete on public.claims for each row execute function app.on_claim();

create or replace function app.on_order() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.orders := case when tg_op = 'DELETE' then old else new end;
begin
  if not app.books_on(r.workspace_id) then return null; end if;
  perform app.post_orders(r.workspace_id, app.day_of(r.workspace_id, r.placed_at));
  if tg_op = 'UPDATE' and app.day_of(r.workspace_id, old.placed_at) <> app.day_of(r.workspace_id, new.placed_at) then
    perform app.post_orders(r.workspace_id, app.day_of(r.workspace_id, old.placed_at));
  end if;
  return null;
end $$;
create trigger books after insert or update of status, subtotal, tax, total, placed_at or delete on public.orders for each row execute function app.on_order();

create or replace function app.on_stock_move() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.stock_moves := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) then perform app.post_stock(r.workspace_id, app.day_of(r.workspace_id, r.created_at)); end if;
  return null;
end $$;
create trigger books after insert or update or delete on public.stock_moves for each row execute function app.on_stock_move();

create or replace function app.on_pay_run() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.pay_runs := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) then perform app.post_payroll(r.workspace_id, r.id); end if;
  return null;
end $$;
create trigger books after insert or update of status, pay_date or delete on public.pay_runs for each row execute function app.on_pay_run();

-- Expenses and bills check their accounts make sense before they post.
create or replace function app.check_spend() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; f public.ledger_accounts;
begin
  if not exists (select 1 from public.books_settings where workspace_id = new.workspace_id) then raise exception 'Set up the books first'; end if;
  if tg_table_name = 'expenses' then
    select * into a from public.ledger_accounts where id = new.account_id and workspace_id = new.workspace_id;
    select * into f from public.ledger_accounts where id = new.paid_from and workspace_id = new.workspace_id;
    if a.id is null or f.id is null then raise exception 'Pick an account from this business''s books'; end if;
    if f.detail not in ('bank', 'cash', 'clearing', 'credit_card', 'equity', 'loan') then raise exception 'Pay from a bank account, a card, cash or the owner'; end if;
    if a.id = f.id then raise exception 'What it''s for and where the money came from can''t be the same account'; end if;
  elsif tg_table_name = 'bill_lines' then
    if not exists (select 1 from public.ledger_accounts where id = new.account_id and workspace_id = new.workspace_id) then raise exception 'Pick an account from this business''s books'; end if;
  elsif tg_table_name = 'bill_payments' then
    if not exists (select 1 from public.ledger_accounts where id = new.paid_from and workspace_id = new.workspace_id and detail in ('bank', 'cash', 'credit_card', 'equity')) then
      raise exception 'Pay from a bank account, a card, cash or the owner';
    end if;
  end if;
  return new;
end $$;
create trigger check_spend before insert or update on public.expenses for each row execute function app.check_spend();
create trigger check_spend before insert or update on public.bill_lines for each row execute function app.check_spend();
create trigger check_spend before insert or update on public.bill_payments for each row execute function app.check_spend();

create or replace function app.on_expense() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.expenses := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) then perform app.post_expense(r.workspace_id, r.id); end if;
  return null;
end $$;
create trigger books after insert or update or delete on public.expenses for each row execute function app.on_expense();

-- A bill's total and status follow its lines and payments.
create or replace function app.bill_refresh(p_bill uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.bills b
     set total = coalesce((select sum(l.amount) from public.bill_lines l where l.bill_id = b.id), 0),
         paid = coalesce((select sum(p.amount) from public.bill_payments p where p.bill_id = b.id), 0)
   where b.id = p_bill;
  update public.bills b set status = case when b.status = 'void' then 'void' when b.total > 0 and b.paid >= b.total then 'paid' else 'open' end where b.id = p_bill;
end $$;

create or replace function app.on_bill_part() returns trigger
language plpgsql security definer set search_path = '' as $$
declare bid uuid := case when tg_op = 'DELETE' then old.bill_id else new.bill_id end;
        ws uuid := case when tg_op = 'DELETE' then old.workspace_id else new.workspace_id end;
        pid uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  perform app.bill_refresh(bid);
  if tg_table_name = 'bill_payments' and app.books_on(ws) then perform app.post_bill_payment(ws, pid); end if;
  return null;
end $$;
create trigger bill_lines_total after insert or update or delete on public.bill_lines for each row execute function app.on_bill_part();
create trigger bill_payments_total after insert or update or delete on public.bill_payments for each row execute function app.on_bill_part();

create or replace function app.on_bill() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.bills := case when tg_op = 'DELETE' then old else new end;
begin
  if app.books_on(r.workspace_id) then perform app.post_bill(r.workspace_id, r.id); end if;
  return null;
end $$;
create trigger books after insert or update or delete on public.bills for each row execute function app.on_bill();

-- The accounts the books post to by themselves can be renamed, not taken away.
create or replace function app.guard_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.system_key is not null and exists (select 1 from public.workspaces w where w.id = old.workspace_id) then raise exception '% is used by the books and can''t be removed', old.name; end if;
    return old;
  end if;
  if new.system_key is distinct from old.system_key or new.type <> old.type or (old.system_key is not null and new.detail <> old.detail) then
    raise exception 'That account''s kind can''t change';
  end if;
  if old.system_key is not null and old.active and not new.active then raise exception '% is used by the books and stays active', old.name; end if;
  return new;
end $$;
create trigger guard_account before update or delete on public.ledger_accounts for each row execute function app.guard_account();

/* ═══════════════════════ setting the books up ═══════════════════════ */

-- A plain chart of accounts in each trade's words. Owners add their own.
create or replace function app.books_chart(p_ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces;
begin
  select * into w from public.workspaces where id = p_ws;
  insert into public.ledger_accounts (workspace_id, code, name, type, detail, system_key, description)
  select p_ws, x.code, x.name, x.type, x.detail, x.k, coalesce(x.d, '')
    from (values
      ('1000', 'Checking', 'asset', 'bank', 'checking', 'The business bank account.'),
      ('1020', 'Cash on hand', 'asset', 'cash', 'cash', 'The cash drawer.'),
      ('1040', 'Undeposited funds', 'asset', 'clearing', 'undeposited', 'Checks and other payments waiting to be deposited.'),
      ('1050', 'Card payments clearing', 'asset', 'clearing', 'card_clearing', 'Card payments until the processor pays them out to the bank.'),
      ('1200', 'Accounts receivable', 'asset', 'receivable', 'ar', 'What customers owe.'),
      ('1300', 'Inventory', 'asset', 'inventory', 'inventory', 'Stock on hand, at cost.'),
      ('1500', case when w.industry in ('contractor', 'oil_gas', 'home_services', 'auto') then 'Trucks and equipment' else 'Equipment' end, 'asset', 'fixed_asset', null, null),
      ('2000', 'Accounts payable', 'liability', 'payable', 'ap', 'Bills from vendors not yet paid.'),
      ('2050', 'Stock received, not yet billed', 'liability', 'other_liability', 'received_unbilled', 'Stock that came in before its bill was entered.'),
      ('2100', 'Business credit card', 'liability', 'credit_card', 'credit_card', null),
      ('2200', 'Sales tax payable', 'liability', 'sales_tax', 'sales_tax', 'Sales tax collected and not yet paid to the state.'),
      ('2300', 'Payroll taxes payable', 'liability', 'payroll', 'payroll_taxes', 'Federal withholding, Social Security and Medicare until they''re deposited.'),
      ('2310', 'Unemployment taxes payable', 'liability', 'payroll', 'unemployment', 'FUTA and state unemployment until they''re paid.'),
      ('2320', 'Payroll deductions payable', 'liability', 'payroll', 'deductions', 'Benefits and other deductions held from pay.'),
      ('2700', 'Loans', 'liability', 'loan', null, null),
      ('3000', 'Owner''s equity', 'equity', 'equity', 'owner_equity', 'What the owner put in.'),
      ('3100', 'Owner''s draws', 'equity', 'draws', 'draws', 'What the owner took out.'),
      ('3900', 'Opening balance equity', 'equity', 'equity', 'opening', 'Balances brought in when the books started.'),
      ('4000', case w.industry when 'clinic' then 'Patient service income' when 'restaurant' then 'Food and drink sales' when 'contractor' then 'Job income'
                               when 'home_services' then 'Service call income' when 'oil_gas' then 'Field service income' when 'auto' then 'Labor income' else 'Service income' end,
               'income', 'income', 'income_service', null),
      ('4010', 'Insurance payments', 'income', 'income', 'income_insurance', 'What insurers paid on claims.'),
      ('4100', 'Product sales', 'income', 'income', 'income_product', null),
      ('4200', 'Materials billed', 'income', 'income', 'income_materials', null),
      ('4300', case when w.industry = 'wellness' then 'Membership dues' else 'Memberships and plans' end, 'income', 'income', 'income_membership', null),
      ('4400', 'Fees and charges', 'income', 'income', 'income_fees', null),
      ('4800', 'Other income', 'income', 'other_income', 'income_other', null),
      ('5000', case when w.industry = 'restaurant' then 'Food and drink costs' when w.industry in ('contractor', 'home_services') then 'Materials used on jobs' else 'Cost of goods sold' end,
               'expense', 'cogs', 'cogs', 'Stock used or sold, at cost.'),
      ('5100', 'Waste and shrinkage', 'expense', 'cogs', 'shrinkage', 'Stock thrown out, lost or counted short.'),
      ('6000', 'Wages', 'expense', 'expense', 'wages', null),
      ('6010', 'Payroll taxes', 'expense', 'expense', 'payroll_tax_expense', 'The employer''s share of payroll taxes.'),
      ('6020', 'Reimbursements', 'expense', 'expense', 'reimbursements', null),
      ('6030', 'Contract labor', 'expense', 'expense', 'contract_labor', 'Pay to 1099 contractors.'),
      ('6100', 'Rent', 'expense', 'expense', null, null),
      ('6150', 'Utilities', 'expense', 'expense', null, null),
      ('6200', case w.industry when 'clinic' then 'Medical supplies' when 'restaurant' then 'Paper goods and supplies' when 'oil_gas' then 'Chemicals and supplies' else 'Supplies' end, 'expense', 'expense', 'supplies', null),
      ('6250', 'Insurance', 'expense', 'expense', null, null),
      ('6300', 'Software and subscriptions', 'expense', 'expense', null, null),
      ('6350', 'Advertising', 'expense', 'expense', null, null),
      ('6400', case when w.industry in ('contractor', 'oil_gas', 'home_services') then 'Fuel and vehicles' else 'Vehicle and travel' end, 'expense', 'expense', null, null),
      ('6450', 'Repairs and maintenance', 'expense', 'expense', null, null),
      ('6500', 'Professional fees', 'expense', 'expense', null, 'Accountant, lawyer, billing service.'),
      ('6550', 'Card processing fees', 'expense', 'expense', 'card_fees', null),
      ('6600', 'Bank fees', 'expense', 'expense', 'bank_fees', null),
      ('6650', 'Meals', 'expense', 'expense', null, null),
      ('6750', 'Licenses and permits', 'expense', 'expense', null, null),
      ('6800', 'Phone and internet', 'expense', 'expense', null, null),
      ('6900', 'Bad debt', 'expense', 'expense', 'bad_debt', 'Balances written off.'),
      ('6990', 'Other expenses', 'expense', 'expense', 'other_expense', null),
      ('8000', 'Interest', 'expense', 'other_expense', null, null)
    ) as x(code, name, type, detail, k, d)
   where not exists (select 1 from public.ledger_accounts a where a.workspace_id = p_ws and (a.code = x.code or a.system_key = x.k))
     and (x.k is distinct from 'income_insurance' or w.industry = 'clinic')
     and (x.k is distinct from 'income_materials' or w.industry in ('contractor', 'home_services', 'auto', 'oil_gas'))
     and (x.k is distinct from 'income_membership' or w.industry in ('wellness', 'salon', 'clinic'));
  -- The ones a trade doesn't use still exist, so posting never fails: just kept out of the way.
  insert into public.ledger_accounts (workspace_id, code, name, type, detail, system_key, active)
  select p_ws, x.code, x.name, 'income', 'income', x.k, false
    from (values ('4010', 'Insurance payments', 'income_insurance'), ('4200', 'Materials billed', 'income_materials'), ('4300', 'Memberships and plans', 'income_membership')) x(code, name, k)
   where not exists (select 1 from public.ledger_accounts a where a.workspace_id = p_ws and (a.code = x.code or a.system_key = x.k));
end $$;

-- Everything since the books started, posted again from what happened.
create or replace function app.books_post_all(p_ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.books_settings; w public.workspaces; t0 timestamptz; r record;
begin
  select * into s from public.books_settings where workspace_id = p_ws;
  select * into w from public.workspaces where id = p_ws;
  t0 := s.start_date::timestamp at time zone w.timezone;
  for r in select id from public.invoices where workspace_id = p_ws and issued_on >= s.start_date order by issued_on loop perform app.post_invoice(p_ws, r.id); end loop;
  for r in select id from public.payments where workspace_id = p_ws and received_at >= t0 order by received_at loop perform app.post_payment(p_ws, r.id); end loop;
  for r in select id from public.claims where workspace_id = p_ws and adjudicated_at >= t0 and paid > 0 loop perform app.post_claim(p_ws, r.id); end loop;
  for r in select distinct (o.placed_at at time zone w.timezone)::date d from public.orders o where o.workspace_id = p_ws and o.placed_at >= t0 loop perform app.post_orders(p_ws, r.d); end loop;
  for r in select distinct (m.created_at at time zone w.timezone)::date d from public.stock_moves m where m.workspace_id = p_ws and m.created_at >= t0 loop perform app.post_stock(p_ws, r.d); end loop;
  for r in select id from public.pay_runs where workspace_id = p_ws and status in ('approved', 'paid') and pay_date >= s.start_date loop perform app.post_payroll(p_ws, r.id); end loop;
  for r in select id from public.expenses where workspace_id = p_ws loop perform app.post_expense(p_ws, r.id); end loop;
  for r in select id from public.bills where workspace_id = p_ws loop perform app.post_bill(p_ws, r.id); end loop;
  for r in select id from public.bill_payments where workspace_id = p_ws loop perform app.post_bill_payment(p_ws, r.id); end loop;
end $$;

-- What the business had the day before the books start: what's owed to it from
-- before (from its own invoices), stock at cost, and what the owner types in.
create or replace function app.post_opening(p_ws uuid, p_opening jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.books_settings; w public.workspaces; t0 timestamptz; lines jsonb := '[]'; ar jsonb; inv numeric; k text; amt numeric; side text;
begin
  select * into s from public.books_settings where workspace_id = p_ws;
  select * into w from public.workspaces where id = p_ws;
  t0 := s.start_date::timestamp at time zone w.timezone;
  -- Owed on older invoices, as of the start, person by person.
  select coalesce(jsonb_agg(jsonb_build_object('account', app.acct(p_ws, 'ar'), 'debit', x.owed, 'contact', x.contact_id)), '[]') into ar
    from (select i.contact_id, sum(i.total - coalesce((select sum(p.amount) from public.payments p where p.invoice_id = i.id and p.received_at < t0), 0)) owed
            from public.invoices i
           where i.workspace_id = p_ws and i.kind in ('invoice', 'sale') and i.status not in ('draft', 'void') and i.issued_on < s.start_date
           group by 1) x
   where x.owed > 0;
  -- Stock at cost on the start date: what's on hand now, less what's moved since.
  select coalesce(round(sum(i.on_hand * i.cost), 2), 0) - coalesce((select round(sum(m.qty * it.cost), 2) from public.stock_moves m join public.items it on it.id = m.item_id
                                                                     where m.workspace_id = p_ws and m.created_at >= t0), 0)
    into inv from public.items i where i.workspace_id = p_ws and i.active;
  lines := ar || jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'inventory'), 'debit', greatest(inv, 0)));
  -- Balances the owner typed in: money in the bank, owed on cards and loans, sales tax not yet paid.
  for k, amt in select key, round(value::numeric, 2) from jsonb_each_text(coalesce(p_opening, '{}')) where value ~ '^-?[0-9]+(\.[0-9]+)?$' loop
    side := case when k in ('checking', 'cash', 'savings') then 'debit' else 'credit' end;
    if app.acct(p_ws, k) is not null then
      lines := lines || jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, k), side, amt));
    elsif k = 'loans' then
      lines := lines || jsonb_build_array(jsonb_build_object('account', (select id from public.ledger_accounts where workspace_id = p_ws and code = '2700'), 'credit', amt));
    end if;
  end loop;
  -- The rest is the owner's.
  lines := lines || jsonb_build_array(jsonb_build_object('account', app.acct(p_ws, 'opening'),
    'credit', (select coalesce(sum(coalesce((x ->> 'debit')::numeric, 0) - coalesce((x ->> 'credit')::numeric, 0)), 0) from jsonb_array_elements(lines) x)));
  perform app.post(p_ws, 'opening', null, s.start_date - 1, s.start_date - 1, 'Opening balances', lines);
  -- Money in the bank and owed on cards on day one is what the statements said: already cleared.
  update public.journal_lines jl set cleared_on = s.start_date - 1
    from public.journal_entries je, public.ledger_accounts a
   where je.id = jl.entry_id and a.id = jl.account_id and je.workspace_id = p_ws and je.source = 'opening' and a.detail in ('bank', 'credit_card');
end $$;

create or replace function public.books_setup(p_ws uuid, p_start date, p_opening jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; today date;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can set up the books'; end if;
  if exists (select 1 from public.books_settings where workspace_id = p_ws) then raise exception 'The books are already set up'; end if;
  today := (now() at time zone w.timezone)::date;
  if p_start > today then raise exception 'Start the books today or earlier'; end if;
  if p_start < today - 731 then raise exception 'Start the books within the last two years'; end if;
  perform app.books_chart(p_ws);
  insert into public.books_settings (workspace_id, start_date) values (p_ws, p_start);
  perform app.post_opening(p_ws, p_opening);
  perform app.books_post_all(p_ws);
end $$;

-- Close the books through a date: nothing on or before it changes after.
create or replace function public.books_close(p_ws uuid, p_through date)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.books_settings; w public.workspaces;
begin
  select * into s from public.books_settings where workspace_id = p_ws;
  select * into w from public.workspaces where id = p_ws;
  if s.workspace_id is null or not app.has_role(p_ws, '{owner,manager}') then raise exception 'Only an owner or manager can close the books'; end if;
  if p_through is not null and p_through >= (now() at time zone w.timezone)::date then raise exception 'Close through a day that''s already over'; end if;
  if p_through is not null and p_through < s.start_date - 1 then raise exception 'That''s before the books started'; end if;
  update public.books_settings set closed_through = p_through where workspace_id = p_ws;
end $$;

-- Start over: everything the books posted is cleared and posted again from the new start date.
create or replace function public.books_restart(p_ws uuid, p_start date, p_opening jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner}') then raise exception 'Only the owner can start the books over'; end if;
  if not exists (select 1 from public.books_settings where workspace_id = p_ws) then raise exception 'The books aren''t set up yet'; end if;
  update public.bank_lines set status = 'new', entry_id = null where workspace_id = p_ws;
  delete from public.reconciliations where workspace_id = p_ws;
  delete from public.journal_entries where workspace_id = p_ws and source not in ('manual');
  update public.journal_lines set cleared_on = null, reconciliation_id = null where workspace_id = p_ws;
  update public.books_settings set start_date = p_start, closed_through = null where workspace_id = p_ws;
  perform app.post_opening(p_ws, p_opening);
  perform app.books_post_all(p_ws);
end $$;

/* ═══════════════════════ entries by hand ═══════════════════════ */

-- An accountant's adjusting entry, or anything else the automatic posting doesn't cover.
-- p_lines: [{account, debit, credit, memo, contact}]
create or replace function public.journal_save(p_ws uuid, p_date date, p_memo text, p_lines jsonb, p_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s public.books_settings; e public.journal_entries; id uuid; n integer;
begin
  select * into s from public.books_settings where workspace_id = p_ws;
  if s.workspace_id is null or not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t make journal entries'; end if;
  if p_date < s.start_date then raise exception 'That''s before the books started'; end if;
  if s.closed_through is not null and p_date <= s.closed_through then raise exception 'The books are closed through %', to_char(s.closed_through, 'Mon FMDD, YYYY'); end if;
  select count(*) into n from jsonb_array_elements(p_lines) x
   where not exists (select 1 from public.ledger_accounts a where a.id = nullif(x ->> 'account', '')::uuid and a.workspace_id = p_ws);
  if n > 0 then raise exception 'Every line needs an account from these books'; end if;
  if jsonb_array_length(p_lines) < 2 then raise exception 'An entry needs at least two lines'; end if;
  if (select sum(coalesce((x ->> 'debit')::numeric, 0) - coalesce((x ->> 'credit')::numeric, 0)) from jsonb_array_elements(p_lines) x) <> 0 then
    raise exception 'Debits and credits have to be equal';
  end if;
  if p_id is not null then
    select * into e from public.journal_entries where id = p_id and workspace_id = p_ws;
    if e.id is null or e.source <> 'manual' then raise exception 'Only entries made by hand can be changed here'; end if;
    if s.closed_through is not null and e.entry_date <= s.closed_through then raise exception 'That entry is in a closed month'; end if;
    if exists (select 1 from public.journal_lines where entry_id = e.id and cleared_on is not null) then raise exception 'That entry has been matched to the bank; undo the match first'; end if;
    delete from public.journal_lines where entry_id = e.id;
    update public.journal_entries set entry_date = p_date, memo = left(coalesce(p_memo, ''), 300) where id = e.id;
    id := e.id;
  else
    insert into public.journal_entries (workspace_id, entry_date, memo, source) values (p_ws, p_date, left(coalesce(p_memo, ''), 300), 'manual') returning journal_entries.id into id;
  end if;
  insert into public.journal_lines (workspace_id, entry_id, account_id, debit, credit, memo, contact_id)
  select p_ws, id, (x ->> 'account')::uuid, round(coalesce((x ->> 'debit')::numeric, 0), 2), round(coalesce((x ->> 'credit')::numeric, 0), 2), left(coalesce(x ->> 'memo', ''), 300),
         (select c.id from public.contacts c where c.id = nullif(x ->> 'contact', '')::uuid and c.workspace_id = p_ws)
    from jsonb_array_elements(p_lines) x
   where coalesce((x ->> 'debit')::numeric, 0) <> 0 or coalesce((x ->> 'credit')::numeric, 0) <> 0;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), case when p_id is null then 'insert' else 'update' end, 'journal_entries', id::text, null);
  return id;
end $$;

create or replace function public.journal_delete(p_entry uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare e public.journal_entries; s public.books_settings;
begin
  select * into e from public.journal_entries where id = p_entry;
  if e.id is null or not app.has_role(e.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  if e.source <> 'manual' then raise exception 'Only entries made by hand can be deleted; change what they came from instead'; end if;
  select * into s from public.books_settings where workspace_id = e.workspace_id;
  if s.closed_through is not null and e.entry_date <= s.closed_through then raise exception 'That entry is in a closed month'; end if;
  if exists (select 1 from public.journal_lines where entry_id = e.id and cleared_on is not null) then raise exception 'That entry has been matched to the bank; undo the match first'; end if;
  delete from public.journal_entries where id = e.id;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (e.workspace_id, auth.uid(), 'delete', 'journal_entries', e.id::text, null);
end $$;

-- Add or change an account in the chart.
create or replace function public.account_save(p_ws uuid, p_data jsonb, p_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; id uuid; t text; d text;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t change the chart of accounts'; end if;
  if not exists (select 1 from public.books_settings where workspace_id = p_ws) then raise exception 'Set up the books first'; end if;
  d := p_data ->> 'detail';
  t := case when d in ('bank', 'cash', 'clearing', 'receivable', 'inventory', 'fixed_asset', 'other_asset') then 'asset'
            when d in ('credit_card', 'payable', 'sales_tax', 'payroll', 'loan', 'other_liability') then 'liability'
            when d in ('equity', 'draws') then 'equity' when d in ('income', 'other_income') then 'income'
            when d in ('cogs', 'expense', 'other_expense') then 'expense' end;
  if p_id is null then
    if t is null then raise exception 'Pick what kind of account it is'; end if;
    insert into public.ledger_accounts (workspace_id, code, name, type, detail, description, last4)
    values (p_ws, p_data ->> 'code', trim(p_data ->> 'name'), t, d, coalesce(p_data ->> 'description', ''), nullif(p_data ->> 'last4', ''))
    returning ledger_accounts.id into id;
  else
    select * into a from public.ledger_accounts where id = p_id and workspace_id = p_ws;
    if a.id is null then raise exception 'No such account'; end if;
    update public.ledger_accounts
       set code = coalesce(nullif(p_data ->> 'code', ''), code), name = coalesce(nullif(trim(p_data ->> 'name'), ''), name),
           description = coalesce(p_data ->> 'description', description), last4 = case when p_data ? 'last4' then nullif(p_data ->> 'last4', '') else last4 end,
           active = coalesce((p_data ->> 'active')::boolean, active)
     where ledger_accounts.id = p_id;
    id := p_id;
  end if;
  return id;
end $$;

/* ═══════════════════════ reports ═══════════════════════ */

create or replace function app.books_reader(p_ws uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t see the books'; end if;
  if not exists (select 1 from public.books_settings where workspace_id = p_ws) then raise exception 'The books aren''t set up yet'; end if;
end $$;

-- Each account's movement over a stretch of days, debits less credits.
create or replace function app.moved(p_ws uuid, p_from date, p_to date)
returns table (account_id uuid, net numeric)
language sql stable security definer set search_path = '' as $$
  select jl.account_id, sum(jl.debit - jl.credit) from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
   where je.workspace_id = p_ws and je.entry_date between p_from and p_to group by 1
$$;

-- Profit and loss for a stretch of days, beside the stretch just before it.
create or replace function public.books_pnl(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pf date; pt date; months integer; result jsonb;
begin
  perform app.books_reader(p_ws);
  if p_to < p_from or p_to - p_from > 400 then raise exception 'Pick up to about a year at a time'; end if;
  -- From the first of a month: the same stretch one period back (this month so far beside last month
  -- to the same day, a quarter beside the quarter before). Anything else: the same number of days before.
  if extract(day from p_from) = 1 then
    months := (extract(year from p_to) * 12 + extract(month from p_to)) - (extract(year from p_from) * 12 + extract(month from p_from)) + 1;
    pf := (p_from - make_interval(months => months))::date;
    pt := case when p_to = (date_trunc('month', p_to) + interval '1 month - 1 day')::date
               then (date_trunc('month', p_to - make_interval(months => months)) + interval '1 month - 1 day')::date
               else (p_to - make_interval(months => months))::date end;
  else
    pt := p_from - 1;
    pf := p_from - (p_to - p_from + 1);
  end if;
  select jsonb_build_object('from', p_from, 'to', p_to, 'prior_from', pf, 'prior_to', pt,
    'rows', coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'detail', a.detail,
                                                  'amount', round(coalesce(c.net, 0) * case when a.type = 'income' then -1 else 1 end, 2),
                                                  'prior', round(coalesce(p.net, 0) * case when a.type = 'income' then -1 else 1 end, 2)) order by a.code), '[]'))
    into result
    from public.ledger_accounts a
    left join app.moved(p_ws, p_from, p_to) c on c.account_id = a.id
    left join app.moved(p_ws, pf, pt) p on p.account_id = a.id
   where a.workspace_id = p_ws and a.type in ('income', 'expense') and (coalesce(c.net, 0) <> 0 or coalesce(p.net, 0) <> 0);
  return result;
end $$;

-- What the business has and owes on a day. This year's profit and earlier years' are shown as their own lines.
create or replace function public.books_balance(p_ws uuid, p_at date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare y0 date := date_trunc('year', p_at)::date; result jsonb;
begin
  perform app.books_reader(p_ws);
  with bal as (
    select jl.account_id, sum(jl.debit - jl.credit) net from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
     where je.workspace_id = p_ws and je.entry_date <= p_at group by 1),
  pl as (
    select coalesce(-sum(b.net) filter (where je_year), 0) this_year, coalesce(-sum(b.net) filter (where not je_year), 0) earlier
      from (select jl.account_id, je.entry_date >= y0 je_year, sum(jl.debit - jl.credit) net
              from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id join public.ledger_accounts a on a.id = jl.account_id
             where je.workspace_id = p_ws and je.entry_date <= p_at and a.type in ('income', 'expense') group by 1, 2) b)
  select jsonb_build_object('at', p_at,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type, 'detail', a.detail,
                                                          'amount', round(b.net * case when a.type = 'asset' then 1 else -1 end, 2)) order by a.code)
                        from public.ledger_accounts a join bal b on b.account_id = a.id
                       where a.workspace_id = p_ws and a.type in ('asset', 'liability', 'equity') and b.net <> 0), '[]'),
    'net_income', (select round(this_year, 2) from pl), 'retained', (select round(earlier, 2) from pl))
    into result;
  return result;
end $$;

-- Every account's balance on a day, debits beside credits: they have to add up the same.
create or replace function public.books_trial(p_ws uuid, p_at date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare y0 date := date_trunc('year', p_at)::date; result jsonb;
begin
  perform app.books_reader(p_ws);
  with bal as (
    select a.id, a.code, a.name, a.type,
           sum(jl.debit - jl.credit) filter (where a.type in ('asset', 'liability', 'equity') or je.entry_date >= y0) net
      from public.ledger_accounts a join public.journal_lines jl on jl.account_id = a.id join public.journal_entries je on je.id = jl.entry_id
     where a.workspace_id = p_ws and je.entry_date <= p_at group by 1, 2, 3, 4),
  earlier as (
    select coalesce(sum(jl.debit - jl.credit), 0) net from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
      join public.ledger_accounts a on a.id = jl.account_id
     where je.workspace_id = p_ws and je.entry_date < y0 and a.type in ('income', 'expense'))
  select jsonb_build_object('at', p_at,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'type', b.type,
                                                          'debit', greatest(round(b.net, 2), 0), 'credit', greatest(-round(b.net, 2), 0)) order by b.code)
                        from bal b where coalesce(b.net, 0) <> 0), '[]'),
    'retained', (select round(-net, 2) from earlier))
    into result;
  return result;
end $$;

-- An account's detail: every line, oldest first, with what it started at.
create or replace function public.books_ledger(p_ws uuid, p_account uuid, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; opening numeric; result jsonb; since date;
begin
  perform app.books_reader(p_ws);
  select * into a from public.ledger_accounts where id = p_account and workspace_id = p_ws;
  if a.id is null then raise exception 'No such account'; end if;
  -- Income and expenses start each year at zero.
  since := case when a.type in ('income', 'expense') then date_trunc('year', p_from)::date else date '1900-01-01' end;
  select coalesce(sum(jl.debit - jl.credit), 0) into opening from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
   where jl.account_id = p_account and je.entry_date >= since and je.entry_date < p_from;
  select jsonb_build_object(
    'account', jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type, 'detail', a.detail, 'description', a.description, 'system', a.system_key is not null, 'active', a.active, 'last4', a.last4),
    'from', p_from, 'to', p_to, 'opening', opening,
    'lines', coalesce((select jsonb_agg(x order by x.date, x.number, x.id) from (
        select jl.id, je.entry_date date, je.number, je.id entry, je.source, je.source_id, je.memo, jl.memo line_memo, jl.debit, jl.credit, jl.cleared_on, jl.reconciliation_id,
               nullif(trim(c.first_name || ' ' || c.last_name), '') contact, s.name supplier
          from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
          left join public.contacts c on c.id = jl.contact_id left join public.suppliers s on s.id = jl.supplier_id
         where jl.account_id = p_account and je.entry_date between p_from and p_to
         order by je.entry_date, je.number limit 3000) x), '[]'))
    into result;
  return result;
end $$;

-- Every line of every entry in a stretch of days: the general ledger, for the accountant's own software.
create or replace function public.books_lines(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.books_reader(p_ws);
  if p_to < p_from or p_to - p_from > 800 then raise exception 'Pick up to two years at a time'; end if;
  return coalesce((select jsonb_agg(x) from (
    select je.entry_date date, je.number, je.source, a.code, a.name account, jl.debit, jl.credit, coalesce(nullif(jl.memo, ''), je.memo) memo
      from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id join public.ledger_accounts a on a.id = jl.account_id
     where je.workspace_id = p_ws and je.entry_date between p_from and p_to
     order by je.entry_date, je.number, jl.debit desc, a.code
     limit 100000) x), '[]');
end $$;

-- One entry, every line.
create or replace function public.books_entry(p_entry uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e public.journal_entries;
begin
  select * into e from public.journal_entries where id = p_entry;
  if e.id is null then raise exception 'No such entry'; end if;
  perform app.books_reader(e.workspace_id);
  return to_jsonb(e) || jsonb_build_object('lines', (
    select jsonb_agg(jsonb_build_object('id', jl.id, 'account', a.id, 'code', a.code, 'name', a.name, 'debit', jl.debit, 'credit', jl.credit, 'memo', jl.memo,
                                        'contact', nullif(trim(c.first_name || ' ' || c.last_name), ''), 'cleared_on', jl.cleared_on, 'reconciled', jl.reconciliation_id is not null)
                     order by jl.debit desc, a.code)
      from public.journal_lines jl join public.ledger_accounts a on a.id = jl.account_id left join public.contacts c on c.id = jl.contact_id
     where jl.entry_id = p_entry));
end $$;

-- The front page of the books: where the money is, how the month is going, and what needs doing.
create or replace function public.books_home(p_ws uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s public.books_settings; w public.workspaces; today date; m0 date; p0 date; result jsonb;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t see the books'; end if;
  select * into s from public.books_settings where workspace_id = p_ws;
  if s.workspace_id is null then return jsonb_build_object('set_up', false); end if;
  select * into w from public.workspaces where id = p_ws;
  today := (now() at time zone w.timezone)::date;
  m0 := date_trunc('month', today)::date;
  p0 := (m0 - interval '1 month')::date;
  with bal as (
    select jl.account_id, sum(jl.debit - jl.credit) net from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
     where je.workspace_id = p_ws group by 1),
  pl as (
    select a.type, a.detail, je.entry_date >= m0 this_month, sum(jl.debit - jl.credit) net
      from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id join public.ledger_accounts a on a.id = jl.account_id
     where je.workspace_id = p_ws and je.entry_date >= p0 and je.entry_date <= today and a.type in ('income', 'expense') group by 1, 2, 3)
  select jsonb_build_object('set_up', true, 'today', today, 'start_date', s.start_date, 'closed_through', s.closed_through,
    'money', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'detail', a.detail, 'last4', a.last4,
                                                           'balance', round(coalesce(b.net, 0) * case when a.type = 'asset' then 1 else -1 end, 2),
                                                           'new_lines', (select count(*) from public.bank_lines bl where bl.account_id = a.id and bl.status = 'new'),
                                                           'reconciled', (select max(r.statement_date) from public.reconciliations r where r.account_id = a.id))
                                        order by a.code)
                         from public.ledger_accounts a left join bal b on b.account_id = a.id
                        where a.workspace_id = p_ws and a.active and (a.detail in ('bank', 'credit_card') or (a.detail in ('cash', 'clearing') and coalesce(b.net, 0) <> 0))), '[]'),
    'month', jsonb_build_object(
      'from', m0,
      'income', (select coalesce(round(-sum(net) filter (where type = 'income' and this_month), 2), 0) from pl),
      'costs', (select coalesce(round(sum(net) filter (where type = 'expense' and this_month), 2), 0) from pl),
      'last_income', (select coalesce(round(-sum(net) filter (where type = 'income' and not this_month), 2), 0) from pl),
      'last_costs', (select coalesce(round(sum(net) filter (where type = 'expense' and not this_month), 2), 0) from pl)),
    'owed', jsonb_build_object(
      'ar', (select round(coalesce(sum(b.net), 0), 2) from bal b where b.account_id = app.acct(p_ws, 'ar')),
      'ap', (select round(-coalesce(sum(b.net), 0), 2) from bal b where b.account_id = app.acct(p_ws, 'ap')),
      'sales_tax', (select round(-coalesce(sum(b.net), 0), 2) from bal b where b.account_id = app.acct(p_ws, 'sales_tax')),
      'payroll', (select round(-coalesce(sum(b.net), 0), 2) from bal b where b.account_id in (app.acct(p_ws, 'payroll_taxes'), app.acct(p_ws, 'unemployment'), app.acct(p_ws, 'deductions')))),
    'todo', jsonb_build_object(
      'bank_new', (select count(*) from public.bank_lines bl where bl.workspace_id = p_ws and bl.status = 'new'),
      'unbilled', (select round(-coalesce(sum(b.net), 0), 2) from bal b where b.account_id = app.acct(p_ws, 'received_unbilled')),
      'bills_due', (select jsonb_build_object('count', count(*), 'total', coalesce(sum(bi.total - bi.paid), 0)) from public.bills bi
                     where bi.workspace_id = p_ws and bi.status = 'open' and coalesce(bi.due_on, bi.bill_date) <= today + 7),
      'never_reconciled', (select count(*) from public.ledger_accounts a where a.workspace_id = p_ws and a.detail in ('bank', 'credit_card') and a.active
                            and not exists (select 1 from public.reconciliations r where r.account_id = a.id))),
    'recent', coalesce((select jsonb_agg(x) from (
        select je.id, je.number, je.entry_date date, je.memo, je.source, je.adjusts, (select sum(jl.debit) from public.journal_lines jl where jl.entry_id = je.id) amount
          from public.journal_entries je where je.workspace_id = p_ws order by je.entry_date desc, je.number desc limit 12) x), '[]'))
    into result;
  return result;
end $$;

/* ═══════════════════════ the bank feed ═══════════════════════ */

-- A description boiled down so the same merchant matches next month.
create or replace function app.bank_key(p text) returns text
language sql immutable set search_path = '' as $$
  select left(coalesce(array_to_string((array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(
    regexp_split_to_array(trim(regexp_replace(regexp_replace(lower(p), '[^a-z ]+', ' ', 'g'), '\s+', ' ', 'g')), ' '),
    'pos'), 'debit'), 'purchase'), 'checkcard'), 'dbt'), 'visa'), 'recurring'), 'sq'))[1:3], ' '), ''), 60)
$$;

-- Bank statement lines in: from a CSV or an OFX/QFX download. Lines already brought in are skipped.
-- p_lines: [{date, description, amount, ref}]
create or replace function public.bank_import(p_ws uuid, p_account uuid, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; s public.books_settings; x jsonb; added integer := 0; dupes integer := 0; early integer := 0; seen jsonb := '{}'; k text; h text; d date; amt numeric;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t bring in bank lines'; end if;
  select * into a from public.ledger_accounts where id = p_account and workspace_id = p_ws;
  if a.id is null or a.detail not in ('bank', 'credit_card') then raise exception 'Pick a bank account or credit card'; end if;
  select * into s from public.books_settings where workspace_id = p_ws;
  if jsonb_array_length(p_lines) > 5000 then raise exception 'Bring in up to 5,000 lines at a time'; end if;
  for x in select * from jsonb_array_elements(p_lines) loop
    d := (x ->> 'date')::date;
    amt := round((x ->> 'amount')::numeric, 2);
    if amt = 0 or nullif(trim(x ->> 'description'), '') is null then continue; end if;
    if d < s.start_date then early := early + 1; continue; end if;
    -- Two identical lines on the same day are two lines: the second is numbered.
    k := d || '|' || amt || '|' || lower(trim(x ->> 'description'));
    seen := jsonb_set(seen, array[k], to_jsonb(coalesce((seen ->> k)::integer, 0) + 1));
    h := coalesce(nullif(trim(x ->> 'ref'), ''), md5(k || '|' || (seen ->> k)));
    insert into public.bank_lines (workspace_id, account_id, posted_on, description, amount, ref, hash)
    values (p_ws, p_account, d, left(trim(x ->> 'description'), 300), amt, left(coalesce(x ->> 'ref', ''), 120), h)
    on conflict (account_id, hash) do nothing;
    if found then added := added + 1; else dupes := dupes + 1; end if;
  end loop;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), 'insert', 'bank_lines', p_account::text, null);
  return jsonb_build_object('added', added, 'duplicates', dupes, 'before_start', early);
end $$;

-- A guess at what a bank line is, from words that are nearly always the same thing.
create or replace function app.bank_guess(p_ws uuid, p_desc text, p_amount numeric) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.id from (values
    ('(eftps|irs usataxpymt|usataxpymt|irs treas)', 'payroll_taxes', null),
    ('(comptroller|sales tax|cpa sales)', 'sales_tax', null),
    ('(twc|workforce comm)', 'unemployment', null),
    ('(amazon|amzn|home depot|lowe|walmart|wal-mart|heb |h-e-b|costco|sams club|staples|office depot|uline|sysco)', 'supplies', null),
    ('(shell|exxon|chevron|valero|buc-ee|bucee|quiktrip|stripes|murphy|circle k|fuel)', null, '6400'),
    ('(at&t|att |verizon|t-mobile|tmobile|spectrum|comcast|xfinity|grande comm)', null, '6800'),
    ('(cps energy|saws|electric|water util|atmos|reliant|txu|cpsenergy)', null, '6150'),
    ('(adobe|google|microsoft|intuit|zoom|dropbox|apple\.com|openai|anthropic|github|canva|squarespace|godaddy)', null, '6300'),
    ('(insurance|geico|state farm|progressive|allstate|hiscox|the hartford|nationwide)', null, '6250'),
    ('(rent|lease|properties|realty|property mgmt)', null, '6100'),
    ('(service charge|monthly maint|maintenance fee|overdraft|wire fee|bank fee)', 'bank_fees', null),
    ('(interest charge|interest paid)', null, '8000'),
    ('(stripe|square|sq \*|toast|clover|heartland|bankcard|merchant dep|paypal transfer)', case when p_amount > 0 then 'card_clearing' end, null),
    ('(deposit|mobile dep|remote dep|branch dep|counter dep)', case when p_amount > 0 then 'undeposited' end, null)
  ) as g(pat, k, code)
  join public.ledger_accounts a on a.workspace_id = p_ws and ((g.k is not null and a.system_key = g.k) or (g.code is not null and a.code = g.code))
  where lower(p_desc) ~ g.pat
  limit 1
$$;

-- The feed for one account: lines to look at, each with the best guess at what it is.
create or replace function public.bank_review(p_ws uuid, p_account uuid, p_status text default 'new')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  perform app.books_reader(p_ws);
  if not exists (select 1 from public.ledger_accounts where id = p_account and workspace_id = p_ws) then raise exception 'No such account'; end if;
  select jsonb_build_object(
    'counts', (select jsonb_object_agg(st, n) from (select status st, count(*) n from public.bank_lines where account_id = p_account group by 1) c),
    'lines', coalesce((select jsonb_agg(x order by x.posted_on desc, x.id) from (
      select b.id, b.posted_on, b.description, b.amount, b.status, b.entry_id,
             coalesce((select je.memo from public.journal_entries je where je.id = b.entry_id),
                      (select string_agg(je.memo, '; ' order by je.number) from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id where jl.bank_line_id = b.id)) done_as,
             case when b.status = 'new' then coalesce(
               -- Already in the books: the same amount on this account, unmatched, within a few days.
               (select jsonb_build_object('kind', 'match', 'lines', jsonb_build_array(jl.id), 'memo', je.memo, 'date', je.entry_date, 'number', je.number)
                  from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
                 where jl.account_id = b.account_id and jl.cleared_on is null and jl.bank_line_id is null and jl.debit - jl.credit = b.amount
                   and je.entry_date between b.posted_on - 10 and b.posted_on + 4
                 order by abs(je.entry_date - b.posted_on), je.number limit 1),
               -- One deposit for several payments: an insurer's day of claims, say.
               (select jsonb_build_object('kind', 'match', 'lines', jsonb_agg(g.id), 'memo', count(*) || ' payments: ' || min(g.memo), 'date', g.entry_date, 'number', min(g.number))
                  from (select jl.id, je.memo, je.entry_date, je.number, je.source, split_part(je.memo, ' from ', 2) who,
                               sum(jl.debit - jl.credit) over (partition by je.entry_date, je.source, split_part(je.memo, ' from ', 2)) total
                          from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
                         where jl.account_id = b.account_id and jl.cleared_on is null and jl.bank_line_id is null
                           and je.entry_date between b.posted_on - 5 and b.posted_on and sign(jl.debit - jl.credit) = sign(b.amount)) g
                 where g.total = b.amount
                 group by g.entry_date, g.source, g.who
                 order by g.entry_date desc limit 1),
               -- Something this business filed the same way before.
               (select jsonb_build_object('kind', 'add', 'account', a.id, 'name', a.name, 'payee', r.payee, 'why', 'rule')
                  from public.bank_rules r join public.ledger_accounts a on a.id = r.account_id
                 where r.workspace_id = p_ws and r.match = app.bank_key(b.description) and a.active),
               (select jsonb_build_object('kind', case when a.detail in ('clearing', 'bank', 'cash') then 'transfer' else 'add' end, 'account', a.id, 'name', a.name, 'why', 'guess')
                  from public.ledger_accounts a where a.id = app.bank_guess(p_ws, b.description, b.amount))) end suggestion
        from public.bank_lines b
       where b.account_id = p_account and (p_status = 'all' or b.status = p_status or (p_status = 'done' and b.status <> 'new'))
       order by b.posted_on desc limit 400) x), '[]'))
    into result;
  return result;
end $$;

-- File a bank line as something new in the books (an expense, income, a transfer, a card payout with its fee).
create or replace function app.bank_add(p_line uuid, p_account uuid, p_payee text, p_fee numeric, p_memo text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare b public.bank_lines; a public.ledger_accounts; other public.ledger_accounts; e uuid; payee text;
begin
  select * into b from public.bank_lines where id = p_line;
  select * into a from public.ledger_accounts where id = b.account_id;
  select * into other from public.ledger_accounts where id = p_account and workspace_id = b.workspace_id;
  if other.id is null then raise exception 'Pick what it was for'; end if;
  if other.id = a.id then raise exception 'Pick an account other than the bank account itself'; end if;
  if p_fee < 0 or (p_fee > 0 and b.amount <= 0) then raise exception 'A fee goes with money coming in'; end if;
  payee := coalesce(nullif(trim(p_payee), ''), b.description);
  perform app.post(b.workspace_id, 'bank', b.id, null, b.posted_on, left(payee, 300), jsonb_build_array(
    jsonb_build_object('account', a.id, 'debit', greatest(b.amount, 0), 'credit', greatest(-b.amount, 0)),
    jsonb_build_object('account', other.id, 'credit', greatest(b.amount, 0) + p_fee, 'debit', greatest(-b.amount, 0), 'memo', left(coalesce(p_memo, ''), 300)),
    jsonb_build_object('account', app.acct(b.workspace_id, 'card_fees'), 'debit', p_fee)));
  select id into e from public.journal_entries where workspace_id = b.workspace_id and source = 'bank' and source_id = b.id and not adjusts;
  update public.journal_lines set cleared_on = b.posted_on where entry_id = e and account_id = a.id;
  update public.bank_lines set status = 'added', entry_id = e where id = b.id;
  -- Remember it for next time, unless it's a move between the business's own accounts.
  if other.type in ('income', 'expense') and length(app.bank_key(b.description)) >= 2 then
    insert into public.bank_rules (workspace_id, match, account_id, payee) values (b.workspace_id, app.bank_key(b.description), other.id, coalesce(nullif(trim(p_payee), ''), ''))
    on conflict (workspace_id, match) do update set account_id = excluded.account_id, payee = excluded.payee, used = public.bank_rules.used + 1, updated_at = now();
  end if;
  return e;
end $$;

-- Do something with a bank line: match it to what's in the books, add it, exclude it, or undo that.
create or replace function public.bank_action(p_line uuid, p_kind text, p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bank_lines; a public.ledger_accounts; s public.books_settings; ids uuid[];
begin
  select * into b from public.bank_lines where id = p_line for update;
  if b.id is null or not app.has_role(b.workspace_id, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  select * into a from public.ledger_accounts where id = b.account_id;
  select * into s from public.books_settings where workspace_id = b.workspace_id;
  case p_kind
  when 'match' then
    if b.status <> 'new' then raise exception 'That line has already been handled'; end if;
    ids := coalesce((select array_agg(v::uuid) from jsonb_array_elements_text(case when p_data ? 'lines' then p_data -> 'lines' else jsonb_build_array(p_data ->> 'line') end) v), '{}');
    if cardinality(ids) = 0 or exists (select 1 from unnest(ids) i where not exists (select 1 from public.journal_lines jl where jl.id = i and jl.account_id = b.account_id)) then
      raise exception 'Match it to lines on the same account';
    end if;
    if exists (select 1 from public.journal_lines jl where jl.id = any(ids) and (jl.cleared_on is not null or jl.bank_line_id is not null)) then raise exception 'That''s already matched to the bank'; end if;
    if (select sum(jl.debit - jl.credit) from public.journal_lines jl where jl.id = any(ids)) <> b.amount then raise exception 'The amounts don''t add up to the bank line'; end if;
    update public.journal_lines set cleared_on = b.posted_on, bank_line_id = b.id where id = any(ids);
    update public.bank_lines set status = 'matched' where id = b.id;
  when 'add' then
    if b.status <> 'new' then raise exception 'That line has already been handled'; end if;
    if s.closed_through is not null and b.posted_on <= s.closed_through then raise exception 'The books are closed through %', to_char(s.closed_through, 'Mon FMDD, YYYY'); end if;
    perform app.bank_add(b.id, (p_data ->> 'account')::uuid, p_data ->> 'payee', coalesce(nullif(p_data ->> 'fee', '')::numeric, 0), p_data ->> 'memo');
  when 'exclude' then
    if b.status <> 'new' then raise exception 'That line has already been handled'; end if;
    update public.bank_lines set status = 'excluded' where id = b.id;
  when 'undo' then
    if b.status = 'matched' then
      if exists (select 1 from public.journal_lines where bank_line_id = b.id and reconciliation_id is not null) then raise exception 'That''s in a finished reconciliation'; end if;
      update public.journal_lines set cleared_on = null, bank_line_id = null where bank_line_id = b.id;
    elsif b.status = 'added' then
      if exists (select 1 from public.journal_lines where entry_id = b.entry_id and reconciliation_id is not null) then raise exception 'That''s in a finished reconciliation'; end if;
      update public.journal_lines set cleared_on = null where entry_id = b.entry_id;
      perform app.post(b.workspace_id, 'bank', b.id, null, b.posted_on, '', '[]');
    end if;
    update public.bank_lines set status = 'new', entry_id = null where id = b.id;
  else
    raise exception 'Unknown bank action %', p_kind;
  end case;
  return jsonb_build_object('id', b.id);
end $$;

-- Take every exact match (and, if asked, every line filed the same way before) in one go.
create or replace function public.bank_accept(p_ws uuid, p_account uuid, p_rules boolean default false)
returns integer language plpgsql security definer set search_path = '' as $$
declare x jsonb; n integer := 0;
begin
  for x in select * from jsonb_array_elements(public.bank_review(p_ws, p_account, 'new') -> 'lines') loop
    if x -> 'suggestion' ->> 'kind' = 'match' then
      begin
        perform public.bank_action((x ->> 'id')::uuid, 'match', jsonb_build_object('lines', x -> 'suggestion' -> 'lines'));
        n := n + 1;
      exception when others then null;
      end;
    elsif p_rules and x -> 'suggestion' ->> 'why' = 'rule' then
      perform public.bank_action((x ->> 'id')::uuid, 'add', jsonb_build_object('account', x -> 'suggestion' ->> 'account', 'payee', x -> 'suggestion' ->> 'payee'));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

/* ═══════════════════════ reconciling ═══════════════════════ */

-- Lines on an account not yet in a finished reconciliation, up to the statement date.
create or replace function public.reconcile_view(p_ws uuid, p_account uuid, p_date date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; sign integer; result jsonb;
begin
  perform app.books_reader(p_ws);
  select * into a from public.ledger_accounts where id = p_account and workspace_id = p_ws;
  if a.id is null or a.detail not in ('bank', 'credit_card', 'cash', 'clearing', 'loan') then raise exception 'Pick a bank account or card to reconcile'; end if;
  -- A card's statement shows what's owed, so its lines count the other way round.
  sign := case when a.type = 'asset' then 1 else -1 end;
  select jsonb_build_object(
    'account', jsonb_build_object('id', a.id, 'name', a.name, 'detail', a.detail, 'last4', a.last4),
    'last', (select jsonb_build_object('date', r.statement_date, 'balance', r.statement_balance) from public.reconciliations r where r.account_id = a.id order by r.statement_date desc limit 1),
    'reconciled_balance', (select coalesce(round(sum(jl.debit - jl.credit) * sign, 2), 0) from public.journal_lines jl where jl.account_id = a.id and jl.reconciliation_id is not null),
    'lines', coalesce((select jsonb_agg(x order by x.date, x.number) from (
        select jl.id, je.entry_date date, je.number, je.memo, round((jl.debit - jl.credit) * sign, 2) amount, jl.cleared_on is not null cleared,
               jl.bank_line_id is not null or exists (select 1 from public.bank_lines b where b.entry_id = je.id and b.account_id = a.id) from_bank
          from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
         where jl.account_id = a.id and jl.reconciliation_id is null and je.entry_date <= p_date) x), '[]'))
    into result;
  return result;
end $$;

create or replace function public.reconcile_finish(p_ws uuid, p_account uuid, p_date date, p_balance numeric, p_cleared uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; sign integer; got numeric; rec uuid; n integer;
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t reconcile'; end if;
  select * into a from public.ledger_accounts where id = p_account and workspace_id = p_ws;
  if a.id is null then raise exception 'No such account'; end if;
  if exists (select 1 from public.reconciliations where account_id = a.id and statement_date >= p_date) then raise exception 'There''s already a reconciliation on or after that date'; end if;
  sign := case when a.type = 'asset' then 1 else -1 end;
  -- What was ticked is cleared; what wasn't, isn't (unless the bank feed matched it).
  update public.journal_lines jl set cleared_on = coalesce(jl.cleared_on, p_date)
   where jl.account_id = a.id and jl.reconciliation_id is null and jl.id = any(p_cleared);
  update public.journal_lines jl set cleared_on = null
   where jl.account_id = a.id and jl.reconciliation_id is null and not (jl.id = any(p_cleared)) and jl.cleared_on is not null
     and jl.bank_line_id is null
     and not exists (select 1 from public.bank_lines b where b.entry_id = jl.entry_id and b.account_id = a.id);
  select coalesce(sum(jl.debit - jl.credit), 0) * sign into got from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
   where jl.account_id = a.id and (jl.reconciliation_id is not null or (jl.cleared_on is not null and je.entry_date <= p_date and jl.id = any(p_cleared)));
  if round(got, 2) <> round(p_balance, 2) then
    raise exception 'Off by %: what''s ticked adds up to %, the statement says %', to_char(abs(round(got - p_balance, 2)), 'FM$999,999,990.00'), to_char(got, 'FM$999,999,990.00'), to_char(p_balance, 'FM$999,999,990.00');
  end if;
  insert into public.reconciliations (workspace_id, account_id, statement_date, statement_balance) values (p_ws, a.id, p_date, p_balance) returning id into rec;
  update public.journal_lines jl set reconciliation_id = rec
    from public.journal_entries je
   where je.id = jl.entry_id and jl.account_id = a.id and jl.reconciliation_id is null and jl.cleared_on is not null and je.entry_date <= p_date and jl.id = any(p_cleared);
  get diagnostics n = row_count;
  update public.reconciliations set cleared_count = n where id = rec;
  return rec;
end $$;

-- Undo the latest reconciliation on an account.
create or replace function public.reconcile_undo(p_rec uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.reconciliations;
begin
  select * into r from public.reconciliations where id = p_rec;
  if r.id is null or not app.has_role(r.workspace_id, '{owner,manager}') then raise exception 'Only an owner or manager can undo a reconciliation'; end if;
  if exists (select 1 from public.reconciliations x where x.account_id = r.account_id and x.statement_date > r.statement_date) then raise exception 'Undo the later reconciliations first'; end if;
  update public.journal_lines set reconciliation_id = null where reconciliation_id = r.id;
  delete from public.reconciliations where id = r.id;
end $$;

/* ═══════════════════════ the demos' books ═══════════════════════ */

-- A bank statement line for things already in the books, matched to them.
create or replace function app.seed_bank_line(p_ws uuid, p_account uuid, p_lines uuid[], p_day date, p_desc text, p_amount numeric, p_done boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare b uuid;
begin
  insert into public.bank_lines (workspace_id, account_id, posted_on, description, amount, hash, status)
  values (p_ws, p_account, p_day, p_desc, p_amount, md5(p_account::text || p_day || p_desc || p_amount || coalesce(p_lines[1]::text, random()::text)),
          case when p_done then 'matched' else 'new' end)
  returning id into b;
  if p_done then update public.journal_lines set cleared_on = p_day, bank_line_id = b where id = any(p_lines); end if;
  return b;
end $$;

-- Two months of books for a demo: what it started with, rent and the light bill, card
-- and supply runs, vendor bills for the stock it ordered, tax deposits, card payouts
-- reaching the bank, and the last few days of the bank feed still to look at.
create or replace function app.seed_books(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; today date; start date; m date; d date; prev date; n integer; i integer;
  chk uuid; cc uuid; card uuid; und uuid; cash uuid; tax uuid; ptx uuid; sup uuid; r record; gross numeric; fee numeric; b uuid; bill uuid;
  rent numeric; landlord text; util numeric; soft numeric; ins numeric; supplies text[];
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  start := (date_trunc('month', today) - interval '2 months')::date;
  perform set_config('app.books_quiet', 'off', true);
  perform app.books_chart(ws);
  insert into public.books_settings (workspace_id, start_date, set_up_by) values (ws, start, null);
  perform app.post_opening(ws, jsonb_build_object(
    'checking', case w.industry when 'clinic' then 48200 when 'restaurant' then 11800 when 'contractor' then 41500 when 'wellness' then 21400 else 92000 end,
    'credit_card', case w.industry when 'oil_gas' then 4200 else 1380 end,
    'loans', case w.industry when 'contractor' then 28400 when 'oil_gas' then 186000 else 0 end));
  perform app.books_post_all(ws);

  -- The trades' demos start with this month's jobs; their books need the jobs that paid for the last two months.
  if w.industry in ('contractor', 'oil_gas') then
    for r in select x.* from (values
        ('contractor', 9, 'Roof replacement, 26 squares', 'labor', 14600.00, 'material', 'Shingles, underlayment and flashing', 0.00),
        ('contractor', 16, 'Leak repair, valley flashing', 'labor', 640.00, 'material', 'Flashing and sealant', 85.00),
        ('contractor', 24, 'Hail damage, partial roof', 'labor', 7200.00, 'material', 'Matching shingles', 1350.00),
        ('contractor', 33, 'Bathroom refresh', 'labor', 6400.00, 'material', 'Tile, vanity and fixtures', 2900.00),
        ('contractor', 41, 'Gutters, 140 ft seamless', 'labor', 1100.00, 'material', '6 in seamless gutter', 980.00),
        ('contractor', 49, 'Roof replacement, 31 squares', 'labor', 16900.00, 'material', 'Shingles, decking and vents', 0.00),
        ('contractor', 58, 'Storm repair, garage roof', 'labor', 2300.00, 'material', 'Decking and shingles', 640.00),
        ('contractor', 66, 'Kitchen backsplash and lighting', 'labor', 3800.00, 'material', 'Tile and fixtures', 1650.00),
        ('oil_gas', 8, 'Rod pump repair, Garza 2H', 'labor', 6800.00, 'item', 'Pump parts', 2400.00),
        ('oil_gas', 15, 'Hot oil treatment, Kunkel lease', 'labor', 3600.00, 'fee', 'Chemical', 900.00),
        ('oil_gas', 22, 'Swab rig, 12 hours', 'labor', 5400.00, 'fee', 'Mileage', 380.00),
        ('oil_gas', 30, 'Workover, tubing replacement', 'labor', 18400.00, 'item', 'Tubing, 2-3/8 in', 7200.00),
        ('oil_gas', 39, 'Tank battery cleanout', 'labor', 4200.00, 'fee', 'Disposal', 1100.00),
        ('oil_gas', 47, 'Rod pump repair, Pawelek 1', 'labor', 6100.00, 'item', 'Pump parts', 2050.00),
        ('oil_gas', 56, 'Flowline repair', 'labor', 3900.00, 'item', 'Pipe and fittings', 860.00),
        ('oil_gas', 63, 'Swab rig, 9 hours', 'labor', 4050.00, 'fee', 'Mileage', 290.00)
      ) as x(industry, ago, title, k1, a1, k2, d2, a2) where x.industry = w.industry::text loop
      continue when today - r.ago < start;
      insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on, due_on, notes)
      values (ws, 'invoice', (select c.id from public.contacts c where c.workspace_id = ws order by c.created_at offset (r.ago % 9) limit 1), 'open', 0,
              today - r.ago, today - r.ago + 30, r.title)
      returning id into bill;
      insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values (ws, bill, r.k1, r.title, 1, r.a1);
      if r.a2 > 0 then insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values (ws, bill, r.k2, r.d2, 1, r.a2); end if;
      -- Paid by check two to three weeks later.
      if r.ago > 20 then
        insert into public.payments (workspace_id, invoice_id, amount, method, received_at)
        select ws, bill, i.total, 'check', app.local_ts(w, today - r.ago + 16 + r.ago % 6, 660) from public.invoices i where i.id = bill;
      end if;
    end loop;
  end if;

  chk := app.acct(ws, 'checking'); cc := app.acct(ws, 'credit_card'); card := app.acct(ws, 'card_clearing'); und := app.acct(ws, 'undeposited');
  cash := app.acct(ws, 'cash'); tax := app.acct(ws, 'sales_tax'); ptx := app.acct(ws, 'payroll_taxes'); sup := app.acct(ws, 'supplies');
  rent := case w.industry when 'clinic' then 6800 when 'restaurant' then 3900 when 'contractor' then 2600 when 'wellness' then 8200 else 1800 end;
  landlord := case w.industry when 'clinic' then 'Medical Plaza Partners' when 'restaurant' then 'Flores Street Properties' when 'contractor' then 'Culebra Flex Space LLC'
                              when 'wellness' then 'Loop 1604 Retail Center' else 'Calvert Avenue Offices' end;
  util := case w.industry when 'restaurant' then 980 when 'wellness' then 1450 when 'clinic' then 760 else 420 end;
  soft := case w.industry when 'clinic' then 349 when 'oil_gas' then 289 else 129 end;
  ins := case w.industry when 'clinic' then 1240 when 'contractor' then 1860 when 'oil_gas' then 3400 else 610 end;
  supplies := case w.industry when 'clinic' then array['Henry Schein', 'McKesson Medical', 'Amazon Business']
                              when 'restaurant' then array['Restaurant Depot', 'H-E-B', 'WebstaurantStore']
                              when 'contractor' then array['ABC Supply', 'Home Depot', 'Lowe''s']
                              when 'wellness' then array['Costco', 'Amazon Business', 'Rogue Fitness']
                              else array['Tractor Supply', 'Home Depot', 'Grainger'] end;

  -- Month by month: rent, the light bill, phones, software and insurance; supply runs and fuel on the card;
  -- the card paid off; last month's sales tax sent to the state.
  m := start;
  while m <= today loop
    insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount, created_by)
    select ws, x.day, x.payee, (select id from public.ledger_accounts where workspace_id = ws and code = x.code), x.src, x.amt, null
      from (values
        (m, landlord, '6100', chk, rent),
        (m + 4, 'Google Workspace', '6300', cc, soft),
        (m + 11, 'CPS Energy', '6150', chk, round(util * (0.9 + 0.2 * random())::numeric, 2)),
        (m + 14, 'AT&T Business', '6800', chk, 186.40),
        (m + 19, case when w.industry = 'oil_gas' then 'Permian Risk Partners' else 'Hiscox Insurance' end, '6250', chk, ins)
      ) as x(day, payee, code, src, amt)
     where x.day <= today and x.day >= start;
    for i in 1 .. 3 loop
      d := m + (array[7, 16, 24])[i];
      if d <= today then
        insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount, created_by)
        values (ws, d, supplies[i], sup, cc, round((case w.industry when 'contractor' then 420 when 'clinic' then 380 else 160 end * (0.6 + random()))::numeric, 2), null);
      end if;
      if w.industry in ('contractor', 'oil_gas') and m + (array[3, 12, 21])[i] <= today then
        insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount, created_by)
        values (ws, m + (array[3, 12, 21])[i], (array['Shell', 'Valero', 'Buc-ee''s'])[i], (select id from public.ledger_accounts where workspace_id = ws and code = '6400'), cc,
                round((case w.industry when 'oil_gas' then 640 else 260 end * (0.7 + 0.6 * random()))::numeric, 2), null);
      end if;
    end loop;
    -- The card paid in full on the 25th.
    if m + 24 <= today then
      select round(-coalesce(sum(jl.debit - jl.credit), 0), 2) into gross from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
       where jl.account_id = cc and je.entry_date < m + 24;
      if gross > 0 then
        insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount, memo, created_by)
        values (ws, m + 24, 'Card payment', cc, chk, gross, 'Paid in full', null);
      end if;
    end if;
    -- Last month's sales tax, filed on the 20th.
    if m > start and m + 19 <= today then
      select round(-coalesce(sum(jl.debit - jl.credit), 0), 2) into gross from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
       where jl.account_id = tax and je.entry_date < m;
      if gross > 0 then
        insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount, created_by)
        values (ws, m + 19, 'Texas Comptroller', tax, chk, gross, null);
      end if;
    end if;
    m := (m + interval '1 month')::date;
  end loop;

  -- Each payroll's taxes deposited two days after payday.
  for r in select je.entry_date, sum(jl.credit) amt from public.journal_entries je join public.journal_lines jl on jl.entry_id = je.id
            where je.workspace_id = ws and je.source = 'payroll' and jl.account_id = ptx group by je.id, je.entry_date loop
    if r.entry_date + 2 <= today and r.amt > 0 then
      insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount, created_by)
      values (ws, r.entry_date + 2, 'IRS (EFTPS)', ptx, chk, r.amt, null);
    end if;
  end loop;

  -- Vendor bills for the stock that came in, paid two weeks later.
  for r in select po.id, po.total, po.received_at, coalesce(s.name, 'Supplier') vendor, po.supplier_id from public.purchase_orders po left join public.suppliers s on s.id = po.supplier_id
            where po.workspace_id = ws and po.status = 'received' and po.total > 0 and app.day_of(ws, po.received_at) >= start loop
    insert into public.bills (workspace_id, supplier_id, vendor, bill_date, due_on, ref, po_id, created_by)
    values (ws, r.supplier_id, r.vendor, app.day_of(ws, r.received_at), app.day_of(ws, r.received_at) + 30, 'INV-' || (4000 + floor(random() * 5000))::int, r.id, null)
    returning id into bill;
    insert into public.bill_lines (workspace_id, bill_id, account_id, description, amount) values (ws, bill, app.acct(ws, 'received_unbilled'), 'Stock on purchase order', r.total);
    if app.day_of(ws, r.received_at) + 14 <= today then
      insert into public.bill_payments (workspace_id, bill_id, paid_on, amount, paid_from, method, created_by) values (ws, bill, app.day_of(ws, r.received_at) + 14, r.total, chk, 'ach', null);
    end if;
  end loop;

  -- Whatever stock came in without a bill gets one from the main supplier, due next week.
  select round(-coalesce(sum(jl.debit - jl.credit), 0), 2) into gross from public.journal_lines jl where jl.account_id = app.acct(ws, 'received_unbilled');
  if gross > 0 then
    insert into public.bills (workspace_id, supplier_id, vendor, bill_date, due_on, ref, created_by)
    select ws, s.id, coalesce(s.name, 'Supplier'), today - 12, today + 6, 'INV-' || (4000 + floor(random() * 5000))::int, null
      from (select null::uuid id, null::text name union all select id, name from public.suppliers where workspace_id = ws) s
     order by s.id nulls last limit 1
    returning id into bill;
    insert into public.bill_lines (workspace_id, bill_id, account_id, description, amount) values (ws, bill, app.acct(ws, 'received_unbilled'), 'Stock received this month', gross);
  end if;

  -- Card money reaches the bank two days later, less the processor's fee; checks and cash get deposited weekly.
  prev := start - 1;
  d := start + 2;
  while d <= today loop
    select coalesce(sum(jl.debit - jl.credit), 0) into gross from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
     where jl.account_id = card and je.source <> 'bank' and je.entry_date > prev - 2 and je.entry_date <= d - 2;
    if gross > 0 then
      fee := round(gross * 0.029, 2);
      insert into public.bank_lines (workspace_id, account_id, posted_on, description, amount, hash)
      values (ws, chk, d, 'STRIPE TRANSFER ST-' || upper(substr(md5(ws::text || d), 1, 8)), gross - fee, md5(ws::text || 'payout' || d)) returning id into b;
      if d <= today - 4 then perform app.bank_add(b, card, 'Stripe payout', fee, null); end if;
    end if;
    if extract(dow from d) in (1, 2) then
      select coalesce(sum(jl.debit - jl.credit), 0) into gross from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
       where jl.account_id = und and je.source <> 'bank' and je.entry_date > d - 9 and je.entry_date <= d - 2;
      if gross > 0 then
        fee := case when w.industry = 'restaurant' then round(gross * 0.026, 2) else 0 end;
        insert into public.bank_lines (workspace_id, account_id, posted_on, description, amount, hash)
        values (ws, chk, d, case when w.industry = 'restaurant' then 'SQUARE INC DEPOSIT' else 'DEPOSIT BRANCH 0412' end, gross - fee, md5(ws::text || 'deposit' || d)) returning id into b;
        if d <= today - 4 then perform app.bank_add(b, und, case when w.industry = 'restaurant' then 'Square deposit' else 'Check deposit' end, fee, null); end if;
      end if;
      -- The cash drawer goes to the bank too, less a starting float.
      select coalesce(sum(jl.debit - jl.credit), 0) into gross from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
       where jl.account_id = cash and je.source <> 'bank' and je.entry_date > d - 9 and je.entry_date <= d - 2;
      if gross > 0 then
        insert into public.bank_lines (workspace_id, account_id, posted_on, description, amount, hash)
        values (ws, chk, d, 'CASH DEPOSIT BRANCH 0412', gross, md5(ws::text || 'cash' || d)) returning id into b;
        if d <= today - 4 then perform app.bank_add(b, cash, 'Cash deposit', 0, null); end if;
      end if;
    end if;
    prev := d;
    d := d + 2;
  end loop;

  -- The statement lines behind everything else that touched checking and the card. An insurer
  -- pays a day's claims in one deposit, so those come in as one line.
  for r in select array_agg(jl.id) ids, min(jl.account_id::text)::uuid account_id, je.entry_date, sum(jl.debit - jl.credit) amt, je.source, min(je.memo) memo, min(x.payee) payee,
                  min((select bi.vendor from public.bill_payments bp join public.bills bi on bi.id = bp.bill_id where bp.id = je.source_id)) vendor
             from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
             left join public.expenses x on x.id = je.source_id and je.source = 'expense'
            where je.workspace_id = ws and jl.account_id in (chk, cc) and je.source not in ('opening', 'bank') and je.entry_date <= today - 1
            group by jl.account_id, je.entry_date, je.source, case when je.source = 'claim' then split_part(je.memo, ' from ', 2) else jl.id::text end loop
    perform app.seed_bank_line(ws, r.account_id, r.ids, r.entry_date + case when r.source = 'payroll' then 0 else 1 end,
      case r.source when 'payroll' then 'PAYROLL NET PAY' when 'claim' then upper(coalesce(nullif(split_part(r.memo, ' from ', 2), ''), 'INSURANCE')) || ' HCCLAIMPMT'
                    when 'bill_payment' then upper(coalesce(r.vendor, 'VENDOR')) || ' ACH PMT'
                    when 'expense' then case when r.payee = 'Card payment' and r.account_id = chk then 'ONLINE PMT CHASE CARD' when r.payee = 'Card payment' then 'PAYMENT THANK YOU'
                                             when r.payee = 'IRS (EFTPS)' then 'IRS USATAXPYMT EFTPS' when r.payee = 'Texas Comptroller' then 'TX COMPTROLLER SALES TAX'
                                             else upper(coalesce(r.payee, 'PURCHASE')) end
                    else 'TRANSFER' end,
      r.amt, r.entry_date <= today - 4);
  end loop;

  -- The last few days: things that aren't in the books yet, for the owner to file.
  insert into public.bank_lines (workspace_id, account_id, posted_on, description, amount, hash)
  select ws, x.acct, today - x.ago, x.descr, x.amt, md5(ws::text || x.descr || x.ago)
    from (values
      (chk, 1, 'AMAZON MKTPLACE PMTS AMZN.COM/BILL', -64.18),
      (chk, 2, 'H-E-B #432 SAN ANTONIO TX', -38.77),
      (chk, 3, 'MONTHLY MAINTENANCE FEE', -15.00),
      (cc, 1, 'GOOGLE *WORKSPACE CC@GOOGLE.COM', -soft),
      (cc, 2, case when w.industry in ('contractor', 'oil_gas') then 'SHELL OIL 57442 SAN ANTONIO' else 'CANVA* 04221 SYDNEY' end, case when w.industry in ('contractor', 'oil_gas') then -71.20 else -14.99 end)
    ) as x(acct, ago, descr, amt);
  insert into public.bank_rules (workspace_id, match, account_id, payee) values (ws, app.bank_key('GOOGLE *WORKSPACE CC@GOOGLE.COM'), (select id from public.ledger_accounts where workspace_id = ws and code = '6300'), 'Google Workspace');

  -- Checking reconciled through the end of last month, and the first month closed.
  d := (date_trunc('month', today) - interval '1 day')::date;
  insert into public.reconciliations (workspace_id, account_id, statement_date, statement_balance, done_by)
  select ws, chk, d, coalesce(round(sum(jl.debit - jl.credit), 2), 0), null
    from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
   where jl.account_id = chk and jl.cleared_on is not null and je.entry_date <= d
  returning id into b;
  update public.journal_lines jl set reconciliation_id = b from public.journal_entries je
   where je.id = jl.entry_id and jl.account_id = chk and jl.cleared_on is not null and je.entry_date <= d;
  get diagnostics n = row_count;
  update public.reconciliations set cleared_count = n where id = b;
  update public.books_settings set closed_through = (start + interval '1 month' - interval '1 day')::date where workspace_id = ws;
end $$;

/* ═══════════════════════ who can call what ═══════════════════════ */

revoke all on function public.books_setup(uuid, date, jsonb), public.books_close(uuid, date), public.books_restart(uuid, date, jsonb),
  public.journal_save(uuid, date, text, jsonb, uuid), public.journal_delete(uuid), public.account_save(uuid, jsonb, uuid),
  public.books_pnl(uuid, date, date), public.books_balance(uuid, date), public.books_trial(uuid, date), public.books_ledger(uuid, uuid, date, date),
  public.books_entry(uuid), public.books_home(uuid), public.books_lines(uuid, date, date), public.bank_import(uuid, uuid, jsonb), public.bank_review(uuid, uuid, text),
  public.bank_action(uuid, text, jsonb), public.bank_accept(uuid, uuid, boolean),
  public.reconcile_view(uuid, uuid, date), public.reconcile_finish(uuid, uuid, date, numeric, uuid[]), public.reconcile_undo(uuid) from public, anon;
grant execute on function public.books_setup(uuid, date, jsonb), public.books_close(uuid, date), public.books_restart(uuid, date, jsonb),
  public.journal_save(uuid, date, text, jsonb, uuid), public.journal_delete(uuid), public.account_save(uuid, jsonb, uuid),
  public.books_pnl(uuid, date, date), public.books_balance(uuid, date), public.books_trial(uuid, date), public.books_ledger(uuid, uuid, date, date),
  public.books_entry(uuid), public.books_home(uuid), public.books_lines(uuid, date, date), public.bank_import(uuid, uuid, jsonb), public.bank_review(uuid, uuid, text),
  public.bank_action(uuid, text, jsonb), public.bank_accept(uuid, uuid, boolean),
  public.reconcile_view(uuid, uuid, date), public.reconcile_finish(uuid, uuid, date, numeric, uuid[]), public.reconcile_undo(uuid) to authenticated;
