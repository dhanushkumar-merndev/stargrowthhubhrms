-- CO-001..: companies with their own teams; old teams stay until everybody has moved.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.team(p_company text, p_team text) returns uuid language sql stable security definer as $$
  select t.id from hrms.teams t join hrms.departments d on d.id = t.department_id
  where t.org_id = test.org('TEST_ORG') and d.name = p_company and t.name = p_team $$;
create or replace function pg_temp.company(p_code text) returns text language sql stable security definer as $$
  select d.name from hrms.employees e join hrms.departments d on d.id = e.department_id where e.id = test.emp(p_code) $$;
create or replace function pg_temp.is_open(p_company text, p_team text) returns boolean language sql stable security definer as $$
  select active from hrms.teams where id = pg_temp.team(p_company, p_team) $$;
create temporary table before as select department_id, count(*) as n from hrms.employees where org_id = test.org('TEST_ORG') group by 1;
select hrms.seed_companies(test.org('TEST_ORG'));
select test.eq((select count(*)::integer from hrms.departments where org_id = test.org('TEST_ORG') and active and not replaced), 13, 'CO-001 twelve companies and Star Groups');
select test.ok(pg_temp.team('Star Tech India', 'Website Development') is not null and pg_temp.team('Star Groups', 'HR') is not null, 'CO-001 with teams');
select test.eq((select count(*) from ((select * from before) except (select department_id, count(*) from hrms.employees where org_id = test.org('TEST_ORG') group by 1)) x), 0::bigint, 'CO-002 nobody is moved by itself');
select test.eq(pg_temp.is_open('Operations', 'Team1'), true, 'CO-002 a team with people stays');
create temporary table n as select count(*) as teams from hrms.teams;
select hrms.seed_companies(test.org('TEST_ORG'));
select test.eq((select count(*) from hrms.teams), (select teams from n), 'CO-003 running it again adds nothing');

create temporary table old_team as select jsonb_agg(m.employee_id) as ids from hrms.team_memberships m where m.team_id = pg_temp.team('Operations', 'Team1') and m.effective_to is null;
grant select on old_team to authenticated;
select test.login('EMP01');
select test.throws(format('select public.move_people(%L, %L)', (select ids from old_team), pg_temp.team('Star Tech India', 'Website Development')), 'ACCESS_DENIED', 'CO-004 employees cannot move people');
select test.login('HR01');
select test.throws(format('select public.save_team(%L, %L, null, false, %s)', t ->> 'id', 'Team1', t ->> 'version'), 'VALIDATION_FAILED', 'CO-005 a team with people cannot be switched off')
  from jsonb_array_elements(public.list_org_structure() -> 'data' -> 'teams') t where t ->> 'name' = 'Team1';
select test.eq((public.move_people((select ids from old_team), pg_temp.team('Star Tech India', 'Website Development')) -> 'data' ->> 'moved')::integer,
  (select jsonb_array_length(ids) from old_team), 'CO-006 HR moves everyone at once');
select test.eq(pg_temp.company('EMP01'), 'Star Tech India', 'CO-006 the company follows the team');
select test.eq(pg_temp.is_open('Operations', 'Team1'), false, 'CO-007 the empty old team is switched off');
select test.eq((public.move_people((select ids from old_team), pg_temp.team('Star Tech India', 'Website Development')) -> 'data' ->> 'moved')::integer, 0, 'CO-007 moving again does nothing');
select test.as_admin_db();
create temporary table c as select department_id as id, (select version from hrms.departments d where d.id = department_id) as v from hrms.teams where id = pg_temp.team('Star Tech India', 'Website Development');
grant select on c to authenticated;
select test.login('HR01');
select test.eq(public.save_team(null, 'HR', (select id from c), true, null) -> 'data' ->> 'name', 'HR', 'CO-008 two companies may use the same team name');
select test.throws(format('select public.save_team(null, %L, %L, true, null)', 'HR', (select id from c)), 'VALIDATION_FAILED', 'CO-008 but one company only once');
select test.throws(format('select public.save_department(%L, %L, false, %s)', (select id from c), 'Star Tech India', (select v from c)), 'VALIDATION_FAILED', 'CO-009 a company with teams stays');
-- A move planned for later changes the company on that day, not before.
select public.set_employee_team(test.emp('EMP01'), pg_temp.team('Star Spaces', 'Wardrobes'), current_date + 10, 'Later');
select test.eq(pg_temp.company('EMP01'), 'Star Tech India', 'CO-010 not yet');
rollback;
