-- RULE-001..: the company's leave and salary rules.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.org() returns uuid language sql security definer as $$ select test.org('TEST_ORG') $$;
create or replace function pg_temp.yr() returns integer language sql security definer as $$
  select hrms.leave_year_of((select leave_year_start_month from hrms.organizations where id = pg_temp.org()), hrms.org_today(pg_temp.org())) $$;
create or replace function pg_temp.typ(p_cat text) returns uuid language sql security definer as $$
  select id from hrms.leave_types where org_id = pg_temp.org() and category = p_cat and active and code <> 'COMP_OFF' order by (code in ('PL','ML','UL')) desc, created_at limit 1 $$;
create or replace function pg_temp.pay(p_code text, p_month date) returns jsonb language sql security definer as $$
  select summary from hrms.month_deductions(pg_temp.org(), array[test.emp(p_code)], p_month, now()) $$;
create or replace function pg_temp.given(p_code text, p_cat text, p_year integer) returns integer language sql security definer as $$
  select coalesce(sum(l.units), 0)::integer from hrms.leave_accounts a join hrms.leave_ledger l on l.account_id = a.id
  where a.employee_id = test.emp(p_code) and a.leave_type_id = pg_temp.typ(p_cat) and a.leave_year = p_year $$;
insert into hrms.leave_types (org_id, code, name, paid, requires_attachment, attachment_class, backdate_days)
values (pg_temp.org(), 'PL', 'Paid leave', true, false, 'general', 7), (pg_temp.org(), 'ML', 'Medical leave', true, true, 'medical', 14),
       (pg_temp.org(), 'UL', 'Unpaid leave', false, false, 'general', 7) on conflict (org_id, code) do nothing;

-- ---- medical type: no limit of days in a row
update hrms.leave_types set max_consecutive_days = 3 where id = pg_temp.typ('medical');
select test.eq((select max_consecutive_days from hrms.leave_types where id = pg_temp.typ('medical')), null::integer, 'RULE-001 medical leave has no limit of days in a row');

-- ---- allowances for next year: a whole year to look at
insert into hrms.leave_policies (org_id, leave_type_id, leave_year, annual_units, monthly, state, published_at)
values (pg_temp.org(), pg_temp.typ('paid'), pg_temp.yr() + 1, 24, true, 'published', now()),
       (pg_temp.org(), pg_temp.typ('medical'), pg_temp.yr() + 1, 24, false, 'published', now());
select hrms.allocate_policy_for_employee(p.id, test.emp('EMP01'), null) from hrms.leave_policies p where p.org_id = pg_temp.org() and p.leave_year = pg_temp.yr() + 1;
select hrms.allocate_policy_for_employee(p.id, test.emp('EMP01'), null) from hrms.leave_policies p where p.org_id = pg_temp.org() and p.leave_year = pg_temp.yr() + 1;
select test.eq(pg_temp.given('EMP01', 'paid', pg_temp.yr() + 1), 24, 'RULE-002 12 paid days a year, once');
select test.eq(pg_temp.given('EMP01', 'medical', pg_temp.yr() + 1), 24, 'RULE-002 12 medical days a year, once');
select test.eq((select count(*)::integer from hrms.leave_allocations al join hrms.leave_accounts a on a.id = al.account_id
  where a.employee_id = test.emp('EMP01') and a.leave_type_id = pg_temp.typ('paid') and a.leave_year = pg_temp.yr() + 1
    and al.granted_units = 2 and al.valid_to = make_date(pg_temp.yr() + 2, 1, 1) and extract(day from al.valid_from) = 1), 12,
  'RULE-003 one paid day is added each month and stays until the year ends');

