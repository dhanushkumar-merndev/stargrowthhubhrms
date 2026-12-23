-- LATE-001..: 15 free minutes per shift, 9-6 staff moving to 10-7, 4 lates = half
-- a day, and every way a half day is cut.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.org() returns uuid language sql as $$ select test.org('TEST_ORG') $$;
create or replace function pg_temp.m() returns date language sql as $$ select (date_trunc('month', current_date) - interval '2 months')::date $$;
create or replace function pg_temp.pay(p_code text) returns jsonb language sql security definer as $$
  select summary from hrms.month_deductions(pg_temp.org(), array[test.emp(p_code)], pg_temp.m(), now()) $$;
create or replace function pg_temp.n(p_code text, p_key text) returns numeric language sql as $$ select (pg_temp.pay(p_code) ->> p_key)::numeric $$;

-- Three shifts, 15 minutes grace; the 9:00 one can move to the 10:00 one.
create or replace function pg_temp.shift(p_name text, p_s time, p_e time, p_later uuid default null) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into hrms.shifts (org_id, name) values (pg_temp.org(), p_name) returning id into v;
  insert into hrms.shift_versions (org_id, shift_id, version_no, effective_from, start_local, end_local, weekly_mask, grace_seconds,
    state, published_at, later_shift_id) values (pg_temp.org(), v, 1, '2025-01-01', p_s, p_e, 31, 900, 'published', now(), p_later);
  return v;
end $$;
create temporary table sh as select pg_temp.shift('Ten', '10:00', '19:00') as ten, null::uuid as nine, pg_temp.shift('Quarter', '10:45', '19:45') as quarter;
update sh set nine = pg_temp.shift('Nine', '09:00', '18:00', ten);
update hrms.shift_assignments a set shift_id = case p.code when 'EMP01' then sh.ten when 'EMP02' then sh.nine else sh.quarter end
from test.people p, sh where p.code in ('EMP01', 'EMP02', 'EMP03') and a.employee_id = test.emp(p.code);
delete from hrms.work_schedule_instances where employee_id in (test.emp('EMP01'), test.emp('EMP02'), test.emp('EMP03'));
select hrms.ensure_schedule_instances(pg_temp.org(), array[test.emp('EMP01'), test.emp('EMP02'), test.emp('EMP03')], pg_temp.m(),
  (pg_temp.m() + interval '1 month - 1 day')::date);
create temporary table wd as select p.code, w.*, row_number() over (partition by p.code order by w.shift_date) as n
  from hrms.work_schedule_instances w join test.people p on w.employee_id = test.emp(p.code)
  where w.is_required and w.shift_date between pg_temp.m() and (pg_temp.m() + interval '1 month - 1 day')::date and p.code in ('EMP01', 'EMP02', 'EMP03');
-- Everyone works every day in full; single days are then changed.
insert into hrms.attendance_sessions (org_id, employee_id, schedule_instance_id, shift_date, state, effective_in_at, effective_out_at)
select org_id, employee_id, id, shift_date, 'closed', start_at, end_at from wd;
create or replace function pg_temp.day(p_code text, p_n integer, p_in time, p_out time) returns jsonb language plpgsql as $$
declare w record; r jsonb;
begin
  select * into w from wd where code = p_code and n = p_n;
  update hrms.attendance_sessions set effective_in_at = (w.shift_date + p_in) at time zone w.timezone,
    effective_out_at = (w.shift_date + p_out) at time zone w.timezone, state = case when p_out is null then 'open' else 'closed' end
  where schedule_instance_id = w.id;
  select hrms.attendance_row_json(x) into r from hrms.attendance_rows(pg_temp.org(), array[w.employee_id], w.shift_date, w.shift_date, now()) x;
  return r;
end $$;

-- ---- the last minute that is on time, for each shift
select test.eq(pg_temp.day('EMP01', 1, '10:15:59', '19:00') ->> 'is_late', 'false', 'LATE-001 10-7: 10:15 is on time');
select test.eq(pg_temp.day('EMP01', 1, '10:16', '19:00') ->> 'is_late', 'true', 'LATE-001 10-7: 10:16 is late');
select test.eq(pg_temp.day('EMP03', 1, '11:00', '19:45') ->> 'is_late', 'false', 'LATE-002 10:45-7:45: 11:00 is on time');
select test.eq(pg_temp.day('EMP03', 1, '11:01', '19:45') ->> 'is_late', 'true', 'LATE-002 10:45-7:45: 11:01 is late');
select test.eq(pg_temp.day('EMP02', 1, '09:15', '18:00') ->> 'is_late', 'false', 'LATE-003 9-6: 9:15 is on time');
select test.eq(pg_temp.day('EMP02', 1, '09:15', '18:00') ->> 'later_start', 'false', 'LATE-003 and stays 9-6');

-- ---- 9-6 staff who come late work 10-7
select test.eq(pg_temp.day('EMP02', 1, '09:16', '19:00') ->> 'is_late', 'false', 'LATE-010 in at 9:16, out at 7: not late');
select test.eq(pg_temp.day('EMP02', 1, '10:15', '19:00') ->> 'later_start', 'true', 'LATE-010 in at 10:15 the day runs 10-7');
select test.eq(to_char((pg_temp.day('EMP02', 1, '10:15', '19:00') ->> 'required_end')::timestamptz at time zone 'Asia/Kolkata', 'HH24:MI'), '19:00',
  'LATE-010 and ends at 7');
