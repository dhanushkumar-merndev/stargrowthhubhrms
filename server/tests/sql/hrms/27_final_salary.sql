-- FINAL-001..: the calculated salary can be changed, and a finalised month stays fixed.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.m() returns date language sql as $$ select (date_trunc('month', current_date) - interval '2 months')::date $$;
insert into hrms.salary_profiles (employee_id, org_id, monthly_salary)
select test.emp(c), test.org('TEST_ORG'), 30000 from unnest(array['EMP01', 'EMP02', 'HR01', 'ADMIN01']) c
on conflict (employee_id) do update set monthly_salary = excluded.monthly_salary;
create or replace function pg_temp.mine(p_code text, p_key text) returns text language sql as $$
  select public.get_month_summary(test.emp(p_code), pg_temp.m()) -> 'data' ->> p_key $$;
create or replace function pg_temp.set(p_code text, p_amount text, p_note text, p_v integer) returns text language sql as $$
  select format('select public.save_final_salary(%L, %L, %s, %L, %s)', test.emp(p_code), pg_temp.m(), p_amount, p_note, p_v) $$;

select test.login('EMP01');
select test.throws(pg_temp.set('EMP01', '50000', 'Please', 0), 'ACCESS_DENIED', 'FINAL-001 employees cannot set a salary');
select test.throws(format('select public.finalise_pay_month(%L)', pg_temp.m()), 'ACCESS_DENIED', 'FINAL-001 or finalise a month');

select test.login('HR01');
select test.throws(pg_temp.set('HR01', '50000', 'For me', 0), 'ACCESS_DENIED', 'FINAL-002 HR cannot set their own');
select test.throws(pg_temp.set('EMP01', '25000', '', 0), 'VALIDATION_FAILED', 'FINAL-003 a changed amount needs a note');
select test.throws(pg_temp.set('EMP01', '-5', 'Wrong', 0), 'VALIDATION_FAILED', 'FINAL-003 and a real amount');
select test.throws(pg_temp.set('EMP03', '5', 'No salary', 0), 'VALIDATION_FAILED', 'FINAL-003 the salary is set first');
select test.eq((public.save_final_salary(test.emp('EMP01'), pg_temp.m(), 25000, 'Agreed with the founder', 0) -> 'data' ->> 'final_amount')::numeric, 25000::numeric, 'FINAL-004 HR changes the amount');
select test.throws(pg_temp.set('EMP01', '26000', 'Again', 0), 'STALE_VERSION', 'FINAL-004 an old copy cannot save');
select test.eq((public.get_month_deductions(pg_temp.m()) -> 'data' -> 'totals' ->> 'not_final')::integer, 4, 'FINAL-005 four people are not final yet');

select test.login('EMP01');
select test.ok(pg_temp.mine('EMP01', 'final_amount') is null, 'FINAL-006 the person does not see an amount that is not final');

select test.login('HR01');
create temporary table before as select pg_temp.mine('EMP02', 'estimated_pay') as pay;
select test.eq((public.finalise_pay_month(pg_temp.m()) -> 'data' ->> 'finalised')::integer, 4, 'FINAL-010 the month is finalised');
select test.throws(format('select public.finalise_pay_month(%L)', pg_temp.m()), 'CONFLICT', 'FINAL-010 once');
select test.eq(pg_temp.mine('EMP02', 'final_amount')::numeric, (select pay::numeric from before), 'FINAL-011 others keep the calculated amount');
select test.eq(pg_temp.mine('EMP01', 'final_amount')::numeric, 25000::numeric, 'FINAL-011 the changed one stays changed');
select test.throws(format('select public.save_pay_adjustment(%L, %L, %L, 500)', test.emp('EMP01'), pg_temp.m(), 'Bonus'), 'CONFLICT', 'FINAL-012 no additions to a final month');

-- Salary and attendance change afterwards: the finalised month does not move.
select test.as_admin_db();
update hrms.salary_profiles set monthly_salary = 60000 where employee_id = test.emp('EMP02');
select test.login('EMP02');
select test.eq(pg_temp.mine('EMP02', 'final_amount')::numeric, (select pay::numeric from before), 'FINAL-013 a raise does not change a final month');
select test.eq(pg_temp.mine('EMP02', 'monthly_salary')::numeric, 30000::numeric, 'FINAL-013 nor the figures behind it');
select test.ok(pg_temp.mine('EMP02', 'calculated_now') is null, 'FINAL-013 only payroll sees that it would differ now');
select test.login('HR01');
select test.ok(pg_temp.mine('EMP02', 'calculated_now')::numeric > (select pay::numeric from before), 'FINAL-013 payroll does');

-- Corrected later, with a reason; the payslip follows.
select test.as_admin_db();
create temporary table slip (id uuid);
with r as (insert into hrms.file_records (org_id, owner_employee_id, class, period_start, period_end)
  values (test.org('TEST_ORG'), test.emp('EMP02'), 'payslip', pg_temp.m(), (pg_temp.m() + interval '1 month - 1 day')::date) returning id),
s as (insert into hrms.payslips (org_id, employee_id, salary_month, file_record_id, published_at, net_amount)
  select test.org('TEST_ORG'), test.emp('EMP02'), pg_temp.m(), id, now(), 1 from r returning id)
insert into slip select id from s;
select test.eq((select net_amount from hrms.payslips p join slip using (id)), (select pay::numeric from before), 'FINAL-020 a payslip of a final month carries the final amount');
select test.login('HR01');
select test.throws(format('select public.set_payslip_amount(%L, %L, 5)', test.emp('EMP02'), pg_temp.m()), 'CONFLICT', 'FINAL-020 and no other');
select test.throws(pg_temp.set('EMP02', '20000', '', 1), 'VALIDATION_FAILED', 'FINAL-021 a later change needs a reason');
select public.save_final_salary(test.emp('EMP02'), pg_temp.m(), 20000, 'Laptop not returned', 1);
select test.as_admin_db();
select test.eq((select net_amount from hrms.payslips p join slip using (id)), 20000::numeric, 'FINAL-022 the payslip follows');
select test.eq((select count(*)::integer from hrms.audit_logs where action = 'salary.final_corrected' and changes ->> 'reason' = 'Laptop not returned'), 1, 'FINAL-023 who and why stay in the log');

-- Opened again: Admin only.
select test.login('HR01');
select test.throws(format('select public.reopen_pay_month(%L, %L)', pg_temp.m(), 'Too early'), 'ACCESS_DENIED', 'FINAL-030 HR cannot open a final month');
select test.login('ADMIN01');
select test.eq((public.reopen_pay_month(pg_temp.m(), 'Too early') -> 'data' ->> 'reopened')::integer, 4, 'FINAL-031 an Admin can');
select test.eq(pg_temp.mine('EMP01', 'final_amount')::numeric, 25000::numeric, 'FINAL-031 amounts set by hand stay');
select test.ok(pg_temp.mine('HR01', 'final_amount') is null, 'FINAL-031 the others are calculated again');
rollback;
