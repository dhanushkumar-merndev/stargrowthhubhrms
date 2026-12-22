-- PAY-001..: pay follows the days worked; a payslip can be corrected and deleted.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.m() returns date language sql as $$
  select (date_trunc('month', current_date) - interval '2 months')::date $$;
create or replace function pg_temp.dim() returns numeric language sql as $$
  select extract(day from pg_temp.m() + interval '1 month - 1 day') $$;
create or replace function pg_temp.pay(p_code text, p_month date, p_now timestamptz default now()) returns jsonb language sql security definer as $$
  select summary from hrms.month_deductions(test.org('TEST_ORG'), array[test.emp(p_code)], p_month, p_now) $$;
insert into hrms.salary_profiles (employee_id, org_id, monthly_salary) values
  (test.emp('EMP01'), test.org('TEST_ORG'), 30000), (test.emp('EMP02'), test.org('TEST_ORG'), 30000)
on conflict (employee_id) do update set monthly_salary = excluded.monthly_salary;
select hrms.ensure_schedule_instances(test.org('TEST_ORG'), array[test.emp('EMP01'), test.emp('EMP02')],
  pg_temp.m(), (pg_temp.m() + interval '1 month - 1 day')::date);
-- EMP01 works all but two working days.
create temporary table wd as select id, shift_date, start_at, end_at, row_number() over (order by shift_date) as n
  from hrms.work_schedule_instances where employee_id = test.emp('EMP01') and is_required
   and shift_date between pg_temp.m() and (pg_temp.m() + interval '1 month - 1 day')::date;
insert into hrms.attendance_sessions (org_id, employee_id, schedule_instance_id, shift_date, state, effective_in_at, effective_out_at)
select test.org('TEST_ORG'), test.emp('EMP01'), id, shift_date, 'closed', start_at, end_at from wd where n > 2;

select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'paid_days')::numeric, pg_temp.dim() - 2, 'PAY-001 two absent days are not paid');
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'earned_so_far')::numeric, round(30000 * (pg_temp.dim() - 2) / pg_temp.dim(), 2),
  'PAY-002 pay = salary / days in the month x paid days');
select test.eq(pg_temp.pay('EMP01', pg_temp.m()) ->> 'earned_so_far', pg_temp.pay('EMP01', pg_temp.m()) ->> 'estimated_pay',
  'PAY-003 a finished month has one figure');
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'no_shift_days')::integer, 0, 'PAY-003 every day has a shift plan');
-- EMP03 joined on the 11th and never came: neither the first ten days nor the absences are paid.
update hrms.employees set join_date = pg_temp.m() + 10 where id = test.emp('EMP03');
insert into hrms.salary_profiles (employee_id, org_id, monthly_salary) values (test.emp('EMP03'), test.org('TEST_ORG'), 30000)
on conflict (employee_id) do update set monthly_salary = excluded.monthly_salary;
select hrms.ensure_schedule_instances(test.org('TEST_ORG'), array[test.emp('EMP03')], pg_temp.m(), (pg_temp.m() + interval '1 month - 1 day')::date);
select test.eq((pg_temp.pay('EMP03', pg_temp.m()) ->> 'employed_days')::numeric, pg_temp.dim() - 10, 'PAY-004 a mid-month joiner is counted from the joining day');
select test.eq((pg_temp.pay('EMP03', pg_temp.m()) ->> 'paid_days')::numeric,
  pg_temp.dim() - 10 - (select count(*) from wd where shift_date >= pg_temp.m() + 10), 'PAY-004 and absences come off those days');
select test.eq((pg_temp.pay('EMP02', pg_temp.m()) ->> 'earned_so_far')::numeric,
  round(30000 * (pg_temp.dim() - (select count(*) from wd)) / pg_temp.dim(), 2), 'PAY-005 never came: only days off are paid');
-- This month: only the days so far, and today not before the shift starts.
select hrms.ensure_schedule_instances(test.org('TEST_ORG'), array[test.emp('EMP02')], date_trunc('month', current_date)::date, hrms.org_today(test.org('TEST_ORG')));
select test.ok((pg_temp.pay('EMP02', current_date) ->> 'earned_so_far')::numeric <= (pg_temp.pay('EMP02', current_date) ->> 'estimated_pay')::numeric,
  'PAY-006 earned so far is never above the month estimate');
select test.eq((pg_temp.pay('EMP02', current_date) ->> 'counted_days')::integer,
  extract(day from hrms.org_today(test.org('TEST_ORG')))::integer - (select count(*)::integer from hrms.attendance_rows(
    test.org('TEST_ORG'), array[test.emp('EMP02')], hrms.org_today(test.org('TEST_ORG')), hrms.org_today(test.org('TEST_ORG')), now()) r
    where r.status in ('upcoming', 'not_yet_in')), 'PAY-007 today counts once it has started');

select test.login('HR01');
create temporary table sheet as select public.get_month_deductions(pg_temp.m(), null, 200, 0) -> 'data' as d;
select test.eq((select (x ->> 'earned_so_far')::numeric from sheet, jsonb_array_elements(d -> 'rows') x where x -> 'employee' ->> 'code' = 'EMP01'),
  round(30000 * (pg_temp.dim() - 2) / pg_temp.dim(), 2), 'PAY-008 the salary list shows each person''s pay');
