-- REQ-CENTER-001..005: the HR/Admin request center only reads, only for HR and
-- Admin, and its filters narrow the same requests the review queue shows.
begin;
select test.standard_org();
select test.as_admin_db();

insert into hrms.leave_types (org_id, code, name, paid, half_day_allowed, backdate_days)
values (test.org('TEST_ORG'), 'RC', 'Center Leave', false, true, 30);

insert into hrms.requests (org_id, employee_id, kind, state, assigned_reviewer_id, route_snapshot,
                           submitted_at, leave_type_id, start_date, end_date, units)
values (test.org('TEST_ORG'), test.emp('EMP01'), 'leave', 'submitted', test.emp('HR01'),
        '{"mode":"hr"}'::jsonb, now(), (select id from hrms.leave_types where code = 'RC'),
        current_date + 5, current_date + 5, 2);

select test.login('EMP01');
select test.throws($$select public.list_request_center()$$, 'ACCESS_DENIED',
  'REQ-CENTER-001 an employee cannot open the request center');
select test.throws($$select public.request_center_summary()$$, 'ACCESS_DENIED',
  'REQ-CENTER-001 an employee cannot read the request counts');

select test.login('HR01');
select test.ok(jsonb_array_length(public.list_request_center() -> 'data') >= 1,
  'REQ-CENTER-002 HR sees the waiting request');
select test.eq(jsonb_array_length(public.list_request_center(p_search => 'no-such-person-xyz') -> 'data'), 0,
  'REQ-CENTER-003 the employee search narrows the list');
select test.eq(jsonb_array_length(public.list_request_center(p_state => 'completed') -> 'data'), 0,
  'REQ-CENTER-003 nothing is decided yet');
select test.eq(jsonb_array_length(public.list_request_center(p_kind => 'wfh') -> 'data'), 0,
  'REQ-CENTER-003 the type filter narrows the list');
select test.throws($$select public.list_request_center(p_from => current_date, p_to => current_date - 1)$$,
  'VALIDATION_FAILED', 'REQ-CENTER-004 an end date before the start date is refused');
select test.ok((public.request_center_summary() -> 'data' ->> 'waiting')::int >= 1,
  'REQ-CENTER-005 the waiting count includes the request');

rollback;