-- Reserve helper: p_days whole days ending on the last day of a month.
create or replace function pg_temp.take(p_code text, p_cat text, p_from date, p_days integer) returns text language plpgsql security definer as $$
declare v_req uuid; v_t hrms.leave_types; v_d jsonb;
begin
  select * into v_t from hrms.leave_types where id = pg_temp.typ(p_cat);
  select jsonb_agg(jsonb_build_object('day', p_from + i, 'slot', 'FULL', 'units', 2, 'leave_year', extract(year from p_from + i)::integer)) into v_d from generate_series(0, p_days - 1) i;
  insert into hrms.requests (org_id, employee_id, kind, state, leave_type_id, start_date, end_date, units)
  values (pg_temp.org(), test.emp(p_code), 'leave', 'submitted', v_t.id, p_from, p_from + p_days - 1, p_days * 2) returning id into v_req;
  perform hrms.reserve_leave(pg_temp.org(), test.emp(p_code), v_req, 1, v_t, v_d);
  return 'ok';
exception when others then return left(sqlerrm, 40);
end; $$;
create or replace function pg_temp.ny(p_m integer, p_d integer) returns date language sql as $$ select make_date(pg_temp.yr() + 1, p_m, p_d) $$;
select test.ok(pg_temp.take('EMP01', 'paid', pg_temp.ny(2, 1), 3) <> 'ok', 'RULE-004 by February only 2 paid days exist');
select test.eq(pg_temp.take('EMP01', 'paid', pg_temp.ny(3, 1), 1), 'ok', 'RULE-005 a March day');
select test.eq(pg_temp.take('EMP01', 'paid', pg_temp.ny(2, 1), 2), 'ok', 'RULE-005 does not eat the days of January and February');
select test.ok(pg_temp.take('EMP01', 'paid', pg_temp.ny(3, 10), 1) <> 'ok', 'RULE-006 and nothing is left in March');
select test.eq(pg_temp.take('EMP01', 'paid', pg_temp.ny(12, 1), 9), 'ok', 'RULE-007 the rest is carried to December');
select test.eq(pg_temp.take('EMP01', 'medical', pg_temp.ny(5, 1), 12), 'ok', 'RULE-008 all 12 medical days in one go');
select test.ok(pg_temp.take('EMP01', 'medical', pg_temp.ny(6, 1), 1) <> 'ok', 'RULE-008 and no 13th');

-- ---- automatic, idempotent, and it respects what HR set
with a as (insert into hrms.leave_accounts (org_id, employee_id, leave_type_id, leave_year)
  values (pg_temp.org(), test.emp('EMP03'), pg_temp.typ('paid'), pg_temp.yr()) returning id),
al as (insert into hrms.leave_allocations (org_id, account_id, source, valid_from, valid_to, operation_id, created_at)
  select pg_temp.org(), a.id, 'manual', make_date(pg_temp.yr(), 1, 1), make_date(pg_temp.yr() + 1, 1, 1), gen_random_uuid(), now() - interval '9 days' from a returning id, account_id)
insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id)
  select pg_temp.org(), al.account_id, al.id, 'allocate', 10, gen_random_uuid() from al;
select hrms.ensure_leave_rules(pg_temp.org()); select hrms.ensure_leave_rules(pg_temp.org());
select test.eq(pg_temp.given('EMP03', 'paid', pg_temp.yr()), 10, 'RULE-009 days given by hand before stay as they are; the others still get theirs');
select test.eq(pg_temp.given('EMP02', 'medical', pg_temp.yr()), 24, 'RULE-010 medical days come by themselves');
select test.eq(pg_temp.given('EMP02', 'paid', pg_temp.yr()), 2 * (13 - extract(month from hrms.org_today(pg_temp.org()))::integer), 'RULE-010 paid days from the month the rule began');
select test.eq(pg_temp.given('EMP01', 'paid', pg_temp.yr() + 1), 24, 'RULE-011 nobody gets them twice');
select test.login('HR01');
select test.ok(public.save_leave_policy(pg_temp.typ('paid'), pg_temp.yr() + 1, 36, null, null, false) is not null, 'RULE-012 HR changes the yearly days');
select test.as_admin_db();
select test.eq(pg_temp.given('EMP01', 'paid', pg_temp.yr() + 1), 36, 'RULE-012 people get the difference');
select test.login('HR01');
select public.adjust_leave_balance(test.emp('EMP02'), pg_temp.typ('paid'), pg_temp.yr() + 1, -5, 'Test');
select test.throws($$select public.adjust_leave_balance(test.emp('HR01'), pg_temp.typ('paid'), pg_temp.yr() + 1, 2, 'Mine')$$, 'ACCESS_DENIED', 'RULE-013 not HR''s own balance');
select test.as_admin_db();
select test.eq(pg_temp.given('EMP02', 'paid', pg_temp.yr() + 1), 31, 'RULE-013 taking days away works across the months');