select test.eq((select (d -> 'totals' ->> 'earned_so_far')::numeric from sheet),
  (select sum((x ->> 'earned_so_far')::numeric) from sheet, jsonb_array_elements(d -> 'rows') x), 'PAY-009 the total adds up');
select test.login('EMP01');
select test.throws(format('select public.get_month_deductions(%L)', pg_temp.m()), 'ACCESS_DENIED', 'PAY-010 employees cannot open the salary list');
select test.ok((public.get_month_summary(null, pg_temp.m()) -> 'data') ? 'earned_so_far', 'PAY-011 employees see their own pay');

-- ------------------------------------------------------------ payslips
select test.as_admin_db();
create or replace function pg_temp.slip(p_code text, p_month date) returns uuid language plpgsql security definer as $$
declare v_org uuid := test.org('TEST_ORG'); v_rec uuid; v_ver uuid; v_id uuid;
begin
  insert into hrms.file_records (org_id, owner_employee_id, class, period_start, period_end)
  values (v_org, test.emp(p_code), 'payslip', p_month, (p_month + interval '1 month - 1 day')::date) returning id into v_rec;
  insert into hrms.file_versions (org_id, file_record_id, version_no, state, object_key, size_bytes, sha256, detected_mime, published_at)
  values (v_org, v_rec, 1, 'published', v_org || '/' || gen_random_uuid(), 1000, repeat('a', 64), 'application/pdf', now()) returning id into v_ver;
  update hrms.file_records set current_version_id = v_ver where id = v_rec;
  insert into hrms.payslips (org_id, employee_id, salary_month, file_record_id, current_file_version_id, published_at, net_amount)
  values (v_org, test.emp(p_code), p_month, v_rec, v_ver, now(), 25000) returning id into v_id;
  return v_id;
end $$;
create temporary table ps as select pg_temp.slip('EMP01', pg_temp.m()) as id, pg_temp.slip('HR01', pg_temp.m()) as own;
grant select on ps to authenticated;
select test.login('EMP01');
select test.throws(format('select public.remove_payslip(%L, %L, 1)', (select id from ps), 'x y z'), 'ACCESS_DENIED', 'SLIP-001 employees cannot delete a payslip');
select test.login('HR01');
select test.throws(format('select public.remove_payslip(%L, %L, 1)', (select own from ps), 'Wrong file'), 'ACCESS_DENIED', 'SLIP-002 HR cannot delete their own');
select test.throws(format('select public.remove_payslip(%L, %L, 1)', (select id from ps), ' '), 'VALIDATION_FAILED', 'SLIP-003 a reason is needed');
select test.throws(format('select public.remove_payslip(%L, %L, 9)', (select id from ps), 'Wrong file'), 'STALE_VERSION', 'SLIP-004 an old copy cannot delete');
select test.eq((public.list_payslip_uploads(test.emp('EMP01'), null) -> 'data' -> 'rows' -> 0 ->> 'net_amount')::numeric, 25000::numeric, 'SLIP-005 the list shows the amount');
select test.eq((public.set_payslip_amount(test.emp('EMP01'), pg_temp.m(), 26000) -> 'data' ->> 'net_amount')::numeric, 26000::numeric, 'SLIP-006 the amount can be corrected');
select test.eq((public.remove_payslip((select id from ps), 'Wrong file', 2) ->> 'version')::integer, 3, 'SLIP-007 deleted');
select test.eq((public.list_payslip_uploads(test.emp('EMP01'), null) -> 'data' ->> 'total')::integer, 0, 'SLIP-008 it leaves the list');
select test.throws(format('select public.remove_payslip(%L, %L, 3)', (select id from ps), 'Wrong file'), 'CONFLICT', 'SLIP-009 only once');
select test.login('EMP01');
select test.eq((select s ->> 'status' from jsonb_array_elements(public.list_my_payslips() -> 'data' -> 'slots') s
  where (s ->> 'salary_month')::date = pg_temp.m()), 'missing', 'SLIP-010 the employee no longer sees it');
select test.eq((public.get_my_salary() -> 'data' ->> 'lifetime_paid')::numeric, 0::numeric, 'SLIP-011 it no longer counts as paid');
select test.as_admin_db();
select test.eq((select count(*)::integer from hrms.file_purge_queue), 1, 'SLIP-012 the file is queued for removal from storage');
select test.eq((select changes ->> 'reason' from hrms.audit_logs where action = 'payslip.removed'), 'Wrong file', 'SLIP-013 who and why stay in the log');
-- The same month can be uploaded again.
select test.as_service();
select test.eq((select (public.internal_begin_upload(p.auth_user_id, p.session_id, p.alias, 'payslip', test.emp('EMP01'), pg_temp.m(), null, null,
  'again.pdf', 1000, 'application/pdf') ->> 'version_no')::integer from test.people p where p.code = 'HR01'), 2, 'SLIP-014 a new file can be uploaded for the month');
rollback;
