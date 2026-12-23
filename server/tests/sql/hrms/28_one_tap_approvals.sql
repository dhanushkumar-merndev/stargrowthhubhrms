-- TAP-001..: the approvals list carries what a card needs, and one call decides.
begin;
select test.standard_org();
select test.as_admin_db();
select hrms.ensure_schedule_instances(test.org('TEST_ORG'), array[test.emp('EMP01'), test.emp('HR01')], current_date - 7, current_date + 21);
create temporary table d as select array_agg(shift_date order by shift_date) as days from hrms.work_schedule_instances
  where employee_id = test.emp('EMP01') and shift_date > current_date and is_required;
create temporary table hrs as select to_char((start_at + interval '2 hours') at time zone timezone, 'HH24:MI') as a,
    to_char((start_at + interval '3 hours') at time zone timezone, 'HH24:MI') as b
  from hrms.work_schedule_instances where employee_id = test.emp('EMP01') and shift_date = (select days[1] from d);
create temporary table r (n integer primary key, id uuid, v integer);
grant select on d, hrs to authenticated;
grant all on r to authenticated;
create or replace function pg_temp.ask(p_n integer) returns void language sql as $$
  insert into r select p_n, (x -> 'data' ->> 'id')::uuid, (x ->> 'version')::integer
  from (select public.save_permission_request(null, (select days[p_n] from d), (select a from hrs), (select b from hrs), 'Bank work', null, gen_random_uuid()) as x) q $$;
create or replace function pg_temp.row(p_n integer) returns jsonb language sql as $$
  select x from jsonb_array_elements(public.list_request_center() -> 'data') x where x ->> 'id' = (select id::text from r where n = p_n) $$;
create or replace function pg_temp.go(p_n integer, p_decision text, p_reason text, p_v integer default null) returns text language sql as $$
  select format('select public.review_request(%L, %L, %L, %s)', id, p_decision, p_reason, coalesce(p_v, v)) from r where n = p_n $$;

select test.login('EMP01');
select pg_temp.ask(k) from generate_series(1, 5) k;
select test.throws(pg_temp.go(1, 'approve', null), 'SELF_APPROVAL_FORBIDDEN', 'TAP-001 nobody approves their own');
select test.login('EMP02');
select test.throws(pg_temp.go(1, 'approve', null), 'ACCESS_DENIED', 'TAP-001 nor a colleague''s');

select test.login('HR02');
select test.eq(pg_temp.row(1) ->> 'reason', 'Bank work', 'TAP-002 the card has the reason');
select test.eq(pg_temp.row(1) ->> 'can_decide', 'true', 'TAP-002 and says HR may decide');
select test.ok(pg_temp.row(1) -> 'payload' ->> 'from_at' is not null, 'TAP-002 and the times');
select test.eq(jsonb_array_length(public.list_request_center('time_off') -> 'data'), 5, 'TAP-003 a group is a filter');
select test.eq(jsonb_array_length(public.list_request_center('attendance') -> 'data'), 0, 'TAP-003 another group is empty');
select test.eq((public.request_center_summary() -> 'data' -> 'by_group' ->> 'time_off')::integer, 5, 'TAP-003 counts per group');
select test.eq(pg_temp.row(1) ->> 'state', 'submitted', 'TAP-004 looking does not lock');
select test.throws(pg_temp.go(1, 'approve', null, 99), 'STALE_VERSION', 'TAP-005 a request that changed is not decided');
select test.throws(pg_temp.go(1, 'reject', ' '), 'VALIDATION_FAILED', 'TAP-005 a reject needs a reason');
select test.eq(public.review_request((select id from r where n = 1), 'approve', null, (select v from r where n = 1)) -> 'data' ->> 'state', 'approved', 'TAP-006 one call approves');
select test.throws(pg_temp.go(1, 'approve', null), 'STALE_VERSION', 'TAP-006 and only once');
select test.eq(public.review_request((select id from r where n = 2), 'return', 'Pick another day', (select v from r where n = 2)) -> 'data' ->> 'state', 'returned', 'TAP-007 or returns it');
select test.eq(public.review_request((select id from r where n = 3), 'reject', 'Client visit', (select v from r where n = 3)) -> 'data' ->> 'state', 'rejected', 'TAP-007 or rejects it');
select test.eq((select x ->> 'decision_note' from jsonb_array_elements(public.list_request_center('permission', 'rejected') -> 'data') x), 'Client visit', 'TAP-007 the reason stays with it');
select test.as_admin_db();
select test.eq((select array_agg(action order by id) from hrms.approval_events where request_id = (select id from r where n = 1)),
  array['submitted', 'opened', 'approved'], 'TAP-008 the history has every step');

-- Opened by someone, then the person asks to take it back.
select test.login('HR01');
select public.open_request_for_review(id) from r where n = 4;
select test.login('EMP01');
select public.withdraw_request(id, v + 1, 'Not needed') from r where n = 4;
select test.login('HR02');
select test.eq(pg_temp.row(4) ->> 'ask_reason', 'Not needed', 'TAP-010 the card says why');
select test.throws(pg_temp.go(4, 'return', 'Hm', (select (pg_temp.row(4) ->> 'version')::integer)), 'VALIDATION_FAILED', 'TAP-010 it is a yes or no');
select test.eq(public.review_request((select id from r where n = 4), 'approve', null, (pg_temp.row(4) ->> 'version')::integer) -> 'data' ->> 'state', 'cancelled', 'TAP-011 approve accepts it');

-- The page of one request reads without locking.
select test.eq(public.get_review_request((select id from r where n = 5)) -> 'data' ->> 'state', 'submitted', 'TAP-012 opening the page does not lock');
select test.login('EMP02');
select test.throws(format('select public.get_review_request(%L)', (select id from r where n = 5)), 'ACCESS_DENIED', 'TAP-012 and is for reviewers');
rollback;
