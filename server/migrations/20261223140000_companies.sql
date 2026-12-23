-- Companies of Star Groups. hrms.departments now holds the companies (the app
-- calls them "Company"), each with its own teams; the table keeps its name so
-- that people, filters and history go on working. The companies and their first
-- teams are the ones on www.stargroups.info; HR can rename, add or switch off.
-- "Star Groups" itself holds the staff who work for all of them.
--
-- A person's company is the company of their team. Teams from before are marked
-- as replaced: they stay until HR has moved everybody out, then switch
-- themselves off.

alter table hrms.departments add column replaced boolean not null default false;
alter table hrms.teams add column replaced boolean not null default false;

-- Two companies may both have a "Design" team.
alter table hrms.teams drop constraint teams_org_id_name_key;
alter table hrms.teams add constraint teams_org_company_name_key unique nulls not distinct (org_id, department_id, name);

-- Old teams and companies with nobody left (now or planned) switch off.
create or replace function hrms.close_replaced_teams(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update hrms.teams t set active = false, version = t.version + 1
  where t.org_id = p_org and t.replaced and t.active and not exists (
    select 1 from hrms.team_memberships m join hrms.employees e on e.id = m.employee_id
    where m.team_id = t.id and e.status <> 'inactive'
      and (m.effective_to is null or m.effective_to > hrms.org_today(p_org)));
  update hrms.departments d set active = false, version = d.version + 1
  where d.org_id = p_org and d.replaced and d.active
    and not exists (select 1 from hrms.teams t where t.department_id = d.id and t.active)
    and not exists (select 1 from hrms.employees e where e.department_id = d.id and e.status <> 'inactive');
end;
$$;

-- The company follows the team a person is in today.
create or replace function hrms.sync_companies(p_org uuid, p_employee uuid default null) returns void
language sql security definer set search_path = '' as $$
  update hrms.employees e set department_id = t.department_id
  from hrms.team_memberships m join hrms.teams t on t.id = m.team_id
  where e.org_id = p_org and m.employee_id = e.id and (p_employee is null or e.id = p_employee)
    and t.department_id is not null and e.department_id is distinct from t.department_id
    -- Until HR has moved someone out of an old team, their record stays as it was.
    and not t.replaced
    and (daterange(m.effective_from, m.effective_to, '[)') @> hrms.org_today(p_org)
         or (e.department_id is null and m.effective_to is null));
$$;

create or replace function hrms.team_membership_company() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform hrms.sync_companies(new.org_id, new.employee_id);
  perform hrms.close_replaced_teams(new.org_id);
  return null;
end;
$$;
create trigger team_memberships_company after insert on hrms.team_memberships
  for each row execute function hrms.team_membership_company();

create or replace function hrms.seed_companies(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v record;
  v_company uuid;
begin
  update hrms.departments set replaced = true where org_id = p_org;
  update hrms.teams set replaced = true where org_id = p_org;
  for v in select * from (values
    ('Star Groups', array['Management', 'HR', 'Accounts']),
    ('Star Gardens', array['Landscape Design', 'Landscape Execution', 'Plants on Hire', 'Green Maintenance']),
    ('Starline Solutions', array['Business Solutions', 'Shared Services', 'Group Support', 'Process Coordination']),
    ('Star Production House', array['Commercial & Ad Films', 'Corporate & Brand Storytelling', 'Product & Fashion Videography', 'Drone & Aerial Cinematography', 'Post-Production & VFX', 'Social Media Video Engine']),
    ('Star Tech India', array['Website Development', 'CRM & Lead Management', 'Mobile App Development', 'Business Automation', 'Custom Software & ERP', 'Integrations & APIs']),
    ('Star Spaces', array['Modular Kitchens', 'Wardrobes', 'Storage Units', 'Living Spaces']),
    ('Star Growth Hub', array['Search Engine Optimisation', 'Google Ads & PPC', 'Meta & Social Media', 'Web Design & Development', 'Branding & Design', 'Lead Generation']),
    ('Star Infra Developers', array['Apartment Development', 'Plotted Layout Development', 'Farm Land Development']),
    ('MAC Reality', array['Project Promotion', 'Channelling Partnership', 'Buyer Advisory', 'Sales Facilitation']),
    ('Star Venture Capital', array['Seed & Early-Stage Capital', 'Growth Equity & Expansion', 'Strategic Ecosystem Synergy', 'Founder Mentorship & Advisory', 'Syndicate & Deal Structuring', 'Investment Due Diligence']),
    ('Starline Import & Export', array['Product & Manufacturer Sourcing', 'Sampling, Customisation & Private Label', 'Production & Quality Coordination', 'Shipping, Customs & Delivery']),
    ('Land in Coorg', array['Managed Farmlands', 'Coffee Estate Plots', 'Hill & Forest Retreats', 'Farm Management & Upkeep']),
    ('Star Managed Farmlands', array['Managed Agro-Farmlands', 'Eco-Retreat Estates', 'Water & Soil Infrastructure', 'Turnkey Maintenance & Security'])
  ) c(name, teams) loop
    select id into v_company from hrms.departments where org_id = p_org and lower(name) = lower(v.name) limit 1;
    if found then
      update hrms.departments set replaced = false, active = true, version = version + 1 where id = v_company;
    else
      insert into hrms.departments (org_id, name) values (p_org, v.name) returning id into v_company;
    end if;
    -- A team that is already in the right company under the right name is kept.
    update hrms.teams set replaced = false, active = true, version = version + 1
    where department_id = v_company and lower(name) in (select lower(x) from unnest(v.teams) x);
    insert into hrms.teams (org_id, department_id, name)
    select p_org, v_company, x from unnest(v.teams) x
    where not exists (select 1 from hrms.teams t where t.department_id = v_company and lower(t.name) = lower(x));
  end loop;
  perform hrms.close_replaced_teams(p_org);
end;
$$;

select hrms.seed_companies(id) from hrms.organizations;

-- Moves people into a team from today. Whoever is already in it is left alone.
create or replace function public.move_people(p_employee_ids jsonb, p_team_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
  v_id uuid;
  v_moved integer := 0;
begin
  if not hrms.can_master_data(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if jsonb_typeof(p_employee_ids) is distinct from 'array' or jsonb_array_length(p_employee_ids) not between 1 and 200 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose who to move.');
  end if;
  for v_id in select distinct x::uuid from jsonb_array_elements_text(p_employee_ids) x loop
    if hrms.team_on(v_id, v_today) is distinct from p_team_id then
      perform public.set_employee_team(v_id, p_team_id, v_today, 'Moved to a new team');
      v_moved := v_moved + 1;
    end if;
  end loop;
  return hrms.ok(jsonb_build_object('moved', v_moved));
end;
$$;

-- ------------------------------------------------ existing functions

-- from 20260929100600_admin_config.sql
create or replace function public.list_org_structure() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
begin
  return hrms.ok(jsonb_build_object(
    'departments', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'active', d.active,
                       'version', d.version, 'replaced', d.replaced) order by d.name), '[]'::jsonb)
                    from hrms.departments d where d.org_id = v_actor.org_id),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', t.id, 'name', t.name, 'active', t.active, 'version', t.version, 'department_id', t.department_id,
                 'replaced', t.replaced,
                 'manager', (select jsonb_build_object('id', e.id, 'name', e.full_name, 'code', e.employee_code,
                                                       'since', tm.effective_from)
                             from hrms.team_managers tm join hrms.employees e on e.id = tm.manager_id
                             where tm.team_id = t.id and daterange(tm.effective_from, tm.effective_to, '[)') @> v_today),
                 'member_count', (select count(*) from hrms.team_memberships m join hrms.employees e on e.id = m.employee_id
                                  where m.team_id = t.id and e.status = 'active'
                                    and daterange(m.effective_from, m.effective_to, '[)') @> v_today))
                 order by t.name), '[]'::jsonb)
              from hrms.teams t where t.org_id = v_actor.org_id),
    'offices', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'active', o.active)
                   order by o.name), '[]'::jsonb) from hrms.offices o where o.org_id = v_actor.org_id),
    'shifts', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'active', s.active)
                  order by s.name), '[]'::jsonb) from hrms.shifts s where s.org_id = v_actor.org_id)));
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function public.save_department(p_id uuid, p_name text, p_active boolean, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_row hrms.departments;
  v_name text := hrms.clean_text(p_name, 80);
begin
  if not hrms.can_master_data(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_name is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'Name is required.', '{"name":"Required"}'::jsonb);
  end if;
  if p_id is not null and p_active is false and exists (
       select 1 from hrms.teams where department_id = p_id and org_id = v_actor.org_id and active) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Switch off its teams first.');
  end if;
  begin
    if p_id is null then
      insert into hrms.departments (org_id, name, active) values (v_actor.org_id, v_name, coalesce(p_active, true))
      returning * into v_row;
    else
      update hrms.departments set name = v_name, active = coalesce(p_active, active), version = version + 1
      where id = p_id and org_id = v_actor.org_id and version = p_expected_version
      returning * into v_row;
      if not found then perform hrms.raise_error('STALE_VERSION', 'Reload and try again.', null, true); end if;
    end if;
  exception when unique_violation then
    perform hrms.raise_error('VALIDATION_FAILED', 'A company with this name exists.', '{"name":"Already exists"}'::jsonb);
  end;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'department.saved', 'department', v_row.id,
    jsonb_build_object('name', v_row.name, 'active', v_row.active));
  return hrms.ok(to_jsonb(v_row), v_row.version);
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function public.save_team(p_id uuid, p_name text, p_department_id uuid, p_active boolean,
                                            p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_row hrms.teams;
  v_name text := hrms.clean_text(p_name, 80);
begin
  if not hrms.can_master_data(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_name is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'Name is required.', '{"name":"Required"}'::jsonb);
  end if;
  if p_department_id is not null and not exists (
       select 1 from hrms.departments where id = p_department_id and org_id = v_actor.org_id) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown company.', '{"department_id":"Unknown"}'::jsonb);
  end if;
  if p_id is not null and p_active is false and exists (
       select 1 from hrms.team_memberships m join hrms.employees e on e.id = m.employee_id
       where m.team_id = p_id and m.org_id = v_actor.org_id and e.status <> 'inactive'
         and (m.effective_to is null or m.effective_to > hrms.org_today(v_actor.org_id))) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Move its people to another team first.');
  end if;
  begin
    if p_id is null then
      insert into hrms.teams (org_id, name, department_id, active)
      values (v_actor.org_id, v_name, p_department_id, coalesce(p_active, true))
      returning * into v_row;
    else
      update hrms.teams set name = v_name, department_id = p_department_id, active = coalesce(p_active, active),
                            version = version + 1
      where id = p_id and org_id = v_actor.org_id and version = p_expected_version
      returning * into v_row;
      if not found then perform hrms.raise_error('STALE_VERSION', 'Reload and try again.', null, true); end if;
    end if;
  exception when unique_violation then
    perform hrms.raise_error('VALIDATION_FAILED', 'This company already has a team with this name.', '{"name":"Already exists"}'::jsonb);
  end;
  perform hrms.sync_companies(v_actor.org_id);
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'team.saved', 'team', v_row.id,
    jsonb_build_object('name', v_row.name, 'active', v_row.active, 'department_id', v_row.department_id));
  return hrms.ok(to_jsonb(v_row), v_row.version);
