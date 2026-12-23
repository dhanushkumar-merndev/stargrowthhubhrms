-- EXP-001..: a work expense goes to Admin; HR may look; approved ones are paid once.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.bill(p_code text, p_name text) returns uuid language plpgsql as $$
declare v_org uuid := test.org('TEST_ORG'); v_rec uuid; v_ver uuid;
begin
  insert into hrms.file_records (org_id, owner_employee_id, class, title, created_by)
  values (v_org, test.emp(p_code), 'correction_attachment', 'Bill', test.emp(p_code)) returning id into v_rec;
  insert into hrms.file_versions (org_id, file_record_id, version_no, state, object_key, original_filename, declared_mime, detected_mime,
    declared_size_bytes, size_bytes, sha256, uploaded_by, validated_at)
  values (v_org, v_rec, 1, 'validated', v_org || '/' || gen_random_uuid(), p_name, 'image/png', 'image/png', 1000, 1000, repeat('a', 64),
    test.emp(p_code), now()) returning id into v_ver;
  update hrms.file_records set current_version_id = v_ver where id = v_rec;
  return v_ver;
end $$;
create temporary table f as select pg_temp.bill('EMP01', 'bill.png') as mine, pg_temp.bill('EMP01', 'upi.png') as mine2, pg_temp.bill('EMP02', 'x.png') as other;
create temporary table e (n integer primary key, id uuid, v integer);
grant select on f to authenticated, service_role;
grant all on e to authenticated;
create or replace function pg_temp.ask(p_amount numeric, p_files jsonb default '[]', p_category text default 'shoot', p_day date default current_date, p_details text default 'Props for the shoot')
returns jsonb language sql as $$ select public.save_expense_request(null, p_amount, p_category, p_day, p_details, p_files, null, gen_random_uuid()) $$;
create or replace function pg_temp.decide(p_n integer, p_decision text, p_reason text default null) returns text language sql as $$
  select format('select public.review_request(%L, %L, %L, %s)', id, p_decision, p_reason, v) from e where n = p_n $$;

select test.eq(hrms.rupees(4500), '₹4,500', 'EXP-000 rupees');
select test.eq(hrms.rupees(125000.5), '₹1,25,000.50', 'EXP-000 rupees with paise');
select test.eq(hrms.rupees(99), '₹99', 'EXP-000 small rupees');

select test.login('EMP01');
select test.throws('select pg_temp.ask(0)', 'VALIDATION_FAILED', 'EXP-001 an amount is needed');
select test.throws($$select pg_temp.ask(10, '[]', 'party')$$, 'VALIDATION_FAILED', 'EXP-001 a known category');
select test.throws($$select pg_temp.ask(10, '[]', 'shoot', current_date - 500)$$, 'VALIDATION_FAILED', 'EXP-001 a sensible date');
select test.throws($$select pg_temp.ask(10, '[]', 'shoot', current_date, ' ')$$, 'VALIDATION_FAILED', 'EXP-001 what it was for');
select test.throws(format('select pg_temp.ask(10, %L)', jsonb_build_array((select other from f))), 'VALIDATION_FAILED', 'EXP-002 only your own files');
select test.throws(format('select pg_temp.ask(10, %L)', (select jsonb_agg(mine) from f, generate_series(1, 6))), 'VALIDATION_FAILED', 'EXP-002 at most five files');
insert into e select 1, (x -> 'data' ->> 'id')::uuid, (x ->> 'version')::integer from (select pg_temp.ask(4500, (select jsonb_build_array(mine, mine2) from f)) x) q;
insert into e select 2, (x -> 'data' ->> 'id')::uuid, (x ->> 'version')::integer from (select pg_temp.ask(999.5, '[]', 'domain') x) q;
select test.eq((public.get_my_request((select id from e where n = 1)) -> 'data' -> 'expense' ->> 'amount')::numeric, 4500::numeric, 'EXP-003 the amount is on the request');

select test.as_admin_db();
select test.ok((select bool_and('admin' = any(hrms.employee_roles(n.recipient_id))) and count(*) >= 1 from hrms.notifications n
  where n.data ->> 'request_id' = (select id::text from e where n = 1)), 'EXP-004 only Admin is told');