-- ---- salary by calendar days: 21,000 a month, 11 December to 10 March = 63,000
create or replace function pg_temp.sal(p_code text, p_amount numeric) returns void language sql security definer as $$
  insert into hrms.salary_profiles (employee_id, org_id, monthly_salary) values (test.emp(p_code), pg_temp.org(), p_amount)
  on conflict (employee_id) do update set monthly_salary = excluded.monthly_salary $$;
update hrms.employees set join_date = '2024-12-11', end_date = '2025-03-10' where id = test.emp('EMP03');
select pg_temp.sal('EMP03', 21000);
create or replace function pg_temp.plain(p_code text, p_month date) returns numeric language sql security definer as $$
  select round(21000 * (summary ->> 'employed_days')::numeric / (summary ->> 'days_in_month')::numeric, 2)
  from hrms.month_deductions(pg_temp.org(), array[test.emp(p_code)], p_month, now()) $$;
select test.eq(pg_temp.plain('EMP03', '2024-12-01') + pg_temp.plain('EMP03', '2025-01-01') + pg_temp.plain('EMP03', '2025-02-01') + pg_temp.plain('EMP03', '2025-03-01'),
  63000.00, 'RULE-020 three months from the 11th to the 10th add up to three salaries');
select hrms.ensure_schedule_instances(pg_temp.org(), array[test.emp('EMP03')], '2025-03-01', '2025-03-31');
select test.eq((pg_temp.pay('EMP03', '2025-04-01') ->> 'estimated_pay')::numeric, 0::numeric, 'RULE-021 nothing after the last day');

-- ---- one month of attendance for EMP01: late, permission, half day, absence
create or replace function pg_temp.m() returns date language sql as $$ select (date_trunc('month', current_date) - interval '2 months')::date $$;
select pg_temp.sal('EMP01', 30000);
select hrms.ensure_schedule_instances(pg_temp.org(), array[test.emp('EMP01')], pg_temp.m(), (pg_temp.m() + interval '1 month - 1 day')::date);
create temporary table wd as select w.*, row_number() over (order by shift_date) as n from hrms.work_schedule_instances w
  where employee_id = test.emp('EMP01') and is_required and shift_date between pg_temp.m() and (pg_temp.m() + interval '1 month - 1 day')::date;
insert into hrms.attendance_sessions (org_id, employee_id, schedule_instance_id, shift_date, state, effective_in_at, effective_out_at)
select org_id, employee_id, id, shift_date, 'closed', start_at + case when n <= 4 then interval '54 minutes' else interval '0' end, end_at from wd where n <> 10;
insert into hrms.pay_rules (org_id, from_month, late_rule) values (pg_temp.org(), date '2000-01-01', 'time');
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'late_penalty_days')::numeric,
  round((select sum(54 * 60 / extract(epoch from (end_at - start_at))) from wd where n <= 4), 2), 'RULE-030 late: only the time missed is cut');