select test.eq(pg_temp.day('EMP02', 1, '10:15', '18:30') ->> 'is_late', 'true', 'LATE-011 leaving before 7: late');
select test.eq(pg_temp.day('EMP02', 1, '10:16', '19:00') ->> 'is_late', 'true', 'LATE-012 in at 10:16: late');
select test.eq(pg_temp.day('EMP02', 1, '09:40', null) ->> 'is_late', 'false', 'LATE-013 still at work: not late yet');
select test.eq(pg_temp.day('EMP01', 1, '10:50', '19:45') ->> 'is_late', 'true', 'LATE-014 10-7 staff have no later shift');
select pg_temp.day('EMP02', 1, '09:00', '18:00'), pg_temp.day('EMP01', 1, '10:00', '19:00'), pg_temp.day('EMP03', 1, '10:45', '19:45');

-- ---- 4 lates = half a day
select pg_temp.day('EMP01', k, '10:16', '19:00') from generate_series(1, 3) k;
select test.eq(pg_temp.n('EMP01', 'late_penalty_days'), 0::numeric, 'LATE-020 3 lates cost nothing');
select test.eq(pg_temp.n('EMP01', 'lates_until_next_cut'), 1::numeric, 'LATE-020 one more to go');
select pg_temp.day('EMP01', 4, '10:16', '19:00');
select test.eq(pg_temp.n('EMP01', 'late_penalty_days'), 0.5, 'LATE-021 4 lates cut half a day');
select pg_temp.day('EMP01', k, '10:16', '19:00') from generate_series(5, 8) k;
select test.eq(pg_temp.n('EMP01', 'late_penalty_days'), 1.0, 'LATE-022 8 lates cut a day');
insert into hrms.requests (org_id, employee_id, kind, state, target_shift_date) select pg_temp.org(), test.emp('EMP01'), 'late_excuse', 'approved', shift_date from wd where code = 'EMP01' and n = 8;
insert into hrms.late_excuses (org_id, employee_id, shift_date, request_id, approved_by)
select pg_temp.org(), test.emp('EMP01'), r.target_shift_date, r.id, test.emp('HR01') from hrms.requests r where r.kind = 'late_excuse';
select test.eq(pg_temp.n('EMP01', 'late_penalty_days'), 0.5, 'LATE-023 an approved late does not count');

-- ---- half days
select test.eq(pg_temp.n('EMP03', 'cut_days'), 0::numeric, 'HALF-000 a full month is not cut');
select pg_temp.day('EMP03', 1, '15:30', '19:45');
select test.eq(pg_temp.n('EMP03', 'half_day_cut_days'), 0.5, 'HALF-001 in after the middle of the shift: half a day');
select test.eq(pg_temp.n('EMP03', 'late_days'), 0::numeric, 'HALF-001 and not a late day as well');
select pg_temp.day('EMP03', 2, '10:45', '15:00');
select test.eq(pg_temp.n('EMP03', 'cut_days'), 1.0, 'HALF-002 out before the middle: another half');
select pg_temp.day('EMP03', 3, '10:45', '16:00');
select test.eq(pg_temp.n('EMP03', 'cut_days'), 1.0, 'HALF-003 out after the middle is not a half day');
insert into hrms.half_day_marks (org_id, employee_id, work_date, half, reason, marked_by)
select pg_temp.org(), test.emp('EMP03'), shift_date, 'second', 'Went home', test.emp('HR01') from wd where code = 'EMP03' and n in (2, 5);
select test.eq(pg_temp.n('EMP03', 'cut_days'), 1.5, 'HALF-004 a half day marked by HR is cut, and a day only once');
-- Permission that ends in a half day is not cut twice.
insert into hrms.requests (org_id, employee_id, kind, state, target_shift_date) select pg_temp.org(), test.emp('EMP03'), 'permission', 'approved', shift_date from wd where code = 'EMP03' and n = 1;
insert into hrms.permissions (org_id, employee_id, work_date, from_at, to_at, request_id, approved_by)
select pg_temp.org(), test.emp('EMP03'), w.shift_date, w.end_at - interval '1 hour', w.end_at, r.id, test.emp('HR01')
from wd w join hrms.requests r on r.kind = 'permission' where w.code = 'EMP03' and w.n = 1;
select test.eq(pg_temp.n('EMP03', 'permission_days'), 0::numeric, 'HALF-005 no hours cut on a day already cut by half');

-- ---- months before the rules
update hrms.organizations set late_half_rules_from = (pg_temp.m() + interval '1 month')::date where id = pg_temp.org();
select test.eq(pg_temp.n('EMP03', 'half_day_cut_days'), 0::numeric, 'OLD-001 earlier months: no half-day cuts');
select test.eq(pg_temp.day('EMP02', 1, '09:30', '19:00') ->> 'is_late', 'true', 'OLD-002 earlier months: no later start');
select test.eq(pg_temp.day('EMP01', 1, '10:15:01', '19:00') ->> 'is_late', 'true', 'OLD-003 earlier months: exact seconds');

-- ---- set-up: the later shift is part of a shift's draft
create temporary table ids as select ten::text, nine::text from sh;
grant select on ids to authenticated;
select test.login('HR01');
select test.throws(format($q$select public.save_shift_draft(%L, null, current_date + 1, '09:00', '18:00', 31, 900, null, null, 1800, false, true, 7200, %L)$q$, nine, nine),
  'VALIDATION_FAILED', 'SHIFT-LATER-001 a shift cannot move to itself') from ids;
select test.ok((public.save_shift_draft(nine::uuid, null, current_date + 1, '09:00', '18:00', 31, 900, null, null, 1800, false, true, 7200, ten::uuid) ->> 'data') is not null,
  'SHIFT-LATER-002 HR chooses the later shift') from ids;
rollback;