select test.login('HR01');
select test.eq(jsonb_array_length(public.list_request_center('expenses') -> 'data'), 2, 'EXP-005 HR sees expenses');
select test.ok((select bool_and(x ->> 'can_decide' = 'false') from jsonb_array_elements(public.list_request_center('expenses') -> 'data') x), 'EXP-005 without deciding');
select test.eq((select count(*)::integer from jsonb_array_elements(public.list_request_center() -> 'data') x where x ->> 'kind' = 'expense'), 0, 'EXP-005 not in the HR to-do list');
select test.eq((public.request_center_summary() -> 'data' ->> 'waiting')::integer, 0, 'EXP-005 nor in the HR count');
select test.throws(pg_temp.decide(1, 'approve'), 'ACCESS_DENIED', 'EXP-006 HR cannot approve');
select test.throws(pg_temp.decide(1, 'reject', 'No budget'), 'ACCESS_DENIED', 'EXP-006 or reject');
select test.throws(format('select public.open_request_for_review(%L)', (select id from e where n = 1)), 'ACCESS_DENIED', 'EXP-006 or open it for review');
select test.throws(format('select public.mark_expense_paid(%L)', (select id from e where n = 1)), 'ACCESS_DENIED', 'EXP-006 or pay it');

select test.as_service();
create or replace function pg_temp.sees(p_code text) returns text language sql as $$
  select public.internal_authorize_file_access(p.auth_user_id, p.session_id, p.alias, (select mine2 from f), 'view') ->> 'available' from test.people p where p.code = p_code $$;
select test.ok(pg_temp.sees('HR01') is distinct from 'false', 'EXP-006 HR can open the second bill');
select test.throws($$select pg_temp.sees('EMP02')$$, 'ACCESS_DENIED', 'EXP-006 a colleague cannot');

select test.login('ADMIN01');
select test.eq((public.request_center_summary() -> 'data' -> 'by_group' ->> 'expenses')::integer, 2, 'EXP-007 both wait for Admin');
select test.eq((select jsonb_array_length(x -> 'files') from jsonb_array_elements(public.list_request_center('expenses') -> 'data') x where x ->> 'id' = (select id::text from e where n = 1)), 2, 'EXP-007 with the bills');
select test.throws(format('select public.mark_expense_paid(%L)', (select id from e where n = 1)), 'VALIDATION_FAILED', 'EXP-008 not paid before it is approved');
select test.eq(public.review_request((select id from e where n = 1), 'approve', null, (select v from e where n = 1)) -> 'data' ->> 'state', 'approved', 'EXP-009 Admin approves in one call');
select test.eq(public.review_request((select id from e where n = 2), 'return', 'Add the bill', (select v from e where n = 2)) -> 'data' ->> 'state', 'returned', 'EXP-009 or asks for changes');
select test.eq(public.request_center_summary() -> 'data' -> 'to_pay', '{"count": 1, "amount": 4500}'::jsonb, 'EXP-010 one to pay');
select test.eq(jsonb_array_length(public.list_request_center('expenses', 'unpaid') -> 'data'), 1, 'EXP-010 listed');
select test.ok(public.mark_expense_paid((select id from e where n = 1)) -> 'data' -> 'expense' ->> 'paid_at' is not null, 'EXP-011 paid');
select public.mark_expense_paid((select id from e where n = 1));
select test.eq(jsonb_array_length(public.list_request_center('expenses', 'unpaid') -> 'data'), 0, 'EXP-011 nothing left to pay');

select test.as_admin_db();
select test.eq((select count(*)::integer from hrms.notifications where kind = 'request.paid' and recipient_id = test.emp('EMP01') and body like '₹4,500%'), 1, 'EXP-012 the employee is told once');
select test.login('EMP01');
select test.eq(public.save_expense_request((select id from e where n = 2), 999.5, 'domain', current_date, 'Domain, bill added', (select jsonb_build_array(mine) from f),
  (public.get_my_request((select id from e where n = 2)) ->> 'version')::integer, gen_random_uuid()) -> 'data' ->> 'state', 'submitted', 'EXP-013 it can be sent again');
select test.login('ADMIN01');
select test.eq(pg_temp.ask(100) -> 'data' ->> 'state', 'approved', 'EXP-014 an Admin''s own needs nobody');
rollback;
