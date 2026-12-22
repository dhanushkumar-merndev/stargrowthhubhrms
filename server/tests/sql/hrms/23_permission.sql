-- PERM-001..010: permission is a few hours inside a working day; HR/Admin
-- decide it, it shows on the day, and a late start it covers is not counted.
begin;
select test.standard_org();
select test.as_admin_db();
select hrms.ensure_schedule_instances(test.org('TEST_ORG'), array[test.emp('EMP01')], current_date - 7, current_date + 14);
create temporary table pday as
  select (array_agg(shift_date order by shift_date))[1] as a, (array_agg(shift_date order by shift_date))[2] as b,
         (array_agg(shift_date order by shift_date))[3] as c
  from hrms.work_schedule_instances
  where employee_id = test.emp('EMP01') and shift_date > current_date and is_required;
create temporary table phours as
  select to_char(start_at at time zone timezone, 'HH24:MI') as s1,
         to_char((start_at + interval '2 hours') at time zone timezone, 'HH24:MI') as s2,
         to_char((start_at + interval '3 hours') at time zone timezone, 'HH24:MI') as s3,
         to_char((start_at + interval '6 hours') at time zone timezone, 'HH24:MI') as s6
  from hrms.work_schedule_instances where employee_id = test.emp('EMP01') and shift_date = (select a from pday);
grant select on pday, phours to authenticated;
create or replace function pg_temp.ask(p_day date, p_from text, p_to text, p_reason text default 'Bank work') returns jsonb
language sql as $$ select public.save_permission_request(null, p_day, p_from, p_to, p_reason, null, gen_random_uuid()) $$;

select test.login('EMP01');
select test.throws(format('select pg_temp.ask(%L, %L, %L)', (select a from pday), (select s1 from phours), (select s6 from phours)),
  'VALIDATION_FAILED', 'PERM-001 more than 4 hours is refused');
select test.throws(format('select pg_temp.ask(%L, %L, %L)', (select a from pday), (select s2 from phours), (select s1 from phours)),
  'VALIDATION_FAILED', 'PERM-002 the end must be after the start');
select test.throws(format('select pg_temp.ask(%L, %L, %L)', current_date - 30, (select s1 from phours), (select s2 from phours)),
  'VALIDATION_FAILED', 'PERM-003 an old day is refused');
select test.throws(format('select pg_temp.ask(%L, %L, %L, %L)', (select a from pday), (select s1 from phours), (select s2 from phours), ' '),
  'VALIDATION_FAILED', 'PERM-004 a reason is required');
select test.throws(format('select pg_temp.ask(%L, %L, %L)', (select a from pday), '9am', (select s2 from phours)),
  'VALIDATION_FAILED', 'PERM-004 the time must be a clock time');
create temporary table q1 as select pg_temp.ask((select a from pday), (select s1 from phours), (select s2 from phours)) as res;
select test.eq((select res -> 'data' ->> 'state' from q1), 'submitted', 'PERM-005 the request is sent');
select test.throws(format('select pg_temp.ask(%L, %L, %L)', (select a from pday), (select s2 from phours), (select s3 from phours)),
  'VALIDATION_FAILED', 'PERM-006 one permission a day');
create temporary table q1b as select public.save_permission_request((res -> 'data' ->> 'id')::uuid, (select a from pday),
  (select s1 from phours), (select s3 from phours), 'Bank work, longer', (res ->> 'version')::integer, gen_random_uuid()) as res from q1;
select test.eq((select res -> 'data' ->> 'state' from q1b), 'submitted', 'PERM-007 it can be changed before HR opens it');
create temporary table q2 as select pg_temp.ask((select b from pday), (select s2 from phours), (select s3 from phours)) as res;
select test.throws(format('select public.open_request_for_review(%L)', (select res -> 'data' ->> 'id' from q1)),
  'ACCESS_DENIED', 'PERM-008 an employee cannot approve it');

select test.as_admin_db();
select test.ok((select count(*) >= 2 and bool_and(n.body like '%asked for permission%') from hrms.notifications n
  where n.kind = 'request.submitted' and n.data ->> 'request_id' = (select res -> 'data' ->> 'id' from q1)),
  'PERM-008 HR and Admin are told');
select test.login('HR02');
create temporary table o as select public.open_request_for_review((res -> 'data' ->> 'id')::uuid) as res from q1 union all
  select public.open_request_for_review((res -> 'data' ->> 'id')::uuid) from q2;
select public.decide_request((res -> 'data' ->> 'id')::uuid, 'approve', null, (res ->> 'version')::integer) from o;

select test.login('EMP01');
create temporary table days as select r from jsonb_array_elements(
  public.list_my_attendance((select a from pday), (select c from pday)) -> 'data' -> 'rows') r;
select test.eq((select count(*)::integer from days where r -> 'permission' <> 'null'::jsonb), 2, 'PERM-009 both days show the permission');
select test.eq((select extract(epoch from (r -> 'permission' ->> 'to_at')::timestamptz - (r -> 'permission' ->> 'from_at')::timestamptz)::integer
  from days where r ->> 'shift_date' = (select a::text from pday)), 10800, 'PERM-009 the changed times are the ones approved');
select test.as_admin_db();
select test.eq((select array_agg(shift_date) from hrms.late_excuses where employee_id = test.emp('EMP01')),
  array[(select a from pday)], 'PERM-010 only time off at the start of the shift allows a late arrival');
select test.eq((select count(*)::integer from hrms.leave_ledger l join hrms.leave_accounts a on a.id = l.account_id
  where a.employee_id = test.emp('EMP01') and l.request_id in (select (res -> 'data' ->> 'id')::uuid from o)), 0,
  'PERM-010 leave balances do not change');

-- An Admin's own permission needs nobody else.
select test.login('ADMIN01');
select test.eq((select pg_temp.ask((select a from pday), (select s1 from phours), (select s2 from phours)) -> 'data' ->> 'state'),
  'approved', 'PERM-011 an Admin request is approved straight away');

-- Medical leave always needs a certificate, whatever the Admin form sends.
select test.as_admin_db();
insert into hrms.leave_types (org_id, code, name, paid, requires_attachment, attachment_class)
  values (test.org('TEST_ORG'), 'MX', 'Sick leave', true, false, 'medical');
select test.ok((select requires_attachment from hrms.leave_types where org_id = test.org('TEST_ORG') and code = 'MX'),
  'MED-002 a medical type is saved with the certificate required');
update hrms.leave_types set requires_attachment = false where org_id = test.org('TEST_ORG') and code = 'MX';
select test.ok((select requires_attachment from hrms.leave_types where org_id = test.org('TEST_ORG') and code = 'MX'),
  'MED-002 and it cannot be switched off');
rollback;