end;
$$;

-- from 20261223130000_expenses.sql
create or replace function public.internal_sheet_export(p_org_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org hrms.organizations;
  v_cfg hrms.sheet_sync;
  v_today date;
  v_from date;
  v_tz text;
  v_ids uuid[];
  v_tabs jsonb := '[]'::jsonb;
  v_rows jsonb;
  v_counts jsonb := '{}'::jsonb;
begin
  select * into v_org from hrms.organizations where id = p_org_id;
  select * into v_cfg from hrms.sheet_sync where org_id = p_org_id;
  if v_org.id is null or v_cfg.org_id is null then perform hrms.raise_error('NOT_FOUND'); end if;
  v_tz := v_org.timezone;
  v_today := hrms.org_today(p_org_id);
  v_from := (date_trunc('month', v_today) - interval '1 month')::date;
  select array_agg(id) into v_ids from hrms.employees where org_id = p_org_id and auth_user_id is not null;
  v_ids := coalesce(v_ids, array[]::uuid[]);

  -- Employees
  select coalesce(jsonb_agg(jsonb_build_array(
           e.employee_code, e.full_name, coalesce(e.designation, ''), coalesce(d.name, ''),
           coalesce(t.name, ''), array_to_string(hrms.employee_roles(e.id), ', '),
           coalesce(o.name, ''), coalesce(sh.name, ''), initcap(e.status),
           e.join_date::text, coalesce(e.end_date::text, ''),
           coalesce(e.business_email, ''), coalesce(e.business_phone, ''))
         order by e.employee_code), '[]'::jsonb)
    into v_rows
  from hrms.employees e
  left join hrms.departments d on d.id = e.department_id
  left join lateral (select tm.team_id from hrms.team_memberships tm where tm.employee_id = e.id
                     and tm.effective_from <= v_today and (tm.effective_to is null or tm.effective_to > v_today)
                     limit 1) tmx on true
  left join hrms.teams t on t.id = tmx.team_id
  left join lateral (select oa.office_id from hrms.office_assignments oa where oa.employee_id = e.id
                     and oa.effective_from <= v_today and (oa.effective_to is null or oa.effective_to > v_today)
                     limit 1) oax on true
  left join hrms.offices o on o.id = oax.office_id
  left join lateral (select sa.shift_id from hrms.shift_assignments sa where sa.employee_id = e.id
                     and sa.effective_from <= v_today and (sa.effective_to is null or sa.effective_to > v_today)
                     limit 1) sax on true
  left join hrms.shifts sh on sh.id = sax.shift_id
  where e.org_id = p_org_id and e.auth_user_id is not null;
  v_tabs := v_tabs || jsonb_build_object('name', 'Employees', 'header', jsonb_build_array(
    'Employee ID', 'Name', 'Designation', 'Company', 'Team', 'Roles', 'Office', 'Shift', 'Status',
    'Joined', 'Left', 'Work email', 'Work phone'), 'rows', v_rows);
  v_counts := v_counts || jsonb_build_object('Employees', jsonb_array_length(v_rows));

  -- Attendance (current + previous month, up to today)
  select coalesce(jsonb_agg(jsonb_build_array(
           r.shift_date::text, e.employee_code, e.full_name,
           initcap(replace(r.status, '_', ' ')),
           coalesce(hrms.sheet_ts(r.effective_in_at, v_tz), ''), coalesce(hrms.sheet_ts(r.effective_out_at, v_tz), ''),
           hrms.sheet_hm((r.calc).required_seconds), hrms.sheet_hm((r.calc).credited_seconds),
           hrms.sheet_hm((r.calc).shortfall_seconds), hrms.sheet_hm((r.calc).extra_seconds),
           case when (r.calc).is_late then 'Yes' else '' end,
           case r.effective_source when 'manual' then 'Correction' when 'mixed' then 'Corrected'
                when 'gps' then 'Location verified' else coalesce(r.effective_source, '') end)
         order by r.shift_date desc, e.employee_code), '[]'::jsonb)
    into v_rows
  from hrms.attendance_rows(p_org_id, v_ids, v_from, v_today, now()) r
  join hrms.employees e on e.id = r.employee_id
  where r.is_required or r.session_id is not null or r.status = 'leave';
  v_tabs := v_tabs || jsonb_build_object('name', 'Attendance', 'header', jsonb_build_array(
    'Date', 'Employee ID', 'Name', 'Status', 'Check in', 'Check out', 'Expected (h:mm)', 'Worked (h:mm)',
    'Short (h:mm)', 'Extra (h:mm)', 'Late', 'Source'), 'rows', v_rows);
  v_counts := v_counts || jsonb_build_object('Attendance', jsonb_array_length(v_rows));

  -- Requests (leave + corrections) with their latest decision
  select coalesce(jsonb_agg(jsonb_build_array(
           coalesce(hrms.sheet_ts(q.submitted_at, v_tz), hrms.sheet_ts(q.created_at, v_tz)),
           e.employee_code, e.full_name,
           case q.kind when 'leave' then coalesce(lt.name, 'Leave') else hrms.change_category_label(q.kind) end,
           coalesce(q.start_date::text, q.target_shift_date::text, ''), coalesce(q.end_date::text, ''),
           coalesce((q.units / 2.0)::numeric(6,1)::text, ''),
           initcap(replace(q.state, '_', ' ')), coalesce(rv.full_name, ''),
           coalesce(dc.full_name, ''), coalesce(hrms.sheet_ts(q.decided_at, v_tz), ''))
         order by coalesce(q.submitted_at, q.created_at) desc), '[]'::jsonb)
    into v_rows
  from hrms.requests q
  join hrms.employees e on e.id = q.employee_id
  left join hrms.leave_types lt on lt.id = q.leave_type_id
  left join hrms.employees rv on rv.id = q.assigned_reviewer_id
  left join hrms.employees dc on dc.id = q.decided_by
  where q.org_id = p_org_id and q.state <> 'draft'
    and coalesce(q.submitted_at, q.created_at) > now() - interval '400 days';
  v_tabs := v_tabs || jsonb_build_object('name', 'Leave & Requests', 'header', jsonb_build_array(
    'Submitted', 'Employee ID', 'Name', 'Type', 'From / day', 'To', 'Days', 'State', 'Reviewer',
    'Decided by', 'Decided at'), 'rows', v_rows);
  v_counts := v_counts || jsonb_build_object('Leave & Requests', jsonb_array_length(v_rows));

  -- Approval history (who did what; reasons stay in the app)
  select coalesce(jsonb_agg(jsonb_build_array(
           hrms.sheet_ts(ev.created_at, v_tz), e.employee_code, e.full_name,
           hrms.change_category_label(q.kind),
           initcap(replace(ev.action, '_', ' ')), coalesce(a.full_name, 'System'),
           initcap(replace(coalesce(ev.from_state, ''), '_', ' ')), initcap(replace(coalesce(ev.to_state, ''), '_', ' ')))
         order by ev.created_at desc), '[]'::jsonb)
    into v_rows
  from (select * from hrms.approval_events where org_id = p_org_id
        and created_at > now() - interval '400 days' order by created_at desc limit 5000) ev
  join hrms.requests q on q.id = ev.request_id
  join hrms.employees e on e.id = q.employee_id
  left join hrms.employees a on a.id = ev.actor_id;
  v_tabs := v_tabs || jsonb_build_object('name', 'Approvals', 'header', jsonb_build_array(
    'When', 'Employee ID', 'Name', 'Request', 'Action', 'By', 'From', 'To'), 'rows', v_rows);
  v_counts := v_counts || jsonb_build_object('Approvals', jsonb_array_length(v_rows));

  -- Leave balances for the current leave year (paid types)
  with yr as (select hrms.leave_year_of(v_org.leave_year_start_month, v_today) as y),
  acc as (select a.* from hrms.leave_accounts a, yr where a.org_id = p_org_id and a.leave_year = yr.y),
  led as (
    select l.account_id,
           coalesce(sum(l.units) filter (where l.entry_kind in ('allocate', 'adjust')), 0) as allocated,
           coalesce(-sum(l.units) filter (where l.entry_kind = 'debit'), 0)
             - coalesce(sum(l.units) filter (where l.entry_kind = 'credit_back'), 0) as used
    from hrms.leave_ledger l where l.account_id in (select id from acc) group by l.account_id),
  res as (select r.account_id, sum(r.units) as reserved from hrms.leave_reservations r
          where r.account_id in (select id from acc) and r.state = 'active' group by r.account_id),
  av as (select x.account_id, sum(x.available) filter (where x.valid_to > v_today) as available
         from hrms.allocation_availability(array(select id from acc)) x group by x.account_id)
  select coalesce(jsonb_agg(jsonb_build_array(
           e.employee_code, e.full_name, (select y from yr), t.name,
           coalesce(led.allocated, 0) / 2.0, coalesce(led.used, 0) / 2.0,
           coalesce(res.reserved, 0) / 2.0, coalesce(av.available, 0) / 2.0)
         order by e.employee_code, t.name), '[]'::jsonb)
    into v_rows
  from acc
  join hrms.employees e on e.id = acc.employee_id
  join hrms.leave_types t on t.id = acc.leave_type_id and t.paid
  left join led on led.account_id = acc.id
  left join res on res.account_id = acc.id
  left join av on av.account_id = acc.id;
  v_tabs := v_tabs || jsonb_build_object('name', 'Leave Balances', 'header', jsonb_build_array(
    'Employee ID', 'Name', 'Leave year', 'Leave type', 'Allocated (days)', 'Used (days)', 'Pending (days)',
    'Available (days)'), 'rows', v_rows);
  v_counts := v_counts || jsonb_build_object('Leave Balances', jsonb_array_length(v_rows));

  -- Roles & access
  select coalesce(jsonb_agg(jsonb_build_array(
           e.employee_code, e.full_name,
           coalesce(nullif(array_to_string(hrms.employee_roles(e.id), ', '), ''), 'member'),
           coalesce((select string_agg(pg.permission, ', ' order by pg.permission) from hrms.permission_grants pg
                     where pg.employee_id = e.id and pg.revoked_at is null and pg.effective_from <= now()), ''),
           initcap(e.status))
         order by e.employee_code), '[]'::jsonb)
    into v_rows
  from hrms.employees e where e.org_id = p_org_id and e.auth_user_id is not null;
  v_tabs := v_tabs || jsonb_build_object('name', 'Roles & Access', 'header', jsonb_build_array(
    'Employee ID', 'Name', 'Roles', 'Extra permissions', 'Status'), 'rows', v_rows);

  -- Teams
  select coalesce(jsonb_agg(jsonb_build_array(
           t.name, coalesce(d.name, ''),
           coalesce((select string_agg(m.full_name, ', ') from hrms.team_managers tm join hrms.employees m on m.id = tm.manager_id
                     where tm.team_id = t.id and tm.effective_from <= v_today
                       and (tm.effective_to is null or tm.effective_to > v_today)), ''),
           (select count(*) from hrms.team_memberships tm where tm.team_id = t.id and tm.effective_from <= v_today
              and (tm.effective_to is null or tm.effective_to > v_today)),
           case when t.active then 'Active' else 'Inactive' end)
         order by t.name), '[]'::jsonb)
    into v_rows
  from hrms.teams t left join hrms.departments d on d.id = t.department_id
  where t.org_id = p_org_id;
  v_tabs := v_tabs || jsonb_build_object('name', 'Teams', 'header', jsonb_build_array(
    'Team', 'Company', 'Manager', 'Members', 'Status'), 'rows', v_rows);

  -- Salary (only when the Admin turned it on with a password confirmation)
  if v_cfg.include_salary then
    select coalesce(jsonb_agg(jsonb_build_array(
             e.employee_code, e.full_name, sp.monthly_salary, coalesce(sp.currency, 'INR'),
             coalesce(sp.effective_from::text, ''), coalesce(sp.bank_name, ''),
             case when sp.account_last4 is null then '' else 'XXXX' || sp.account_last4 end,
             coalesce(sp.ifsc, ''),
             (select coalesce(sum(p.net_amount), 0) from hrms.payslips p
              where p.employee_id = e.id and p.published_at is not null))
           order by e.employee_code), '[]'::jsonb)
      into v_rows
    from hrms.employees e left join hrms.salary_profiles sp on sp.employee_id = e.id
    where e.org_id = p_org_id and e.auth_user_id is not null;
    v_tabs := v_tabs || jsonb_build_object('name', 'Salary', 'header', jsonb_build_array(
      'Employee ID', 'Name', 'Monthly salary', 'Currency', 'Effective from', 'Bank', 'Account', 'IFSC',
      'Paid to date'), 'rows', v_rows);
  end if;

  v_tabs := jsonb_build_array(jsonb_build_object('name', 'Overview', 'header', jsonb_build_array('HRMS live data', ''),
    'rows', jsonb_build_array(
      jsonb_build_array('Organisation', v_org.name),
      jsonb_build_array('Last updated', hrms.sheet_ts(now(), v_tz) || ' (' || v_tz || ')'),
      jsonb_build_array('Active employees', (select count(*) from hrms.employees
                                             where org_id = p_org_id and status = 'active')),
      jsonb_build_array('Attendance covers', v_from::text || ' to ' || v_today::text),
      jsonb_build_array('Present today', (select count(*) from hrms.attendance_sessions s
                                          join hrms.work_schedule_instances w on w.id = s.schedule_instance_id
                                          where w.org_id = p_org_id and w.shift_date = v_today)),
      jsonb_build_array('Pending requests', (select count(*) from hrms.requests
                                             where org_id = p_org_id and state in ('submitted', 'under_review'))),
      jsonb_build_array('', ''),
      jsonb_build_array('This sheet is rewritten by the HRMS app. Edits made here are overwritten.', '')))) || v_tabs;

  update hrms.sheet_sync set last_attempt_at = now() where org_id = p_org_id;
  return jsonb_build_object('spreadsheet_id', v_cfg.spreadsheet_id, 'include_salary', v_cfg.include_salary,
                            'tabs', v_tabs, 'counts', v_counts);
end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
create or replace function hrms.daily_extras() returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org record;
begin
  for v_org in select id from hrms.organizations loop
    perform hrms.ensure_archive_periods(v_org.id);
    perform hrms.notify_absences(v_org.id);
    perform hrms.ensure_leave_rules(v_org.id);
    -- A team change planned for today changes the company too.
    perform hrms.sync_companies(v_org.id);
    perform hrms.close_replaced_teams(v_org.id);
  end loop;
end;
$$;

select hrms.apply_api_grants();
