-- iam.call_as_session (20261222120000_one_trip_calls.sql): the session check,
-- the caller's identity and the call itself in one statement.
begin;
select test.standard_org();
select test.as_admin_db();

create temp table p1 as select * from test.people where code = 'EMP01';
create temp table s as
select iam.create_session((select auth_user_id from p1), decode(repeat('a1', 32), 'hex'), 'Firefox', 'iphash') id;
create function test.one_trip(p_hash text, p_sql text, p_arg jsonb default '{}') returns setof jsonb
language sql as $$ select iam.call_as_session(decode(repeat(p_hash, 32), 'hex'), '00000000-0000-4000-8000-00000000000a', p_sql, p_arg) $$;

-- ------------------------------------------------------------ who may use it
select test.ok(not has_function_privilege('anon', 'iam.call_as_session(bytea, uuid, text, jsonb)', 'execute')
           and not has_function_privilege('authenticated', 'iam.call_as_session(bytea, uuid, text, jsonb)', 'execute')
           and not has_function_privilege('service_role', 'iam.call_as_session(bytea, uuid, text, jsonb)', 'execute'),
  'ONE-001 only the server''s own login can run it');
select test.ok((select not prosecdef from pg_proc where oid = 'iam.call_as_session(bytea, uuid, text, jsonb)'::regprocedure),
  'ONE-002 it never runs with its owner''s rights');

-- ------------------------------------------------------------ identity
create temp table seen as
select test.one_trip('a1', $q$select jsonb_build_object('role', current_user, 'claims', current_setting('request.jwt.claims')::jsonb,
  'rid', current_setting('hrms.request_id'), 'arg', $1)$q$, '{"x": 1}') j;
select test.as_admin_db();
select test.ok((select j ->> 'role' = 'authenticated' from seen), 'ONE-003 the call runs as role authenticated');
select test.ok((select j -> 'claims' = jsonb_build_object('sub', (select auth_user_id from p1), 'role', 'authenticated',
                       'session_id', (select id from s), 'email', (select alias from p1)) from seen),
  'ONE-004 with exactly the session''s own claims');
select test.ok((select j ->> 'rid' = '00000000-0000-4000-8000-00000000000a' and j -> 'arg' = '{"x": 1}' from seen),
  'ONE-005 the request id and arguments arrive');
create temp table mine as select test.one_trip('a1', 'select to_jsonb(public.get_session_context()) where $1::jsonb is not null') j;
select test.as_admin_db();
select test.ok((select j -> 'data' -> 'employee' ->> 'code' = 'EMP01' from mine), 'ONE-006 real functions see the right employee');
create temp table empty as select test.one_trip('a1', 'select null::jsonb') j;
select test.as_admin_db();
select test.ok((select count(*) = 1 and bool_and(j is null) from empty), 'ONE-007 a null result is still a row (not "signed out")');

-- ------------------------------------------------------------ limits
select test.throws($$select test.one_trip('a1', 'select to_jsonb(count(*)) from iam.sessions')$$, '42501',
  'ONE-008 the call cannot read what authenticated cannot');
select test.as_admin_db();
select test.throws($$select test.one_trip('a1', 'select to_jsonb(public.end_my_session(gen_random_uuid()))')$$, 'NOT_FOUND',
  'ONE-009 errors keep their code');
select test.as_admin_db();

-- ------------------------------------------------------------ no session, no call
create sequence test.ran;
grant usage on sequence test.ran to public;
select test.ok(not exists (select 1 from test.one_trip('b2', $q$select to_jsonb(nextval('test.ran'))$q$)), 'ONE-010 an unknown cookie returns no row');
select test.ok(not exists (select 1 from iam.call_as_session(null, gen_random_uuid(), 'select null::jsonb', null)), 'ONE-011 nor does a null one');
update iam.sessions set last_seen_at = now() - interval '14 days' where id = (select id from s);
select test.ok(not exists (select 1 from test.one_trip('a1', $q$select to_jsonb(nextval('test.ran'))$q$)), 'ONE-012 nor a session idle for 14 days');
update iam.sessions set last_seen_at = now(), not_after = now() where id = (select id from s);
select test.ok(not exists (select 1 from test.one_trip('a1', $q$select to_jsonb(nextval('test.ran'))$q$)), 'ONE-013 nor one at its absolute expiry');
select test.ok((select not is_called from test.ran), 'ONE-014 and in all those cases the call never ran');
update iam.sessions set not_after = now() + interval '1 day' where id = (select id from s);

-- ------------------------------------------------------------ last seen
update iam.sessions set last_seen_at = now() - interval '1 minute' where id = (select id from s);
select count(*) from test.one_trip('a1', 'select null::jsonb');
select test.as_admin_db();
select test.ok((select last_seen_at = now() - interval '1 minute' from iam.sessions where id = (select id from s)),
  'ONE-015 a recently seen session is not rewritten');
update iam.sessions set last_seen_at = now() - interval '6 minutes' where id = (select id from s);
create temp table who as select test.one_trip('a1', 'select to_jsonb(current_user::text)') j;
select test.ok(current_user = 'authenticated', 'ONE-016 the caller''s role is back in place after the update');
select test.as_admin_db();
select test.ok((select last_seen_at = now() from iam.sessions where id = (select id from s)), 'ONE-017 last_seen_at is refreshed after 5 minutes');

rollback;
