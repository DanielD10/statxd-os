-- StatXD OS — the demos' payroll: the business's tax numbers, everyone's W-4
-- and pay method, a few deductions, and the last two paydays already paid,
-- so the period that just ended is waiting for a visitor to run.

create or replace function app.seed_payroll(ws uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  w public.workspaces; today date; anchor date; s record; i integer := 0; h bigint; k integer; v_run uuid; n integer := 1001; ein text;
begin
  select * into w from public.workspaces where id = ws;
  today := (now() at time zone w.timezone)::date;
  -- Pay periods run Sunday to the Saturday two weeks later; payday is the Wednesday after.
  anchor := today - ((extract(dow from today)::integer + 1) % 7);
  if anchor >= today then anchor := anchor - 7; end if;
  ein := '74-' || lpad((1234500 + (abs(hashtext(w.slug)) % 99))::text, 7, '0');
  insert into public.payroll_settings (workspace_id, legal_name, ein, address, city, state, zip, twc_account, suta_rate, frequency, period_anchor, pay_delay,
                                       bank_name, bank_routing, bank_account_enc, bank_account_last4, ach_company_id)
  values (ws, w.name || case when w.industry = 'clinic' then ', PLLC' else ', LLC' end, ein, split_part(coalesce(w.address, ''), ',', 1), 'San Antonio', 'TX', '78229',
          '99-' || lpad((abs(hashtext(w.slug || 'twc')) % 999999)::text, 6, '0') || '-0', 0.027, 'biweekly', anchor, 4,
          'Frost Bank', '123456780', 'demo:4400118822', '8822', '1' || replace(ein, '-', ''));

  for s in select st.* from public.staff st join public.staff_pay sp on sp.staff_id = st.id where st.workspace_id = ws and st.active order by st.name loop
    i := i + 1;
    h := abs(hashtext(s.id::text))::bigint;
    insert into public.employees (staff_id, workspace_id, legal_name, hire_date, exempt, w4_on_file, filing_status, step2, credits, extra_withholding,
                                  address, city, state, zip, ssn_enc, ssn_last4, pay_method, bank_routing, bank_account_enc, bank_account_last4, bank_type)
    values (s.id, ws, regexp_replace(s.name, '^(Dr\.\s+)|(,\s*[A-Z]+)$', '', 'g'), today - (200 + (h % 1500))::integer,
            -- Salaried physicians, estimators and managers are exempt from overtime, and so are
            -- trainers and therapists on commission at a service business (FLSA 7(i)).
            exists (select 1 from public.staff_pay sp where sp.staff_id = s.id and sp.pay_type in ('salary', 'commission')),
            -- One person hasn't turned in a W-4 yet: payroll flags it and withholds as single.
            i <> 3, (array['single', 'married', 'single', 'head', 'married'])[1 + (h / 7) % 5], (h / 11) % 6 = 0,
            case when (h / 13) % 3 = 0 then 2200 * (1 + (h / 17) % 2) else 0 end, case when (h / 19) % 7 = 0 then 25 else 0 end,
            (100 + h % 9000)::text || ' ' || (array['Blanco Rd', 'Culebra Rd', 'Babcock Rd', 'Bandera Rd', 'Vance Jackson Rd'])[1 + (h / 23) % 5], 'San Antonio', 'TX',
            (array['78201', '78212', '78228', '78229', '78240'])[1 + (h / 29) % 5],
            'demo:900' || lpad((h % 100)::text, 2, '0') || lpad((h % 10000)::text, 4, '0'), lpad((h % 10000)::text, 4, '0'),
            case when (h / 31) % 10 < 8 then 'direct_deposit' else 'check' end, '123456780',
            'demo:' || lpad((h % 1000000000)::text, 9, '7'), right(lpad((h % 1000000000)::text, 9, '7'), 4), case when (h / 37) % 5 = 0 then 'savings' else 'checking' end);
    if (h / 41) % 3 = 0 then
      insert into public.payroll_deductions (workspace_id, staff_id, kind, label, percent) values (ws, s.id, '401k', '401(k)', 4);
    end if;
    if (h / 43) % 2 = 0 then
      insert into public.payroll_deductions (workspace_id, staff_id, kind, label, amount) values (ws, s.id, 'section125', 'Health insurance', 86.50);
    end if;
  end loop;

  -- The two paydays before the period that just ended, approved and paid (as far back as the clock goes).
  for k in reverse 2 .. 1 loop
    continue when anchor - 14 * k - 13 < date_trunc('month', today - interval '1 month')::date;
    insert into public.pay_runs (workspace_id, period_start, period_end, pay_date)
    values (ws, anchor - 14 * k - 13, anchor - 14 * k, app.payday(anchor - 14 * k, 4)) returning id into v_run;
    perform app.pay_run_calc(v_run);
    for s in select st.id from public.pay_stubs st join public.staff sf on sf.id = st.staff_id where st.run_id = v_run and st.pay_method = 'check' and st.net > 0 order by sf.name loop
      update public.pay_stubs set check_number = n where id = s.id;
      n := n + 1;
    end loop;
    update public.pay_runs set status = 'paid', approved_at = (pay_date - 2)::timestamp at time zone w.timezone, paid_at = pay_date::timestamp at time zone w.timezone
     where id = v_run;
  end loop;
  update public.payroll_settings set next_check = n where workspace_id = ws;
end $$;
