-- StatXD OS — the money report: what came in, what it cost, what people were
-- paid and what sales tax is owed, for any stretch of days. One function, so
-- every business gets the same arithmetic and nobody adds it up by hand.

create or replace function public.money_report(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w public.workspaces; t0 timestamptz; t1 timestamptz; leads boolean; result jsonb; days integer;
begin
  select * into w from public.workspaces where id = p_ws;
  if w.id is null or not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Your role can''t see the money report'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'Pick up to about a year at a time'; end if;
  t0 := (p_from::timestamp) at time zone w.timezone;
  t1 := ((p_to + 1)::timestamp) at time zone w.timezone;
  days := p_to - p_from + 1;
  -- Pay is for owners and managers only.
  leads := app.has_role(p_ws, '{owner,manager}');

  with
  pay as (
    select p.method, sum(p.amount) as amount, count(*) as n from public.payments p
     where p.workspace_id = p_ws and p.received_at >= t0 and p.received_at < t1 and p.method not in ('write_off', 'gift_card') group by p.method),
  -- Written off: settled without money coming in.
  wo as (
    select coalesce(sum(p.amount), 0) as amount, count(*) as n from public.payments p
     where p.workspace_id = p_ws and p.received_at >= t0 and p.received_at < t1 and p.method = 'write_off'),
  ins as (
    select coalesce(sum(c.paid), 0) as amount, count(*) as n from public.claims c
     where c.workspace_id = p_ws and c.adjudicated_at >= t0 and c.adjudicated_at < t1 and c.paid > 0),
  ord as (
    select coalesce(sum(o.total), 0) as amount, coalesce(sum(o.tax), 0) as tax, count(*) as n from public.orders o
     where o.workspace_id = p_ws and o.status = 'completed' and o.placed_at >= t0 and o.placed_at < t1),
  -- Sales tax, month by month: restaurant orders are all taxable; invoices by their taxable lines.
  tax_rows as (
    select date_trunc('month', o.placed_at at time zone w.timezone)::date as month, o.subtotal as sales, o.subtotal as taxable, o.tax
      from public.orders o where o.workspace_id = p_ws and o.status = 'completed' and o.placed_at >= t0 and o.placed_at < t1
    union all
    select date_trunc('month', i.issued_on)::date, i.subtotal,
           coalesce((select sum(l.qty * l.unit_price) from public.invoice_lines l where l.invoice_id = i.id and l.taxable), 0), i.tax
      from public.invoices i where i.workspace_id = p_ws and i.kind in ('invoice', 'sale') and i.status in ('open', 'paid', 'written_off') and i.issued_on between p_from and p_to),
  -- Cost of goods: what was used or sold from stock at what it cost, and for a
  -- restaurant, each order's recipes at today's ingredient costs.
  cogs as (
    select x.category, sum(x.amount) as amount from (
      select coalesce(nullif(it.category, ''), 'Other') as category, -m.qty * it.cost as amount
        from public.stock_moves m join public.items it on it.id = m.item_id
       where m.workspace_id = p_ws and m.reason in ('sale', 'use', 'job') and m.qty < 0 and coalesce(m.ref_type, '') <> 'order'
         and m.created_at >= t0 and m.created_at < t1
      union all
      select coalesce(nullif(it.category, ''), 'Other'), ol.qty * rl.qty * it.cost
        from public.orders o join public.order_lines ol on ol.order_id = o.id
        join public.recipe_lines rl on rl.menu_item_id = ol.menu_item_id join public.items it on it.id = rl.item_id
       where o.workspace_id = p_ws and o.status = 'completed' and o.placed_at >= t0 and o.placed_at < t1) x
     group by 1),
  -- Hours from the time clock, inside the period, by week for overtime past 40.
  hours as (
    select e.staff_id, date_trunc('week', greatest(e.clock_in, t0) at time zone w.timezone) as wk,
           sum(extract(epoch from (least(coalesce(e.clock_out, now()), t1) - greatest(e.clock_in, t0))) / 3600) as h
      from public.time_entries e
     where e.workspace_id = p_ws and e.clock_in < t1 and coalesce(e.clock_out, now()) > t0
     group by 1, 2),
  sold as (
    select a.staff_id, sum(a.price) as amount from public.appointments a
     where a.workspace_id = p_ws and a.status = 'completed' and a.starts_at >= t0 and a.starts_at < t1 group by 1),
  labor as (
    select s.name, s.title, sp.pay_type, sp.rate,
           round(coalesce((select sum(h.h) from hours h where h.staff_id = s.id), 0), 1) as hrs,
           round(case sp.pay_type
             when 'hourly' then sp.rate * coalesce((select sum(least(h.h, 40) + 1.5 * greatest(h.h - 40, 0)) from hours h where h.staff_id = s.id), 0)
             when 'salary' then sp.rate * days / 365.0
             else sp.rate / 100.0 * coalesce((select x.amount from sold x where x.staff_id = s.id), 0) end, 2) as gross
      from public.staff s join public.staff_pay sp on sp.staff_id = s.id
     where s.workspace_id = p_ws and s.active),
  top as (
    select x.name, x.n, x.amount from (
      select coalesce(sv.name, a.title) as name, count(*) as n, sum(a.price) as amount from public.appointments a left join public.services sv on sv.id = a.service_id
       where a.workspace_id = p_ws and w.industry in ('clinic', 'wellness', 'salon') and a.status = 'completed' and a.starts_at >= t0 and a.starts_at < t1 group by 1
      union all
      select l.name, sum(l.qty), sum(l.qty * l.unit_price) from public.order_lines l join public.orders o on o.id = l.order_id
       where o.workspace_id = p_ws and w.industry = 'restaurant' and o.status = 'completed' and o.placed_at >= t0 and o.placed_at < t1 group by 1
      union all
      select coalesce(nullif(j.kind, ''), 'Other'), count(distinct j.id), sum(p.amount) from public.payments p
        join public.invoices i on i.id = p.invoice_id join public.jobs j on j.id = i.job_id
       where p.workspace_id = p_ws and w.industry in ('contractor', 'auto', 'home_services') and p.method not in ('write_off', 'gift_card') and p.received_at >= t0 and p.received_at < t1 group by 1
      union all
      -- A shop: what sold, from its sales.
      select l.description, sum(l.qty), sum(l.qty * l.unit_price) from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
       where i.workspace_id = p_ws and w.industry = 'retail' and i.kind in ('sale', 'invoice') and i.status = 'paid' and i.issued_on between p_from and p_to group by 1) x
     order by x.amount desc nulls last limit 8),
  ar as (
    select i.id, i.total - coalesce((select sum(p.amount) from public.payments p where p.invoice_id = i.id), 0) as owed,
           (now() at time zone w.timezone)::date - coalesce(i.due_on, i.issued_on) as late
      from public.invoices i where i.workspace_id = p_ws and i.status = 'open' and i.kind in ('invoice', 'sale'))
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'industry', w.industry, 'tax_rate', w.tax_rate,
    'money_in', jsonb_build_object(
      'payments', coalesce((select jsonb_agg(jsonb_build_object('method', pay.method, 'amount', pay.amount, 'count', pay.n) order by pay.amount desc) from pay), '[]'),
      'insurance', (select jsonb_build_object('amount', ins.amount, 'count', ins.n) from ins),
      'orders', (select jsonb_build_object('amount', ord.amount, 'count', ord.n) from ord),
      'total', coalesce((select sum(amount) from pay), 0) + (select amount from ins) + (select amount from ord)),
    'written_off', (select jsonb_build_object('amount', wo.amount, 'count', wo.n) from wo),
    'sales_tax', jsonb_build_object(
      'months', coalesce((select jsonb_agg(jsonb_build_object('month', m.month, 'sales', m.sales, 'taxable', m.taxable, 'tax', m.tax) order by m.month)
                            from (select month, sum(sales) as sales, sum(taxable) as taxable, sum(tax) as tax from tax_rows group by month) m), '[]'),
      'tax', coalesce((select sum(tax) from tax_rows), 0)),
    'cogs', jsonb_build_object('lines', coalesce((select jsonb_agg(jsonb_build_object('category', c.category, 'amount', round(c.amount, 2)) order by c.amount desc) from cogs c), '[]'),
                               'total', coalesce((select round(sum(amount), 2) from cogs), 0)),
    'labor', case when leads then jsonb_build_object(
        'people', coalesce((select jsonb_agg(jsonb_build_object('name', l.name, 'title', l.title, 'pay_type', l.pay_type, 'rate', l.rate, 'hours', l.hrs, 'gross', l.gross) order by l.gross desc) from labor l), '[]'),
        'total', coalesce((select sum(gross) from labor), 0)) end,
    'top', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'count', t.n, 'amount', t.amount)) from top t), '[]'),
    'ar', jsonb_build_object(
      'buckets', jsonb_build_array(
        coalesce((select sum(owed) from ar where late <= 0), 0), coalesce((select sum(owed) from ar where late between 1 and 30), 0),
        coalesce((select sum(owed) from ar where late between 31 and 60), 0), coalesce((select sum(owed) from ar where late > 60), 0)),
      'count', (select count(*) from ar where owed > 0)))
  into result;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed) values (p_ws, auth.uid(), 'view', 'money_report', null, null);
  return result;
end $$;

-- Downloads that carry names and money are logged like any other look.
create or replace function public.note_export(p_ws uuid, p_kind text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app.has_role(p_ws, '{owner,manager,billing}') then raise exception 'Not allowed'; end if;
  insert into public.audit_log (workspace_id, user_id, action, table_name, row_id, changed)
  values (p_ws, auth.uid(), 'view', 'export ' || left(p_kind, 30), null, null);
end $$;