insert into hrms.pay_rules (org_id, from_month, late_rule) values (pg_temp.org(), pg_temp.m(), 'four_lates');
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'late_penalty_days')::numeric, 1::numeric, 'RULE-031 the older rule still works');
update hrms.pay_rules set late_rule = 'none' where org_id = pg_temp.org();
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'cut_days')::numeric, 1::numeric, 'RULE-032 late costs nothing: only the missed day is cut');
-- Permission of 54 minutes on day 6.
insert into hrms.requests (org_id, employee_id, kind, state, target_shift_date) select pg_temp.org(), test.emp('EMP01'), 'permission', 'approved', shift_date from wd where n in (6, 10);
insert into hrms.permissions (org_id, employee_id, work_date, from_at, to_at, request_id, approved_by)
select pg_temp.org(), test.emp('EMP01'), wd.shift_date, start_at + interval '3 hours', start_at + interval '3 hours 54 minutes', q.id, test.emp('HR01')
from wd join hrms.requests q on q.kind = 'permission' and q.target_shift_date = wd.shift_date;
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'permission_days')::numeric,
  round((select 54 * 60 / extract(epoch from (end_at - start_at)) from wd where n = 6), 2), 'RULE-033 permission hours are cut, not on a day already unpaid');
-- HR marks the morning of the missed day as a half day: that half is cut as a
-- half day, the other half as an absence. The day is never cut more than once.
insert into hrms.half_day_marks (org_id, employee_id, work_date, half, reason, marked_by) select pg_temp.org(), test.emp('EMP01'), shift_date, 'first', 'Agreed with HR', test.emp('HR01') from wd where n = 10;
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'unpaid_without_permission_days')::numeric, 0.5, 'RULE-034 a half day marked by HR counts');
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'half_day_cut_days')::numeric, 0.5, 'RULE-034 and the marked half is not paid');
select test.eq((pg_temp.pay('EMP01', pg_temp.m()) ->> 'cut_days')::numeric - (pg_temp.pay('EMP01', pg_temp.m()) ->> 'permission_days')::numeric, 1.0, 'RULE-034 one missed day is one day');
delete from hrms.half_day_marks where employee_id = test.emp('EMP01');

-- ---- HR and Admin change anything
grant select on wd to authenticated;
select test.login('HR01');
select test.throws($$select public.save_pay_rules('maybe')$$, 'VALIDATION_FAILED', 'RULE-040 a real choice');
select test.eq(public.save_pay_rules('time') -> 'data' ->> 'late_rule', 'time', 'RULE-040 HR sets what late costs');
create temporary table adj as select (public.save_pay_adjustment(test.emp('EMP01'), pg_temp.m(), 'Diwali bonus', 1500) -> 'data' ->> 'id')::uuid as id;
select public.save_pay_adjustment(test.emp('EMP01'), pg_temp.m(), 'Advance', -500);
select test.throws($$select public.save_pay_adjustment(test.emp('HR01'), pg_temp.m(), 'For me', 1500)$$, 'ACCESS_DENIED', 'RULE-041 not HR''s own salary');
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'additions')::numeric, 1500::numeric, 'RULE-042 extra pay is added');
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'other_cuts')::numeric, 500::numeric, 'RULE-042 and another cut taken off');
select public.remove_pay_adjustment(id) from adj;
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'additions')::numeric, 0::numeric, 'RULE-042 removed again');
-- Attendance: the missed day becomes a worked day, then goes back.
select public.set_attendance_day(test.emp('EMP01'), (select shift_date from wd where n = 10), '10:00', '19:00', 'Machine was off');
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'unpaid_without_permission_days')::numeric, 0::numeric, 'RULE-043 HR sets the times of a missed day');
select public.set_attendance_day(test.emp('EMP01'), (select shift_date from wd where n = 11), '10:00', '18:00', 'Left early');
select test.throws($$select public.set_attendance_day(test.emp('EMP01'), (select shift_date from wd where n = 11), '18:00', '10:00', 'Wrong way')$$, 'VALIDATION_FAILED', 'RULE-043 out after in');
select public.set_attendance_day(test.emp('EMP01'), (select shift_date from wd where n = 10), '', '', 'Undo');
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'unpaid_without_permission_days')::numeric, 1::numeric, 'RULE-043 and can take it back');
-- Leave recorded by HR: unpaid half, then removed.
create temporary table rec as select (public.record_leave(test.emp('EMP01'), pg_temp.typ('unpaid'), (select shift_date from wd where n = 10), null, 'AM', 'Told us by phone') -> 'data' ->> 'request_id')::uuid as id;
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'unpaid_with_permission_days')::numeric, 0.5, 'RULE-044 HR records a half day');
select test.throws($$select public.record_leave(test.emp('EMP01'), pg_temp.typ('unpaid'), (select shift_date from wd where n = 5), null, null, 'They worked')$$, 'LEAVE_ATTENDANCE_CONFLICT', 'RULE-044 not over a worked day');
select public.remove_leave(id, 'By mistake') from rec;
select test.eq((public.get_month_summary(test.emp('EMP01'), pg_temp.m()) -> 'data' ->> 'unpaid_with_permission_days')::numeric, 0::numeric, 'RULE-044 and removes it');
select test.throws($$select public.set_attendance_day(test.emp('HR01'), (select shift_date from wd where n = 10), '10:00', '19:00', 'Mine')$$, 'ACCESS_DENIED', 'RULE-045 not HR''s own day');

-- ---- onboarding in one go
select public.save_onboarding(test.emp('EMP02'), jsonb_build_object(
  'work', jsonb_build_object('designation', 'Trainee', 'employment_type', 'intern', 'university', 'Test University', 'student_no', 'S-1', 'end_date', (current_date + 80)::text),
  'private', jsonb_build_object('personal_phone', '+91 90000 00000', 'address', '1 Test Road'),
  'monthly_salary', '21000',
  'bank', jsonb_build_object('bank_name', 'Test Bank', 'account_holder', 'Employee E2', 'account_number', '1234567890', 'ifsc', 'TEST0001234')));
select test.eq(public.get_employee(test.emp('EMP02')) -> 'data' ->> 'employment_type', 'intern', 'RULE-050 work details saved');
select test.eq(public.get_employee(test.emp('EMP02')) -> 'data' ->> 'end_date', (current_date + 80)::text, 'RULE-050 last day saved');
select test.eq(public.get_employee(test.emp('EMP02')) -> 'data' -> 'private' ->> 'address', '1 Test Road', 'RULE-050 personal details saved');
select test.eq((public.get_employee_salary(test.emp('EMP02')) -> 'data' -> 'profile' ->> 'monthly_salary')::numeric, 21000::numeric, 'RULE-050 salary saved');
select test.eq(public.get_employee_salary(test.emp('EMP02')) -> 'data' -> 'profile' ->> 'account_last4', '7890', 'RULE-050 bank account saved');
select test.throws($$select public.save_onboarding(test.emp('EMP02'), '{"work":{"designation":"Changed"},"bank":{"bank_name":"X","account_holder":"Y","account_number":"1","ifsc":"BAD"}}')$$, 'VALIDATION_FAILED', 'RULE-051 a wrong part');
select test.eq(public.get_employee(test.emp('EMP02')) -> 'data' ->> 'designation', 'Trainee', 'RULE-051 saves nothing');
select test.throws($$select public.set_employee_bank(test.emp('HR01'), 'B', 'H', '1234567', 'TEST0001234')$$, 'ACCESS_DENIED', 'RULE-052 HR''s own account is an Admin''s job');

-- ---- HR sees what is left on the day of the leave, not one month's day
select test.as_admin_db();
with r as (insert into hrms.requests (org_id, employee_id, kind, state, leave_type_id, start_date, end_date, units, assigned_reviewer_id)
  values (pg_temp.org(), test.emp('EMP01'), 'leave', 'submitted', pg_temp.typ('paid'), pg_temp.ny(12, 20), pg_temp.ny(12, 20), 2, test.emp('HR01')) returning id, org_id)
insert into hrms.request_revisions (request_id, revision_no, payload, created_by) select id, 1, '{"days": []}', test.emp('EMP01') from r;
create temporary table rv as select id from hrms.requests where employee_id = test.emp('EMP01') and start_date = pg_temp.ny(12, 20);
grant select on rv to authenticated;
create temporary table want as select sum(av.available)::integer as n from hrms.leave_accounts a cross join lateral hrms.allocation_availability(array[a.id]) av
  where a.employee_id = test.emp('EMP01') and a.leave_type_id = pg_temp.typ('paid') and a.leave_year = pg_temp.yr() + 1;
grant select on want to authenticated;
select test.login('HR01');
create temporary table seen as select public.open_request_for_review((select id from rv), null) -> 'data' -> 'balance' as j;
select test.eq(jsonb_array_length(j), 1, 'RULE-055 one balance for the leave year') from seen;
select test.eq((j -> 0 ->> 'available')::integer, (select n from want), 'RULE-055 all monthly days until then') from seen;

-- ---- employees only look
select test.login('EMP01');
select test.throws($$select public.update_my_profile('{"address":"New"}', 1)$$, 'ACCESS_DENIED', 'RULE-060 not the profile');
select test.throws($$select public.save_profile_details_request(null, '{"address":"New"}', 1, null, gen_random_uuid())$$, 'ACCESS_DENIED', 'RULE-060 not by request');
select test.throws($$select public.save_bank_details_request(null, 'B', 'H', '12345', 'TEST0001234', 'x', null, null, gen_random_uuid())$$, 'ACCESS_DENIED', 'RULE-060 not the bank account');
select test.eq(public.list_my_documents() -> 'data' ->> 'can_upload', 'false', 'RULE-061 no document button');
select test.throws($$select public.save_onboarding(test.emp('EMP01'), '{"monthly_salary":"99999"}')$$, 'ACCESS_DENIED', 'RULE-062 not the salary');
select test.throws($$select public.set_attendance_day(test.emp('EMP01'), current_date - 1, '10:00', '19:00', 'Mine')$$, 'ACCESS_DENIED', 'RULE-062 not the attendance');
select test.throws($$select public.record_leave(test.emp('EMP01'), pg_temp.typ('paid'), current_date, null, null, 'Mine')$$, 'ACCESS_DENIED', 'RULE-062 not leave without asking');
select test.throws($$select public.save_pay_rules('none')$$, 'ACCESS_DENIED', 'RULE-062 not the pay rule');
select test.throws($$select public.outdoor_punch_in('Shoot at the lake', gen_random_uuid(), null, null)$$, 'VALIDATION_FAILED', 'RULE-063 outdoor needs photo and place');
select test.as_admin_db();
-- ---- a coming holiday can be taken back
select test.login('HR01');
create temporary table hol as select (public.save_holiday(null, (select min(d)::date from generate_series(current_date + 20, current_date + 30, interval '1 day') d
  where extract(isodow from d) = 3), 'Test holiday', null, null) -> 'data' ->> 'id')::uuid as id;
grant select on hol to authenticated;
select public.publish_holidays(array[(select id from hol)]);
select test.login('EMP01');
select test.throws(format('select public.remove_holiday(%L)', (select id from hol)), 'ACCESS_DENIED', 'RULE-070 employees cannot remove a holiday');
select test.login('HR01');
select public.remove_holiday((select id from hol));
select test.as_admin_db();
select test.eq((select state from hrms.holidays where id = (select id from hol)), 'withdrawn', 'RULE-071 HR takes a holiday back');
select test.eq((select count(*)::integer from hrms.work_schedule_instances w join hrms.holidays h on h.id = (select id from hol)
  where w.shift_date = h.holiday_date and w.org_id = h.org_id and w.kind = 'holiday'), 0, 'RULE-072 the day is a working day again');

rollback;
