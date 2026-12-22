-- Leave and salary rules of the company:
--
--   Paid leave      12 a year, one added each month; what is not taken stays
--                   usable until the leave year ends. Salary is not cut.
--   Medical leave   12 a year, all of them at once if needed, with a
--                   certificate. Salary is not cut once approved.
--   Unpaid leave    not coming without an approved leave. That day is not paid.
--   Permission      the hours away are cut from the salary.
--   Late arrival    only the time missed is cut, from this month on. Earlier
--                   months keep
--                   "4 late days = 1 day". HR and Admin can change the rule.
--   Grace period    15 minutes.
--
-- Functions marked "from" are their latest versions with these rules added.

-- ------------------------------------------------------------- salary rules

create table hrms.pay_rules (
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  from_month date not null check (extract(day from from_month) = 1),
  late_rule text not null check (late_rule in ('time', 'four_lates', 'none')),
  updated_by uuid references hrms.employees(id),
  updated_at timestamptz not null default now(),
  primary key (org_id, from_month)
);
alter table hrms.pay_rules enable row level security;
insert into hrms.pay_rules (org_id, from_month, late_rule)
select id, date '2000-01-01', 'four_lates' from hrms.organizations
union all
select id, date_trunc('month', hrms.org_today(id))::date, 'time' from hrms.organizations;

-- What a late arrival costs in the month of p_day.
create or replace function hrms.late_rule(p_org uuid, p_day date) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select r.late_rule from hrms.pay_rules r
                   where r.org_id = p_org and r.from_month <= p_day
                   order by r.from_month desc limit 1), 'time');
$$;

create or replace function public.get_pay_rules() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
begin
  return hrms.ok(jsonb_build_object('late_rule', hrms.late_rule(v_actor.org_id, v_today),
    'month', date_trunc('month', v_today)::date, 'can_edit', hrms.can_manage_payroll(v_actor)));
end;
$$;

-- Applies from the given month (this month when empty) onwards.
create or replace function public.save_pay_rules(p_late_rule text, p_from_month date default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', coalesce(p_from_month, hrms.org_today(v_actor.org_id)))::date;
  v_before text := hrms.late_rule(v_actor.org_id, v_month);
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_late_rule is null or p_late_rule not in ('time', 'four_lates', 'none') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose what a late arrival costs.', '{"late_rule":"Required"}'::jsonb);
  end if;
  insert into hrms.pay_rules (org_id, from_month, late_rule, updated_by)
  values (v_actor.org_id, v_month, p_late_rule, v_actor.employee_id)
  on conflict (org_id, from_month) do update
    set late_rule = excluded.late_rule, updated_by = excluded.updated_by, updated_at = now();
  delete from hrms.pay_rules where org_id = v_actor.org_id and from_month > v_month;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.rules_changed', 'organization', v_actor.org_id,
    jsonb_build_object('from_month', v_month, 'before', v_before, 'late_rule', p_late_rule));
  return public.get_pay_rules();
end;
$$;

-- Extra pay (bonus, extra hours) or another cut for one person and month.
create table hrms.pay_adjustments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  employee_id uuid not null,
  salary_month date not null check (extract(day from salary_month) = 1),
  label text not null check (char_length(label) between 2 and 120),
  amount numeric(12, 2) not null check (amount <> 0 and abs(amount) <= 10000000),
  created_by uuid not null references hrms.employees(id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references hrms.employees(id),
  foreign key (org_id, employee_id) references hrms.employees(org_id, id) on delete restrict
);
create index pay_adjustments_month on hrms.pay_adjustments (employee_id, salary_month) where removed_at is null;
alter table hrms.pay_adjustments enable row level security;

create or replace function public.save_pay_adjustment(p_employee_id uuid, p_month date, p_label text, p_amount numeric)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', p_month)::date;
  v_label text := hrms.clean_text(p_label, 120);
  v_errors jsonb := '{}'::jsonb;
  v_id uuid;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own salary is changed by an Admin.');
  end if;
  if not exists (select 1 from hrms.employees where id = p_employee_id and org_id = v_actor.org_id) then
    perform hrms.raise_error('NOT_FOUND', 'That employee was not found.');
  end if;
  if v_month is null or v_month > date_trunc('month', hrms.org_today(v_actor.org_id))::date then
    v_errors := v_errors || '{"month":"Choose this month or an earlier one"}';
  end if;
  if v_label is null or char_length(v_label) < 2 then v_errors := v_errors || '{"label":"Say what it is for"}'; end if;
  if p_amount is null or p_amount = 0 or abs(p_amount) > 10000000 or p_amount <> round(p_amount, 2) then
    v_errors := v_errors || '{"amount":"Enter an amount like 1500"}';
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the highlighted fields.', v_errors);
  end if;
  insert into hrms.pay_adjustments (org_id, employee_id, salary_month, label, amount, created_by)
  values (v_actor.org_id, p_employee_id, v_month, v_label, p_amount, v_actor.employee_id) returning id into v_id;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.adjustment_added', 'employee', p_employee_id,
    jsonb_build_object('month', v_month, 'label', v_label, 'amount', p_amount), 'business', p_employee_id);
  return hrms.ok(jsonb_build_object('id', v_id));
end;
$$;

create or replace function public.remove_pay_adjustment(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_row hrms.pay_adjustments;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_row from hrms.pay_adjustments
  where id = p_id and org_id = v_actor.org_id and removed_at is null for update;
  if not found then perform hrms.raise_error('NOT_FOUND', 'This was already removed.'); end if;
  if v_row.employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own salary is changed by an Admin.');
  end if;
  update hrms.pay_adjustments set removed_at = now(), removed_by = v_actor.employee_id where id = v_row.id;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.adjustment_removed', 'employee', v_row.employee_id,
    jsonb_build_object('month', v_row.salary_month, 'label', v_row.label, 'amount', v_row.amount), 'business', v_row.employee_id);
  return hrms.ok(jsonb_build_object('id', v_row.id));
end;
$$;

-- ---------------------------------------------------- attendance and salary

-- A half day marked by HR counts like a half day of leave (it was ignored).
-- from 20261117110000_machine_punch_attendance.sql
create or replace function hrms.attendance_rows(
  p_org uuid, p_employee_ids uuid[], p_from date, p_to date, p_now timestamptz
) returns setof hrms.attendance_row
language sql
stable
security definer
set search_path = ''
as $$
  with slots as (
    select ds.employee_id, ds.day,
           case when bool_or(ds.slot = 'FULL') or (bool_or(ds.slot = 'AM') and bool_or(ds.slot = 'PM')) then 3
                when bool_or(ds.slot = 'AM') then 1
                when bool_or(ds.slot = 'PM') then 2 else 0 end as slots
    from (
      select l.employee_id, l.day, l.slot from hrms.leave_day_slots l
      where l.employee_id = any(p_employee_ids) and l.day between p_from and p_to and l.state = 'approved'
      union all
      select m.employee_id, m.work_date, case m.half when 'first' then 'AM' else 'PM' end
      from hrms.half_day_marks m
      where m.employee_id = any(p_employee_ids) and m.work_date between p_from and p_to and m.revoked_at is null
    ) ds
    group by ds.employee_id, ds.day
  ),
  dev as (
    select d.employee_id, d.local_date,
           coalesce(d.corrected_in_at, d.first_in_at) as in_at,
           d.out_at
    from hrms.device_attendance_days d
    where d.org_id = p_org and d.employee_id = any(p_employee_ids) and d.local_date between p_from and p_to
      and coalesce(d.corrected_in_at, d.first_in_at) is not null
  ),
  src as (
    select w.*,
           s.id as s_id, s.state as s_state, s.effective_in_at as s_in, s.effective_out_at as s_out,
           s.effective_source as s_source, s.effective_revision as s_rev,
           dv.in_at as d_in, dv.out_at as d_out,
           ow.id as ow_id, ow.kind as ow_kind,
           coalesce(sl.slots, 0) as leave_slots
    from hrms.work_schedule_instances w
    left join hrms.attendance_sessions s on s.schedule_instance_id = w.id
    left join dev dv on s.id is null and dv.employee_id = w.employee_id and dv.local_date = w.shift_date
    left join slots sl on sl.employee_id = w.employee_id and sl.day = w.shift_date
    -- Outside work (HR/Admin) or approved work from home: a working day with
    -- no punches counts as the full shift.
    left join hrms.outside_work ow
      on ow.employee_id = w.employee_id and ow.work_date = w.shift_date and ow.revoked_at is null
     and w.kind in ('workday', 'extra_workday') and s.id is null and dv.in_at is null
    where w.org_id = p_org
      and w.employee_id = any(p_employee_ids)
      and w.shift_date between p_from and p_to
  ),
  eff as (
    select x.*,
           case when x.s_id is not null then x.s_state
                when x.d_in is not null then case when x.d_out is not null then 'closed' else 'open' end
                when x.ow_id is not null and p_now >= x.start_at then 'closed' end as e_state,
           case when x.s_id is not null then x.s_in
                when x.d_in is not null then x.d_in
                when x.ow_id is not null then x.start_at end as e_in,
           case when x.s_id is not null then x.s_out
                when x.d_in is not null then x.d_out
                when x.ow_id is not null then x.end_at end as e_out,
           case when x.s_id is not null then x.s_source
                when x.d_in is not null then 'device'
                when x.ow_id is not null then (case x.ow_kind when 'wfh' then 'wfh' else 'outside' end) end as e_source,
           case when x.s_id is not null then x.s_rev
                when x.d_in is not null or x.ow_id is not null then 0 end as e_rev,
           -- Times the day calculation uses (an open day has no out yet).
           case when x.s_id is not null then x.s_in
                when x.d_in is not null then x.d_in
                when x.ow_id is not null and p_now >= x.start_at then x.start_at end as c_in,
           case when x.s_id is not null then (case when x.s_state = 'closed' then x.s_out end)
                when x.d_in is not null then x.d_out
                when x.ow_id is not null and p_now >= x.start_at then x.end_at end as c_out
    from src x
  )
  select e.employee_id, e.shift_date, e.id, e.kind, e.is_required, e.timezone, e.start_at, e.end_at,
         e.half_split_at, e.lunch_start_at, e.lunch_end_at, e.lunch_paid, e.grace_seconds, e.expected_seconds,
         e.start_at - make_interval(secs => e.early_entry_seconds),
         e.end_at + make_interval(secs => e.checkout_extension_seconds),
         e.office_id,
         e.s_id, e.e_state, e.e_in, e.e_out, e.e_source, e.e_rev,
         e.leave_slots,
         hrms.day_status(e.kind, e.is_required, e.start_at,
                         e.end_at + make_interval(secs => e.checkout_extension_seconds),
                         e.e_state, e.leave_slots, p_now),
         hrms.calc_day(e.is_required, e.start_at, e.end_at, e.half_split_at, e.expected_seconds,
                       e.leave_slots, e.grace_seconds, e.early_credit, e.checkout_extension_seconds,
                       e.c_in, e.c_out)
  from eff e;
$$;

-- from 20261222140000_pay_for_days_worked.sql
create or replace function hrms.month_deductions(
  p_org uuid, p_employee_ids uuid[], p_month date, p_now timestamptz
) returns table (employee_id uuid, summary jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select date_trunc('month', p_month)::date as m_from,
           (date_trunc('month', p_month) + interval '1 month - 1 day')::date as m_to,
           least((date_trunc('month', p_month) + interval '1 month - 1 day')::date, hrms.org_today(p_org)) as upto
  ),
  rows as (
    select r.employee_id, r.status, (r.calc).is_late as is_late, r.leave_slots, r.effective_source,
           coalesce((r.calc).presence_seconds, 0) as presence_seconds,
           r.is_required, r.shift_date, coalesce((r.calc).late_seconds, 0) as late_seconds,
           greatest(1, extract(epoch from (r.end_at - r.start_at))) as shift_seconds,
           -- Permission inside the hours this person had to work that day.
           case when r.status in ('present', 'in_progress', 'needs_correction') then coalesce((
             select sum(hrms.overlap_seconds(p.from_at, p.to_at, (r.calc).required_start, (r.calc).required_end))
             from hrms.permissions p where p.employee_id = r.employee_id and p.work_date = r.shift_date), 0)
             else 0 end as permission_seconds,
           exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                   and x.shift_date = r.shift_date and x.revoked_at is null) as excused
    from bounds b, hrms.attendance_rows(p_org, p_employee_ids, b.m_from, b.upto, p_now) r
    join hrms.employees em on em.id = r.employee_id
    where b.upto >= b.m_from
      and r.shift_date between em.join_date and coalesce(em.end_date, r.shift_date)
  ),
  att as (
    select employee_id,
           count(*) filter (where status = 'present') as present_days,
           count(*) filter (where status in ('present', 'in_progress', 'needs_correction')) as worked_days,
           coalesce(sum(presence_seconds), 0) as worked_seconds,
           count(*) filter (where is_required and status not in ('upcoming', 'holiday', 'weekly_off', 'day_off'))
             as workdays_so_far,
           count(*) filter (where is_late and not excused
                              and status in ('present', 'in_progress', 'needs_correction')) as late_days,
           count(*) filter (where is_late and excused
                              and status in ('present', 'in_progress', 'needs_correction')) as excused_late_days,
           coalesce(sum(late_seconds / shift_seconds) filter (where is_late and not excused
                              and status in ('present', 'in_progress', 'needs_correction')), 0) as late_time_days,
           coalesce(sum(late_seconds) filter (where is_late and not excused
                              and status in ('present', 'in_progress', 'needs_correction')), 0) as late_seconds,
           coalesce(sum(permission_seconds), 0) as permission_seconds,
           coalesce(sum(permission_seconds / shift_seconds), 0) as permission_days,
           coalesce(sum(case when leave_slots in (1, 2) then 0.5 else 1 end) filter (where status = 'absent'), 0)
             as absent_days,
           count(*) as planned_days,
           -- Today counts once it has started for this person.
           bool_or(shift_date = (select upto from bounds) and status in ('upcoming', 'not_yet_in')) as today_open,
           count(*) filter (where effective_source = 'outside') as outside_days,
           count(*) filter (where effective_source = 'wfh') as wfh_days
    from rows group by employee_id
  ),
  lv as (
    select ds.employee_id, lt.category, sum(case ds.slot when 'FULL' then 1.0 else 0.5 end) as days
    from bounds b
    join hrms.leave_day_slots ds on ds.day between b.m_from and b.upto
    join hrms.requests rq on rq.id = ds.request_id
    join hrms.leave_types lt on lt.id = rq.leave_type_id
    where ds.employee_id = any(p_employee_ids) and ds.state = 'approved'
    group by ds.employee_id, lt.category
  ),
  per as (
    select e.id as employee_id, b.m_from, b.m_to, b.upto,
           extract(day from b.m_to)::integer as days_in_month,
           coalesce(a.present_days, 0) as present_days,
           coalesce(a.worked_days, 0) as worked_days,
           coalesce(a.worked_seconds, 0) as worked_seconds,
           coalesce(a.workdays_so_far, 0) as workdays_so_far,
           coalesce(a.late_days, 0) as late_days,
           coalesce(a.excused_late_days, 0) as excused_late_days,
           hrms.late_rule(p_org, b.m_from) as late_rule,
           coalesce(a.late_seconds, 0)::bigint as late_seconds,
           case hrms.late_rule(p_org, b.m_from)
             when 'four_lates' then (coalesce(a.late_days, 0) / 4)::numeric
             when 'time' then round(coalesce(a.late_time_days, 0)::numeric, 2)
             else 0 end as late_penalty_days,
           coalesce(a.permission_seconds, 0)::bigint as permission_seconds,
           round(coalesce(a.permission_days, 0)::numeric, 2) as permission_days,
           coalesce((select sum(x.amount) from hrms.pay_adjustments x where x.employee_id = e.id
                     and x.salary_month = b.m_from and x.removed_at is null and x.amount > 0), 0) as additions,
           coalesce((select -sum(x.amount) from hrms.pay_adjustments x where x.employee_id = e.id
                     and x.salary_month = b.m_from and x.removed_at is null and x.amount < 0), 0) as other_cuts,
           coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'label', x.label, 'amount', x.amount) order by x.created_at)
                     from hrms.pay_adjustments x where x.employee_id = e.id
                     and x.salary_month = b.m_from and x.removed_at is null), '[]'::jsonb) as adjustments,
           coalesce(a.absent_days, 0) as unpaid_without_days,
           coalesce((select days from lv where lv.employee_id = e.id and lv.category = 'unpaid'), 0) as unpaid_with_days,
           coalesce((select days from lv where lv.employee_id = e.id and lv.category = 'paid'), 0) as paid_leave_days,
           coalesce((select days from lv where lv.employee_id = e.id and lv.category = 'medical'), 0) as medical_leave_days,
           coalesce(a.outside_days, 0) as outside_days,
           coalesce(a.wfh_days, 0) as wfh_days,
           -- Days of the month this person was employed, all of it and up to now.
           greatest(0, least(b.m_to, coalesce(e.end_date, b.m_to)) - greatest(b.m_from, e.join_date) + 1) as employed_days,
           greatest(0, least(b.upto, coalesce(e.end_date, b.upto)) - greatest(b.m_from, e.join_date) + 1
             - case when coalesce(a.today_open, false) then 1 else 0 end) as counted_days,
           greatest(0, least(b.upto, coalesce(e.end_date, b.upto)) - greatest(b.m_from, e.join_date) + 1
             - coalesce(a.planned_days, 0)) as no_shift_days,
           sp.monthly_salary, coalesce(sp.currency, 'INR') as currency
    from bounds b
    cross join unnest(p_employee_ids) as u(id)
    join hrms.employees e on e.id = u.id
    left join att a on a.employee_id = e.id
    left join hrms.salary_profiles sp on sp.employee_id = e.id
  ),
  money as (
    select p.*,
           p.late_penalty_days + p.permission_days + p.unpaid_with_days + p.unpaid_without_days as cut_days,
           case when p.monthly_salary is not null then round(p.monthly_salary / p.days_in_month
             * (p.late_penalty_days + p.permission_days + p.unpaid_with_days + p.unpaid_without_days), 2) end as deduction
    from per p
  )
  select m.employee_id, jsonb_build_object(
    'month', m.m_from, 'counted_to', m.upto, 'days_in_month', m.days_in_month,
    'present_days', m.present_days,
    'worked_days', m.worked_days, 'worked_seconds', m.worked_seconds, 'workdays_so_far', m.workdays_so_far,
    'late_days', m.late_days, 'excused_late_days', m.excused_late_days,
    'late_penalty_days', m.late_penalty_days,
    'late_rule', m.late_rule, 'late_seconds', m.late_seconds,
    'lates_until_next_cut', case when m.late_rule = 'four_lates' then 4 - (m.late_days % 4) end,
    'permission_seconds', m.permission_seconds, 'permission_days', m.permission_days,
    'additions', m.additions, 'other_cuts', m.other_cuts, 'adjustments', m.adjustments,
    'unpaid_with_permission_days', m.unpaid_with_days,
    'unpaid_without_permission_days', m.unpaid_without_days,
    'paid_leave_days', m.paid_leave_days, 'medical_leave_days', m.medical_leave_days,
    'outside_days', m.outside_days, 'wfh_days', m.wfh_days,
    'cut_days', m.cut_days,
    'employed_days', m.employed_days, 'counted_days', m.counted_days, 'no_shift_days', m.no_shift_days,
    'paid_days', greatest(0, m.counted_days - m.cut_days),
    'monthly_salary', m.monthly_salary, 'currency', m.currency,
    'per_day_amount', case when m.monthly_salary is not null
                           then round(m.monthly_salary / m.days_in_month, 2) end,
    'estimated_deduction', m.deduction,
    'earned_so_far', case when m.monthly_salary is not null
      then greatest(0, round(m.monthly_salary * greatest(0, m.counted_days - m.cut_days) / m.days_in_month, 2)
                       + m.additions - m.other_cuts) end,
    'estimated_pay', case when m.monthly_salary is not null
      then greatest(0, round(m.monthly_salary * greatest(0, m.employed_days - m.cut_days) / m.days_in_month, 2)
                       + m.additions - m.other_cuts) end)
  from money m;
$$;

-- from 20261222140000_pay_for_days_worked.sql
create or replace function public.get_month_summary(p_employee_id uuid default null, p_month date default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_emp uuid := coalesce(p_employee_id, v_actor.employee_id);
  v_month date := date_trunc('month', coalesce(p_month, hrms.org_today(v_actor.org_id)))::date;
  v_summary jsonb;
  v_own boolean := v_emp = v_actor.employee_id;
begin
  if not v_own and not (hrms.has_perm(v_actor, 'reports.org')
                        and exists (select 1 from hrms.employees where id = v_emp and org_id = v_actor.org_id)) then
    perform hrms.raise_error('ACCESS_DENIED');
  end if;
  perform hrms.ensure_schedule_instances(v_actor.org_id, array[v_emp], v_month,
    least((v_month + interval '1 month - 1 day')::date, hrms.org_today(v_actor.org_id)));
  select d.summary into v_summary from hrms.month_deductions(v_actor.org_id, array[v_emp], v_month, clock_timestamp()) d;
  -- Money only for the owner and payroll managers.
  if not v_own and not hrms.can_manage_payroll(v_actor) then
    v_summary := v_summary - 'monthly_salary' - 'per_day_amount' - 'estimated_deduction' - 'estimated_pay'
                           - 'earned_so_far' - 'additions' - 'other_cuts' - 'adjustments';
  end if;
  return hrms.ok(v_summary || jsonb_build_object('employee', (
    select jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name,
                              'position_label', e.position_label, 'designation', e.designation)
    from hrms.employees e where e.id = v_emp)));
end;
$$;

-- from 20261222140000_pay_for_days_worked.sql
create or replace function public.get_month_deductions(
  p_month date default null, p_search text default null, p_limit integer default 50, p_offset integer default 0
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', coalesce(p_month, hrms.org_today(v_actor.org_id)))::date;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_ids uuid[];
  v_rows jsonb;
  v_totals jsonb;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select array_agg(e.id) into v_ids from hrms.employees e
  where e.org_id = v_actor.org_id and e.status <> 'pending'
    and e.join_date <= (v_month + interval '1 month - 1 day')::date
    and (e.end_date is null or e.end_date >= v_month)
    and (v_term is null or e.employee_code like upper(hrms.like_escape(v_term)) || '%'
         or lower(e.full_name) like '%' || lower(hrms.like_escape(v_term)) || '%');
  if v_ids is null then
    return hrms.ok(jsonb_build_object('month', v_month, 'rows', '[]'::jsonb, 'total', 0));
  end if;
  perform hrms.ensure_schedule_instances(v_actor.org_id, v_ids, v_month,
    least((v_month + interval '1 month - 1 day')::date, hrms.org_today(v_actor.org_id)));
  create temporary table if not exists pg_temp.month_rows (employee_id uuid, summary jsonb) on commit drop;
  truncate pg_temp.month_rows;
  insert into pg_temp.month_rows
  select * from hrms.month_deductions(v_actor.org_id, v_ids, v_month, clock_timestamp());

  select jsonb_build_object(
    'employees', count(*),
    'late_penalty_days', coalesce(sum((summary ->> 'late_penalty_days')::numeric), 0),
    'unpaid_with_permission_days', coalesce(sum((summary ->> 'unpaid_with_permission_days')::numeric), 0),
    'unpaid_without_permission_days', coalesce(sum((summary ->> 'unpaid_without_permission_days')::numeric), 0),
    'permission_days', coalesce(sum((summary ->> 'permission_days')::numeric), 0),
    'additions', coalesce(sum((summary ->> 'additions')::numeric), 0),
    'other_cuts', coalesce(sum((summary ->> 'other_cuts')::numeric), 0),
    'cut_days', coalesce(sum((summary ->> 'cut_days')::numeric), 0),
    'estimated_deduction', coalesce(sum((summary ->> 'estimated_deduction')::numeric), 0),
    'earned_so_far', coalesce(sum((summary ->> 'earned_so_far')::numeric), 0),
    'estimated_pay', coalesce(sum((summary ->> 'estimated_pay')::numeric), 0),
    'no_salary', count(*) filter (where summary ->> 'monthly_salary' is null))
    into v_totals from pg_temp.month_rows;

  select coalesce(jsonb_agg(x.j order by x.cut desc, x.name, x.id), '[]'::jsonb) into v_rows
  from (
    select m.summary || jsonb_build_object('employee', jsonb_build_object(
             'id', e.id, 'code', e.employee_code, 'name', e.full_name, 'status', e.status,
             'position_label', e.position_label),
             'payslip_published', p.published_at is not null, 'paid_amount', p.net_amount) as j,
           (m.summary ->> 'cut_days')::numeric as cut, e.full_name as name, e.id
    from pg_temp.month_rows m join hrms.employees e on e.id = m.employee_id
    left join hrms.payslips p on p.employee_id = e.id and p.salary_month = v_month
    order by (m.summary ->> 'cut_days')::numeric desc, e.full_name, e.id
    limit v_limit offset v_offset
  ) x;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'report.deductions_viewed', 'organization',
    v_actor.org_id, jsonb_build_object('month', v_month, 'employees', cardinality(v_ids)), 'access');
  return hrms.ok(jsonb_build_object('month', v_month, 'rows', v_rows, 'total', cardinality(v_ids),
                                    'totals', v_totals, 'limit', v_limit, 'offset', v_offset));
end;
$$;

-- The day also names a leave request that is waiting or was not approved, so
-- an unpaid day can say why.
-- from 20261222130000_permission_requests.sql
create or replace function hrms.attendance_row_json(r hrms.attendance_row) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'employee_id', r.employee_id, 'shift_date', r.shift_date, 'instance_id', r.instance_id,
    'kind', r.kind, 'is_required', r.is_required, 'status', r.status,
    'start_at', r.start_at, 'end_at', r.end_at, 'split_at', r.split_at,
    'lunch_start_at', r.lunch_start_at, 'lunch_end_at', r.lunch_end_at, 'lunch_paid', r.lunch_paid,
    'checkout_closes_at', r.checkout_closes_at, 'timezone', r.timezone,
    'session_id', r.session_id, 'session_state', r.session_state,
    'effective_in_at', r.effective_in_at, 'effective_out_at', r.effective_out_at,
    'effective_source', r.effective_source, 'effective_revision', r.effective_revision,
    'leave_slots', r.leave_slots,
    'required_start', (r.calc).required_start, 'required_end', (r.calc).required_end,
    'required_seconds', (r.calc).required_seconds, 'presence_seconds', (r.calc).presence_seconds,
    'credited_seconds', (r.calc).credited_seconds, 'shortfall_seconds', (r.calc).shortfall_seconds,
    'extra_seconds', (r.calc).extra_seconds, 'is_late', (r.calc).is_late,
    'late_seconds', (r.calc).late_seconds, 'is_early_departure', (r.calc).is_early_departure,
    'early_seconds', (r.calc).early_seconds, 'leave_conflict_seconds', (r.calc).leave_conflict_seconds,
    -- 'outside' = outside work (HR/Admin), 'wfh' = approved work from home.
    'work_mode', case when r.effective_source in ('outside', 'wfh') then r.effective_source end,
    'outside_reason', case when r.effective_source in ('outside', 'wfh') then
      (select o.reason from hrms.outside_work o
       where o.employee_id = r.employee_id and o.work_date = r.shift_date and o.revoked_at is null) end,
    'late_excused', case when (r.calc).is_late then exists (
      select 1 from hrms.late_excuses x
      where x.employee_id = r.employee_id and x.shift_date = r.shift_date and x.revoked_at is null) else false end,
    'leave_category', case when r.leave_slots > 0 then
      (select lt.category from hrms.leave_day_slots ds
       join hrms.requests rq on rq.id = ds.request_id
       join hrms.leave_types lt on lt.id = rq.leave_type_id
       where ds.employee_id = r.employee_id and ds.day = r.shift_date and ds.state = 'approved'
       order by case lt.category when 'unpaid' then 0 when 'medical' then 1 else 2 end limit 1) end,
    'leave_request', case when r.is_required then
      (select jsonb_build_object('id', q.id, 'state', q.state, 'category', lt.category, 'name', lt.name)
       from hrms.requests q join hrms.leave_types lt on lt.id = q.leave_type_id
       where q.employee_id = r.employee_id and q.kind = 'leave' and r.shift_date between q.start_date and q.end_date
         and q.state in ('submitted', 'under_review', 'returned', 'rejected', 'approved', 'cancellation_pending')
       order by (q.state in ('approved', 'cancellation_pending')) desc, q.created_at desc limit 1) end,
    'permission', (select jsonb_build_object('from_at', p.from_at, 'to_at', p.to_at) from hrms.permissions p
       where p.employee_id = r.employee_id and p.work_date = r.shift_date limit 1),
    -- A half day marked by HR ('first' | 'second'); shown, never recalculated here.
    'half_day_mark', (select m.half from hrms.half_day_marks m
       where m.employee_id = r.employee_id and m.work_date = r.shift_date and m.revoked_at is null limit 1)
  );
$$;

-- from 20261106130000_leave_categories_deductions.sql
create or replace function hrms.notify_absences(p_org uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_day date := hrms.org_today(p_org) - 1;
  v_ids uuid[] := hrms.active_employee_ids(p_org);
  v_count integer;
begin
  if cardinality(v_ids) = 0 then return 0; end if;
  perform hrms.ensure_schedule_instances(p_org, v_ids, v_day, v_day);
  with absent as (
    select r.employee_id from hrms.attendance_rows(p_org, v_ids, v_day, v_day, now()) r
    where r.status = 'absent'
  )
  select count(hrms.notify(p_org, a.employee_id, 'attendance.absent', 'Unpaid leave ' || to_char(v_day, 'FMDD Mon'),
    'You did not punch in and no leave is approved, so this day is not paid. '
      || 'If this is wrong, tell HR.',
    '/attendance/day?date=' || v_day::text, null, md5(a.employee_id::text || ':absent:' || v_day::text)::uuid))
    into v_count
  from absent a;
  return v_count;
end;
$$;

-- from 20261117110000_machine_punch_attendance.sql
create or replace function hrms.device_day_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_label text;
  v_link text := '/attendance/today?date=' || to_char(new.local_date, 'YYYY-MM-DD');
  v_row hrms.attendance_row;
  v_late text := '';
  v_lates integer;
  v_month date;
begin
  if not exists (select 1 from hrms.employees where id = new.employee_id and status = 'active') then
    return null;
  end if;
  select timezone into v_tz from hrms.organizations where id = new.org_id;
  if new.first_in_punch_id is not null and (tg_op = 'INSERT' or old.first_in_punch_id is null)
     and new.first_in_at > now() - interval '3 hours' then
    select d.label into v_label from hrms.device_punch_events p
    join hrms.attendance_devices d on d.serial = p.serial where p.id = new.first_in_punch_id;
    begin
      perform hrms.ensure_schedule_instances(new.org_id, array[new.employee_id], new.local_date, new.local_date);
      select r.* into v_row
      from hrms.attendance_rows(new.org_id, array[new.employee_id], new.local_date, new.local_date, now()) r
      where (r.calc).is_late
        and not exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                        and x.shift_date = r.shift_date and x.revoked_at is null)
      limit 1;
      if found then
        v_late := ' · Late by ' || hrms.fmt_minutes((v_row.calc).late_seconds);
        v_month := date_trunc('month', new.local_date)::date;
        select count(*) into v_lates
        from hrms.attendance_rows(new.org_id, array[new.employee_id], v_month, new.local_date, now()) r
        where (r.calc).is_late and r.status in ('present', 'in_progress', 'needs_correction')
          and not exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                          and x.shift_date = r.shift_date and x.revoked_at is null);
      end if;
    exception when others then
      v_late := '';  -- a lateness lookup problem must never block the punch
      v_lates := null;
    end;
    perform hrms.notify(new.org_id, new.employee_id, 'attendance.device_in',
      'You punched in at ' || hrms.fmt_clock(new.first_in_at, v_tz) || v_late,
      coalesce(v_label || '. ', '') || 'Wrong time? Tap to ask for a fix. Forget to punch out later? Do it from here.',
      v_link, jsonb_build_object('date', new.local_date), md5(new.first_in_punch_id::text || ':device_in')::uuid);
    if hrms.late_rule(new.org_id, new.local_date) <> 'four_lates' then
      null;  -- only the time missed is cut: nothing to count
    elsif v_lates is not null and v_lates > 0 and v_lates % 4 = 0 then
      perform hrms.notify(new.org_id, new.employee_id, 'attendance.late_penalty', 'Late ' || v_lates || ' times this month',
        'Every 4 late days cost 1 day of salary. This month: ' || (v_lates / 4) || ' day(s). '
          || 'If you had a reason, send a late arrival request.', '/attendance', null,
        md5(new.first_in_punch_id::text || ':late_penalty')::uuid);
    elsif v_lates is not null and v_lates % 4 = 3 then
      perform hrms.notify(new.org_id, new.employee_id, 'attendance.late_warning', 'Late ' || v_lates || ' times this month',
        'One more late day this month means 1 day of salary is cut. '
          || 'If you had a reason, send a late arrival request.', '/attendance', null,
        md5(new.first_in_punch_id::text || ':late_warning')::uuid);
    end if;
  end if;
  if new.device_out_punch_id is not null and (tg_op = 'INSERT' or old.device_out_punch_id is null)
     and new.device_out_at > now() - interval '3 hours' then
    perform hrms.notify(new.org_id, new.employee_id, 'attendance.device_out',
      'You punched out at ' || hrms.fmt_clock(new.device_out_at, v_tz),
      case when new.worked_minutes is not null then 'Worked ' || hrms.fmt_minutes(new.worked_minutes * 60) || '. ' else '' end || 'Tap if a time is wrong.',
      v_link, jsonb_build_object('date', new.local_date), md5(new.device_out_punch_id::text || ':device_out')::uuid);
  end if;
  return null;
end;
$$;

-- from 20261106130000_leave_categories_deductions.sql
create or replace function hrms.notify_punch(
  p_org uuid,
  p_employee uuid,
  p_event_id uuid,
  p_action text,
  p_at timestamptz,
  p_timezone text,
  p_is_late boolean,
  p_late_seconds integer,
  p_is_early_departure boolean,
  p_early_seconds integer
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_title text;
  v_body text;
  v_day date := (p_at at time zone coalesce(p_timezone, 'Asia/Kolkata'))::date;
  v_lates integer;
begin
  select left(e.full_name, 90) into v_name from hrms.employees e where e.id = p_employee;
  v_title := v_name || case when p_action = 'IN' then ' checked in' else ' checked out' end;
  v_body := case when p_action = 'IN' then 'In at ' else 'Out at ' end
    || btrim(to_char(p_at at time zone coalesce(p_timezone, 'Asia/Kolkata'), 'FMHH12:MI AM'))
    || case
         when p_action = 'IN' and p_is_late then ' · Late by ' || hrms.fmt_minutes(p_late_seconds)
         when p_action = 'IN' then ' · On time'
         when p_action = 'OUT' and p_is_early_departure then ' · Left early by ' || hrms.fmt_minutes(p_early_seconds)
         else ''
       end;

  perform hrms.notify(p_org, e.id, 'attendance.punch_' || lower(p_action), v_title, v_body,
    '/reports/hours?employee=' || p_employee::text,
    jsonb_build_object('employee_id', p_employee, 'action', p_action, 'at', p_at),
    md5(p_event_id::text || ':punch:' || e.id::text)::uuid)
  from hrms.employees e
  where e.org_id = p_org
    and e.status = 'active'
    and e.id <> p_employee
    and hrms.employee_roles(e.id) && array['hr', 'admin'];

  if p_action = 'IN' and p_is_late then
    select count(*) into v_lates
    from hrms.attendance_rows(p_org, array[p_employee], date_trunc('month', v_day)::date, v_day, p_at) r
    where (r.calc).is_late and r.status in ('present', 'in_progress', 'needs_correction')
      and not exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                      and x.shift_date = r.shift_date and x.revoked_at is null);
    if hrms.late_rule(p_org, v_day) <> 'four_lates' then
      null;  -- only the time missed is cut: nothing to count
    elsif v_lates > 0 and v_lates % 4 = 0 then
      perform hrms.notify(p_org, p_employee, 'attendance.late_penalty', 'Late ' || v_lates || ' times this month',
        'Every 4 late days cost 1 day of salary. This month: ' || (v_lates / 4) || ' day(s). '
          || 'If you had a reason, send a late arrival request.', '/attendance', null,
        md5(p_event_id::text || ':late_penalty')::uuid);
    elsif v_lates % 4 = 3 then
      perform hrms.notify(p_org, p_employee, 'attendance.late_warning', 'Late ' || v_lates || ' times this month',
        'One more late day this month means 1 day of salary is cut. '
          || 'If you had a reason, send a late arrival request.', '/attendance', null,
        md5(p_event_id::text || ':late_warning')::uuid);
    end if;
  end if;
end;
$$;

-- from 20261222130000_permission_requests.sql
create or replace function hrms.decide_request_core(
  p_actor hrms.actor, p_request_id uuid, p_decision text,
  p_reason text, p_expected_version integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_req hrms.requests;
  v_authority text;
  v_reason text := hrms.clean_text(p_reason, 1000);
  v_payload jsonb;
  v_to text;
begin
  if p_decision not in ('approve', 'reject', 'return') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown decision');
  end if;
  select * into v_req from hrms.requests where id = p_request_id for update;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_req.employee_id = p_actor.employee_id then
    perform hrms.raise_error('SELF_APPROVAL_FORBIDDEN', 'You cannot decide your own request.');
  end if;
  v_authority := hrms.review_authority(p_actor, v_req);
  if v_authority is null then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_req.state <> 'under_review' or v_req.version <> p_expected_version
     or v_req.locked_revision is distinct from v_req.current_revision then
    perform hrms.raise_error(
      'STALE_VERSION', 'This request changed. Reload it before deciding.', null, true);
  end if;
  if (p_decision in ('reject', 'return') or v_authority = 'admin') and v_reason is null then
    perform hrms.raise_error(
      'VALIDATION_FAILED', 'A reason is required.', '{"reason":"Required"}'::jsonb);
  end if;

  select payload into v_payload from hrms.request_revisions
  where request_id = v_req.id and revision_no = v_req.locked_revision;
  if not found then perform hrms.raise_error('STALE_VERSION', 'The reviewed revision is unavailable.'); end if;

  if p_decision = 'approve' then
    if v_req.kind = 'leave' then
      if hrms.leave_attendance_conflicts(v_req.employee_id, v_payload -> 'days') > 0 then
        perform hrms.raise_error('LEAVE_ATTENDANCE_CONFLICT',
          'Attendance was recorded during this leave. Return it for correction instead.');
      end if;
      perform hrms.debit_request(v_req.id, v_req.current_revision, p_actor.employee_id);
    elsif v_req.kind = 'correction' then
      perform hrms.apply_correction(v_req, v_payload, p_actor.employee_id, v_reason);
    elsif v_req.kind in ('late_excuse', 'wfh', 'comp_off', 'permission') then
      perform hrms.apply_attendance_request(v_req, v_payload, p_actor.employee_id);
    elsif v_req.kind = 'bank_details' then
      perform hrms.apply_bank_details(v_req, v_payload, p_actor);
    else
      perform hrms.apply_employee_change(v_req, v_payload, p_actor);
    end if;
    v_to := 'approved';
  elsif p_decision = 'reject' then
    perform hrms.release_request_holds(v_req.id);
    v_to := 'rejected';
  else
    perform hrms.release_request_holds(v_req.id);
    v_to := 'returned';
  end if;

  update hrms.requests set
    state = v_to, version = version + 1, decided_at = now(),
    decided_by = p_actor.employee_id,
    approved_revision = case when v_to = 'approved' then current_revision else approved_revision end
  where id = v_req.id returning * into v_req;
  perform hrms.request_event(v_req,
    case p_decision when 'approve' then 'approved' when 'reject' then 'rejected' else 'returned' end,
    p_actor.employee_id, v_reason, 'under_review', v_to);
  perform hrms.notify_request(v_req, v_req.employee_id, 'request.' || v_to,
    case when v_to = 'approved' then hrms.change_category_label(v_req.kind) || ' approved'
         when v_to = 'rejected' then hrms.change_category_label(v_req.kind) || ' not approved'
         else hrms.change_category_label(v_req.kind) || ' returned for changes' end,
    case when v_to = 'returned' then 'HR asked for changes. Open the request to update it.'
         when v_req.kind = 'wfh' and v_to = 'approved'
           then 'You can work from home ' || hrms.fmt_day_range(v_req.start_date, v_req.end_date)
                || '. No check-in is needed on those days.'
         when v_req.kind = 'comp_off' and v_to = 'approved'
           then 'Comp-off for working ' || hrms.fmt_day_range(v_req.target_shift_date, null)
                || ' was added to your leave balance (' || case when v_req.units = 1 then 'half a day' else '1 day' end || ').'
         when v_req.kind = 'permission' and v_to = 'approved'
           then 'Your permission ' || hrms.fmt_day_range(v_req.target_shift_date, null) || ' is approved. The hours away are cut from your salary.'
         when v_req.kind = 'late_excuse' and v_to = 'approved'
           then 'Your late arrival ' || hrms.fmt_day_range(v_req.target_shift_date, null)
                || ' will not count towards salary deductions.'
         else 'Open the app to see the details.' end, false);
  perform hrms.audit(p_actor.org_id, p_actor.employee_id, 'request.' || p_decision,
    'request', v_req.id,
    jsonb_build_object('revision', v_req.current_revision, 'authority', v_authority,
                       'reason', v_reason, 'category', v_req.kind,
                       'target_employee_id', hrms.change_target_employee(v_req)),
    'business', hrms.change_target_employee(v_req));
  return hrms.ok(hrms.request_detail(v_req), v_req.version);
end;
$$;

-- ------------------------------------------------------------ yearly leave

-- monthly: the year's days are added one month at a time. starts_on: months
-- before it are not given (the month these rules began). auto: made by the app.
alter table hrms.leave_policies
  add column monthly boolean not null default false,
  add column starts_on date,
  add column auto boolean not null default false;
-- What a policy gave to an allocation, so changing the policy gives or takes
-- only the difference.
alter table hrms.leave_allocations add column granted_units integer;
update hrms.leave_allocations a set granted_units = coalesce((
  select sum(l.units) from hrms.leave_ledger l where l.allocation_id = a.id and l.entry_kind = 'allocate'), 0)
where a.policy_id is not null;

create or replace function hrms.grant_policy_units(
  p_org uuid, p_account uuid, p_policy uuid, p_source text, p_from date, p_to date, p_op uuid, p_units integer, p_actor uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_alloc hrms.leave_allocations;
  v_delta integer;
  v_avail integer;
begin
  if p_units > 0 then
    insert into hrms.leave_allocations (org_id, account_id, source, valid_from, valid_to, policy_id, operation_id, reason, created_by)
    values (p_org, p_account, p_source, p_from, p_to, p_policy, p_op, 'Published policy allocation', p_actor)
    on conflict (account_id, operation_id) do nothing;
  end if;
  select * into v_alloc from hrms.leave_allocations where account_id = p_account and operation_id = p_op for update;
  if not found then return; end if;
  v_delta := p_units - coalesce(v_alloc.granted_units, 0);
  if v_delta > 0 then
    insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id, created_by)
    values (p_org, p_account, v_alloc.id, 'allocate', v_delta,
            case when v_alloc.granted_units is null then p_op else gen_random_uuid() end, p_actor);
  elsif v_delta < 0 then
    -- Days already used stay used.
    select av.available into v_avail from hrms.allocation_availability(array[p_account]) av where av.allocation_id = v_alloc.id;
    if least(v_avail, -v_delta) > 0 then
      insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id, created_by)
      values (p_org, p_account, v_alloc.id, 'adjust', -least(v_avail, -v_delta), gen_random_uuid(), p_actor);
    end if;
  end if;
  if v_delta <> 0 or v_alloc.granted_units is null then
    update hrms.leave_allocations set granted_units = p_units where id = v_alloc.id;
  end if;
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function hrms.allocate_policy_for_employee(p_policy_id uuid, p_employee uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pol hrms.leave_policies;
  v_org hrms.organizations;
  v_emp hrms.employees;
  v_start date;
  v_acc uuid;
  v_prev_acc uuid;
  v_units integer;
  v_months integer;
  v_carry integer;
  v_left integer;
  v_take integer;
  v_alloc uuid;
  v_op uuid := md5(p_policy_id::text || ':' || p_employee::text)::uuid;
  v_carry_op uuid := md5(p_policy_id::text || ':carry:' || p_employee::text)::uuid;
  v_month date;
  r record;
begin
  select * into v_pol from hrms.leave_policies where id = p_policy_id;
  select * into v_org from hrms.organizations where id = v_pol.org_id;
  select * into v_emp from hrms.employees where id = p_employee;
  v_start := make_date(v_pol.leave_year, v_org.leave_year_start_month, 1);
  insert into hrms.leave_accounts (org_id, employee_id, leave_type_id, leave_year)
  values (v_org.id, p_employee, v_pol.leave_type_id, v_pol.leave_year)
  on conflict (employee_id, leave_type_id, leave_year) do nothing;
  select id into v_acc from hrms.leave_accounts
  where employee_id = p_employee and leave_type_id = v_pol.leave_type_id and leave_year = v_pol.leave_year;

  -- The automatic days are not added on top of days given by hand before.
  if v_pol.auto and exists (select 1 from hrms.leave_allocations al
                            where al.account_id = v_acc and al.policy_id is null and al.created_at < v_pol.published_at) then
    return;
  end if;
  if v_pol.monthly then
    -- One share each month, from the joining month, usable until the year ends.
    for v_m in 1 .. 12 loop
      v_month := (v_start + make_interval(months => v_m - 1))::date;
      continue when v_month < date_trunc('month', greatest(v_emp.join_date, coalesce(v_pol.starts_on, v_start)))::date;
      perform hrms.grant_policy_units(v_org.id, v_acc, v_pol.id, 'annual', v_month, (v_start + interval '1 year')::date,
        md5(p_policy_id::text || ':' || p_employee::text || ':m' || v_m)::uuid,
        v_pol.annual_units * v_m / 12 - v_pol.annual_units * (v_m - 1) / 12, p_actor);
    end loop;
  else
    v_units := v_pol.annual_units;
    if v_pol.prorata and v_emp.join_date > v_start then
      v_months := 12 - ((extract(year from v_emp.join_date)::integer - v_pol.leave_year) * 12
                        + extract(month from v_emp.join_date)::integer - v_org.leave_year_start_month);
      v_units := greatest(0, least(12, v_months)) * v_pol.annual_units / 12;
    end if;
    perform hrms.grant_policy_units(v_org.id, v_acc, v_pol.id,
      case when v_units < v_pol.annual_units then 'prorata' else 'annual' end, v_start,
      (v_start + interval '1 year')::date, v_op, v_units, p_actor);
  end if;

  -- Carry forward from the previous leave year, capped, moved exactly once.
  if v_pol.carry_cap_units > 0 then
    select id into v_prev_acc from hrms.leave_accounts
    where employee_id = p_employee and leave_type_id = v_pol.leave_type_id and leave_year = v_pol.leave_year - 1
    for update;
    if v_prev_acc is not null and not exists (
         select 1 from hrms.leave_allocations where account_id = v_acc and operation_id = v_carry_op) then
      select coalesce(sum(av.available), 0) into v_carry from hrms.allocation_availability(array[v_prev_acc]) av;
      v_carry := least(greatest(v_carry, 0), v_pol.carry_cap_units);
      if v_carry > 0 then
        v_left := v_carry;
        for r in select av.* from hrms.allocation_availability(array[v_prev_acc]) av
                 where av.available > 0 order by av.valid_to, av.allocation_id loop
          exit when v_left = 0;
          v_take := least(v_left, r.available);
          insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id, created_by)
          values (v_org.id, v_prev_acc, r.allocation_id, 'expire', -v_take, v_carry_op, p_actor);
          v_left := v_left - v_take;
        end loop;
        insert into hrms.leave_allocations (org_id, account_id, source, valid_from, valid_to, policy_id, operation_id,
                                            reason, created_by)
        values (v_org.id, v_acc, 'carry_forward', v_start,
                case when v_pol.carry_expiry_months is null then (v_start + interval '1 year')::date
                     else (v_start + make_interval(months => v_pol.carry_expiry_months))::date end,
                v_pol.id, v_carry_op, 'Carried forward from previous leave year', p_actor)
        returning id into v_alloc;
        insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id, created_by)
        values (v_org.id, v_acc, v_alloc, 'allocate', v_carry, v_carry_op, p_actor);
      end if;
    end if;
  end if;
end;
$$;

-- Gives every company its 12 paid (one a month) and 12 medical days for this
-- leave year, and for the next one in its last weeks. A policy that HR or Admin
-- set for the year is left as it is, and so is the balance of a person who was
-- given days by hand before. Safe to run again.
create or replace function hrms.ensure_leave_rules(p_org uuid, p_only uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_org hrms.organizations;
  v_today date := hrms.org_today(p_org);
  v_now_year integer;
  v_year integer;
  v_cat text;
  v_type uuid;
  v_pol hrms.leave_policies;
  v_emp uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('hrms.leave_rules:' || p_org::text, 0));
  select * into v_org from hrms.organizations where id = p_org;
  v_now_year := hrms.leave_year_of(v_org.leave_year_start_month, v_today);
  for v_year in select y from generate_series(v_now_year, hrms.leave_year_of(v_org.leave_year_start_month, v_today + 75)) y loop
    foreach v_cat in array array['paid', 'medical'] loop
      select t.id into v_type from hrms.leave_types t
      where t.org_id = p_org and t.active and t.category = v_cat and t.code <> 'COMP_OFF'
      order by (t.code in ('PL', 'ML')) desc, t.created_at, t.id limit 1;
      continue when v_type is null;
      select * into v_pol from hrms.leave_policies where leave_type_id = v_type and leave_year = v_year;
      if not found then
        insert into hrms.leave_policies (org_id, leave_type_id, leave_year, annual_units, prorata, monthly, auto, starts_on,
                                         state, published_at)
        values (p_org, v_type, v_year, 24, false, v_cat = 'paid', true,
                case when v_year = v_now_year then date_trunc('month', v_today)::date end, 'published', now())
        returning * into v_pol;
      end if;
      continue when v_pol.state <> 'published';
      foreach v_emp in array hrms.active_employee_ids(p_org) loop
        if p_only is null or p_only = v_emp then
          perform hrms.allocate_policy_for_employee(v_pol.id, v_emp, null);
        end if;
      end loop;
    end loop;
  end loop;
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function hrms.allocate_published_leave(p_org uuid, p_employee uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org hrms.organizations;
  v_pol record;
begin
  perform hrms.ensure_leave_rules(p_org, p_employee);
  select * into v_org from hrms.organizations where id = p_org;
  for v_pol in
    select p.id from hrms.leave_policies p join hrms.leave_types t on t.id = p.leave_type_id
    where p.org_id = p_org and p.state = 'published' and t.active and t.paid
      and p.leave_year = hrms.leave_year_of(v_org.leave_year_start_month, hrms.org_today(p_org))
  loop
    perform hrms.allocate_policy_for_employee(v_pol.id, p_employee, null);
  end loop;
end;
$$;

-- from 20261106130000_leave_categories_deductions.sql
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
  end loop;
end;
$$;

-- Uses the newest month first, so a day taken later in the year does not eat
-- the only day an earlier month had.
-- from 20260929100300_leave_requests.sql
create or replace function hrms.reserve_leave(
  p_org uuid, p_employee uuid, p_request uuid, p_revision integer, p_type hrms.leave_types, p_days jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_years integer[];
  v_account_ids uuid[];
  a_id uuid[]; a_account uuid[]; a_from date[]; a_to date[]; a_year integer[]; a_avail integer[];
  r_account uuid[] := '{}'; r_alloc uuid[] := '{}'; r_day date[] := '{}'; r_slot text[] := '{}';
  r_units integer[] := '{}';
  v_day record;
  v_need integer;
  v_take integer;
  i integer;
begin
  -- Day/slot occupancy first (exclusion constraint = authoritative overlap check).
  begin
    insert into hrms.leave_day_slots (org_id, employee_id, request_id, revision_no, day, slot, slot_range, state)
    select p_org, p_employee, p_request, p_revision, d.day, d.slot, hrms.slot_range(d.slot), 'reserved'
    from jsonb_to_recordset(p_days) as d(day date, slot text);
  exception when exclusion_violation then
    perform hrms.raise_error('OVERLAPPING_LEAVE', 'You already have leave on one of these days.',
      '{"start_date":"Overlaps an existing leave request"}'::jsonb);
  end;

  if not p_type.paid then
    return;  -- unpaid leave consumes no balance, only day slots
  end if;

  select array_agg(distinct (d ->> 'leave_year')::integer) into v_years from jsonb_array_elements(p_days) d;

  select array_agg(id order by id) into v_account_ids
  from (select id from hrms.leave_accounts
        where employee_id = p_employee and leave_type_id = p_type.id and leave_year = any(v_years)
        order by id for update) locked;

  if v_account_ids is null
     or cardinality(v_account_ids) < cardinality(v_years) then
    perform hrms.raise_error('INSUFFICIENT_BALANCE', 'No leave balance is available for these dates.',
      '{"leave_type_id":"No balance allocated for this leave year"}'::jsonb);
  end if;

  select array_agg(av.allocation_id order by av.valid_to, av.valid_from desc, av.allocation_id),
         array_agg(av.account_id order by av.valid_to, av.valid_from desc, av.allocation_id),
         array_agg(av.valid_from order by av.valid_to, av.valid_from desc, av.allocation_id),
         array_agg(av.valid_to order by av.valid_to, av.valid_from desc, av.allocation_id),
         array_agg(acc.leave_year order by av.valid_to, av.valid_from desc, av.allocation_id),
         array_agg(av.available order by av.valid_to, av.valid_from desc, av.allocation_id)
    into a_id, a_account, a_from, a_to, a_year, a_avail
  from hrms.allocation_availability(v_account_ids) av
  join hrms.leave_accounts acc on acc.id = av.account_id;

  -- Greedy in memory: earliest-expiring valid allocation first; a full day may
  -- split across two allocations. No SQL runs inside this loop.
  for v_day in
    select (d ->> 'day')::date as day, d ->> 'slot' as slot, (d ->> 'units')::integer as units,
           (d ->> 'leave_year')::integer as leave_year
    from jsonb_array_elements(p_days) d order by 1
  loop
    v_need := v_day.units;
    if a_id is not null then
      for i in 1 .. cardinality(a_id) loop
        exit when v_need = 0;
        if a_year[i] = v_day.leave_year and v_day.day >= a_from[i] and v_day.day < a_to[i] and a_avail[i] > 0 then
          v_take := least(v_need, a_avail[i]);
          a_avail[i] := a_avail[i] - v_take;
          v_need := v_need - v_take;
          r_account := r_account || a_account[i];
          r_alloc := r_alloc || a_id[i];
          r_day := r_day || v_day.day;
          r_slot := r_slot || v_day.slot;
          r_units := r_units || v_take;
        end if;
      end loop;
    end if;
    if v_need > 0 then
      perform hrms.raise_error('INSUFFICIENT_BALANCE', 'Not enough leave balance for these dates.',
        jsonb_build_object('leave_type_id', format('Insufficient balance for leave year %s', v_day.leave_year)));
    end if;
  end loop;

  insert into hrms.leave_reservations (org_id, request_id, revision_no, account_id, allocation_id, day, slot, units)
  select p_org, p_request, p_revision, x.account_id, x.allocation_id, x.day, x.slot, x.units
  from unnest(r_account, r_alloc, r_day, r_slot, r_units) as x(account_id, allocation_id, day, slot, units);
end;
$$;

-- available_units: usable today. later_units: added in the coming months.
-- from 20260929100300_leave_requests.sql
create or replace function public.get_leave_balances(p_leave_year integer default null) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_org hrms.organizations;
  v_year integer;
  v_rows jsonb;
  v_on date;
begin
  select * into v_org from hrms.organizations where id = v_actor.org_id;
  v_year := coalesce(p_leave_year, hrms.leave_year_of(v_org.leave_year_start_month, hrms.org_today(v_org.id)));
  v_on := greatest(hrms.org_today(v_org.id), make_date(v_year, v_org.leave_year_start_month, 1));
  with acc as (
    select a.* from hrms.leave_accounts a
    where a.employee_id = v_actor.employee_id and a.leave_year = v_year
  ),
  ledger as (
    select l.account_id,
           sum(l.units) filter (where l.entry_kind = 'allocate') as allocated,
           -sum(l.units) filter (where l.entry_kind = 'debit') as debited,
           sum(l.units) filter (where l.entry_kind = 'credit_back') as credited_back,
           -sum(l.units) filter (where l.entry_kind = 'expire') as expired,
           sum(l.units) filter (where l.entry_kind = 'adjust') as adjusted
    from hrms.leave_ledger l where l.account_id in (select id from acc)
    group by l.account_id
  ),
  reserved as (
    select r.account_id, sum(r.units) as reserved from hrms.leave_reservations r
    where r.account_id in (select id from acc) and r.state = 'active' group by r.account_id
  ),
  avail as (
    select av.account_id,
           sum(av.available) filter (where av.valid_to > hrms.org_today(v_org.id) and av.valid_from <= v_on) as available,
           sum(av.available) filter (where av.valid_from > v_on) as later
    from hrms.allocation_availability(array(select id from acc)) av
    group by av.account_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'leave_type', jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name, 'paid', t.paid,
                                            'half_day_allowed', t.half_day_allowed,
                                            'requires_attachment', t.requires_attachment),
           'leave_year', v_year,
           'allocated_units', coalesce(l.allocated, 0) + coalesce(l.adjusted, 0),
           'used_units', coalesce(l.debited, 0) - coalesce(l.credited_back, 0),
           'reserved_units', coalesce(r.reserved, 0),
           'expired_units', coalesce(l.expired, 0),
           'available_units', case when t.paid then coalesce(av.available, 0) else null end,
           'later_units', case when t.paid then coalesce(av.later, 0) else 0 end,
           'monthly', exists (select 1 from hrms.leave_policies p where p.leave_type_id = t.id and p.leave_year = v_year
                              and p.state = 'published' and p.monthly),
           'category', t.category
         ) order by t.name), '[]'::jsonb)
    into v_rows
  from hrms.leave_types t
  left join acc a on a.leave_type_id = t.id
  left join ledger l on l.account_id = a.id
  left join reserved r on r.account_id = a.id
  left join avail av on av.account_id = a.id
  where t.org_id = v_actor.org_id and t.active;
  return hrms.ok(jsonb_build_object('leave_year', v_year, 'balances', v_rows,
                                    'leave_year_start_month', v_org.leave_year_start_month));
end;
$$;

-- What is left on the first day of the leave: one row for its leave year.
-- from 20260929100300_leave_requests.sql
create or replace function public.open_request_for_review(p_request_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
  v_authority text;
  v_reason text := hrms.clean_text(p_reason, 1000);
  v_balance jsonb;
begin
  select * into v_req from hrms.requests where id = p_request_id for update;
  if not found then
    perform hrms.raise_error('ACCESS_DENIED');
  end if;
  v_authority := hrms.review_authority(v_actor, v_req);
  if v_authority is null then
    perform hrms.raise_error('ACCESS_DENIED');
  end if;
  if v_authority = 'admin' and v_reason is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'A reason is required to review as Admin fallback.',
      '{"reason":"Required for Admin override"}'::jsonb);
  end if;

  if v_req.state = 'submitted' then
    update hrms.requests
       set state = 'under_review', locked_revision = current_revision,
           first_opened_at = coalesce(first_opened_at, now()),
           first_opened_by = coalesce(first_opened_by, v_actor.employee_id),
           version = version + 1
     where id = v_req.id
    returning * into v_req;
    perform hrms.request_event(v_req, 'opened', v_actor.employee_id, v_reason, 'submitted', 'under_review');
  end if;

  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'request.review_opened', 'request', v_req.id,
    jsonb_build_object('revision', v_req.current_revision, 'authority', v_authority, 'reason', v_reason),
    'access', v_req.employee_id);

  if v_req.kind = 'leave' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'leave_year', x.leave_year, 'available', x.available, 'valid_to', x.valid_to)), '[]'::jsonb)
      into v_balance
    from (select acc.leave_year, sum(av.available)::integer as available, max(av.valid_to) as valid_to
    from hrms.leave_accounts acc
    cross join lateral hrms.allocation_availability(array[acc.id]) av
    where acc.employee_id = v_req.employee_id and acc.leave_type_id = v_req.leave_type_id
      and av.valid_from <= v_req.start_date and av.valid_to > v_req.start_date
      and acc.leave_year = hrms.leave_year_of((select o.leave_year_start_month from hrms.organizations o where o.id = v_req.org_id), v_req.start_date)
    group by acc.leave_year) x;
  end if;

  return hrms.ok(hrms.request_detail(v_req) || jsonb_build_object(
    'authority', v_authority, 'balance', v_balance,
    'attendance_conflicts', case when v_req.kind = 'leave' then hrms.leave_attendance_conflicts(
       v_req.employee_id, (select payload -> 'days' from hrms.request_revisions
                           where request_id = v_req.id and revision_no = v_req.current_revision)) end),
    v_req.version);
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function public.list_leave_policies(p_leave_year integer default null) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_org hrms.organizations;
  v_year integer;
begin
  if not hrms.can_draft_policy(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_org from hrms.organizations where id = v_actor.org_id;
  v_year := coalesce(p_leave_year, hrms.leave_year_of(v_org.leave_year_start_month, hrms.org_today(v_org.id)));
  return hrms.ok(jsonb_build_object('leave_year', v_year, 'leave_year_start_month', v_org.leave_year_start_month,
    'policies', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'leave_type', jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name, 'paid', t.paid),
        'annual_units', p.annual_units, 'carry_cap_units', p.carry_cap_units,
        'carry_expiry_months', p.carry_expiry_months, 'prorata', p.prorata, 'monthly', p.monthly, 'state', p.state,
        'published_at', p.published_at) order by t.name), '[]'::jsonb)
      from hrms.leave_policies p join hrms.leave_types t on t.id = p.leave_type_id
      where p.org_id = v_org.id and p.leave_year = v_year)));
end;
$$;

-- HR and Admin can set the days, and change them later: people get or lose
-- only the difference, and days already taken stay taken.
drop function public.save_leave_policy(uuid, integer, integer, integer, integer, boolean);
-- from 20260929100600_admin_config.sql
create or replace function public.save_leave_policy(
  p_leave_type_id uuid, p_leave_year integer, p_annual_units integer, p_carry_cap_units integer,
  p_carry_expiry_months integer, p_prorata boolean, p_monthly boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_row hrms.leave_policies;
  v_emp uuid;
begin
  if not hrms.can_draft_policy(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if not exists (select 1 from hrms.leave_types where id = p_leave_type_id and org_id = v_actor.org_id and paid) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose a paid leave type.', '{"leave_type_id":"Paid type"}'::jsonb);
  end if;
  if coalesce(p_annual_units, -1) not between 0 and 730 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Entitlement is in half-day units (0–730).',
      '{"annual_units":"0–730 half-days"}'::jsonb);
  end if;
  select * into v_row from hrms.leave_policies
  where leave_type_id = p_leave_type_id and leave_year = p_leave_year and state = 'published' for update;
  if found then
    if coalesce(p_monthly, v_row.monthly) <> v_row.monthly then
      perform hrms.raise_error('VALIDATION_FAILED', 'How the days are given can only change from the next leave year.',
        '{"monthly":"Fixed for this year"}'::jsonb);
    end if;
    update hrms.leave_policies set annual_units = p_annual_units, auto = false where id = v_row.id;
    foreach v_emp in array hrms.active_employee_ids(v_actor.org_id) loop
      perform hrms.allocate_policy_for_employee(v_row.id, v_emp, v_actor.employee_id);
    end loop;
    perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'leave_policy.changed', 'leave_policy', v_row.id,
      jsonb_build_object('before', v_row.annual_units, 'annual_units', p_annual_units));
    select * into v_row from hrms.leave_policies where id = v_row.id;
    return hrms.ok(to_jsonb(v_row));
  end if;
  insert into hrms.leave_policies (org_id, leave_type_id, leave_year, annual_units, carry_cap_units,
                                   carry_expiry_months, prorata, monthly, created_by)
  values (v_actor.org_id, p_leave_type_id, p_leave_year, p_annual_units, coalesce(p_carry_cap_units, 0),
          p_carry_expiry_months, coalesce(p_prorata, false), coalesce(p_monthly, false), v_actor.employee_id)
  on conflict (leave_type_id, leave_year) do update set annual_units = excluded.annual_units,
    carry_cap_units = excluded.carry_cap_units, carry_expiry_months = excluded.carry_expiry_months,
    prorata = excluded.prorata, monthly = excluded.monthly
  where hrms.leave_policies.state = 'draft'
  returning * into v_row;
  if v_row.id is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'This year''s policy is already published.');
  end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'leave_policy.draft_saved', 'leave_policy', v_row.id,
    to_jsonb(v_row) - 'created_at');
  return hrms.ok(to_jsonb(v_row));
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function public.publish_leave_policy(p_policy_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_pol hrms.leave_policies;
  v_org hrms.organizations;
  v_start date;
  v_emp uuid;
  v_count integer := 0;
begin
  if not hrms.can_draft_policy(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_pol from hrms.leave_policies where id = p_policy_id and org_id = v_actor.org_id for update;
  if not found or v_pol.state <> 'draft' then perform hrms.raise_error('VALIDATION_FAILED', 'Not a draft policy.'); end if;
  select * into v_org from hrms.organizations where id = v_actor.org_id;
  v_start := make_date(v_pol.leave_year, v_org.leave_year_start_month, 1);
  update hrms.leave_policies set state = 'published', published_at = now(), published_by = v_actor.employee_id
  where id = v_pol.id;

  foreach v_emp in array hrms.active_employee_ids(v_org.id) loop
    perform hrms.allocate_policy_for_employee(v_pol.id, v_emp, v_actor.employee_id);
    v_count := v_count + 1;
  end loop;

  perform hrms.audit(v_org.id, v_actor.employee_id, 'leave_policy.published', 'leave_policy', v_pol.id,
    jsonb_build_object('leave_year', v_pol.leave_year, 'employees', v_count, 'annual_units', v_pol.annual_units));
  return public.list_leave_policies(v_pol.leave_year);
end;
$$;

-- from 20260929100600_admin_config.sql
create or replace function public.adjust_leave_balance(
  p_employee_id uuid, p_leave_type_id uuid, p_leave_year integer, p_units integer, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_org hrms.organizations;
  v_acc uuid;
  v_alloc uuid;
  v_op uuid := gen_random_uuid();
  v_start date;
  v_reason text := hrms.clean_text(p_reason, 500);
  v_avail integer;
begin
  if not hrms.is_hr_or_admin(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own leave balance is changed by an Admin.');
  end if;
  if v_reason is null or coalesce(p_units, 0) = 0 or abs(p_units) > 730 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Units (non-zero) and a reason are required.');
  end if;
  if not exists (select 1 from hrms.employees where id = p_employee_id and org_id = v_actor.org_id)
     or not exists (select 1 from hrms.leave_types where id = p_leave_type_id and org_id = v_actor.org_id and paid) then
    perform hrms.raise_error('ACCESS_DENIED');
  end if;
  select * into v_org from hrms.organizations where id = v_actor.org_id;
  v_start := make_date(p_leave_year, v_org.leave_year_start_month, 1);
  insert into hrms.leave_accounts (org_id, employee_id, leave_type_id, leave_year)
  values (v_org.id, p_employee_id, p_leave_type_id, p_leave_year)
  on conflict (employee_id, leave_type_id, leave_year) do nothing;
  select id into v_acc from hrms.leave_accounts
  where employee_id = p_employee_id and leave_type_id = p_leave_type_id and leave_year = p_leave_year for update;
  if p_units > 0 then
    insert into hrms.leave_allocations (org_id, account_id, source, valid_from, valid_to, operation_id, reason, created_by)
    values (v_org.id, v_acc, 'manual', v_start, (v_start + interval '1 year')::date, v_op, v_reason, v_actor.employee_id)
    returning id into v_alloc;
    insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id, created_by)
    values (v_org.id, v_acc, v_alloc, 'allocate', p_units, v_op, v_actor.employee_id);
  else
    -- Deduct from the latest-expiring allocations without going negative.
    select coalesce(sum(available), 0) into v_avail from hrms.allocation_availability(array[v_acc]);
    if v_avail < -p_units then
      perform hrms.raise_error('INSUFFICIENT_BALANCE', 'The deduction exceeds the available balance.');
    end if;
    insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id, created_by)
    select v_org.id, v_acc, x.allocation_id, 'adjust', -least(x.available, -p_units - x.before), v_op, v_actor.employee_id
    from (select av.allocation_id, av.available,
                 sum(av.available) over (order by av.valid_to desc, av.valid_from desc, av.allocation_id) - av.available as before
          from hrms.allocation_availability(array[v_acc]) av where av.available > 0) x
    where x.before < -p_units;
  end if;
  perform hrms.audit(v_org.id, v_actor.employee_id, 'leave.balance_adjusted', 'employee', p_employee_id,
    jsonb_build_object('leave_type_id', p_leave_type_id, 'leave_year', p_leave_year, 'units', p_units,
                       'reason', v_reason), 'business', p_employee_id);
  return hrms.ok(jsonb_build_object('employee_id', p_employee_id, 'units', p_units));
end;
$$;

-- Medical leave: a certificate always, no limit of days in a row (12 at once is
-- allowed), and time to apply after an illness.
create or replace function hrms.medical_needs_certificate() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.requires_attachment := true;
  new.max_consecutive_days := null;
  return new;
end;
$$;
drop trigger leave_types_medical_certificate on hrms.leave_types;
create trigger leave_types_medical_certificate before insert or update on hrms.leave_types
  for each row when (new.attachment_class = 'medical')
  execute function hrms.medical_needs_certificate();
update hrms.leave_types set backdate_days = greatest(backdate_days, 30) where attachment_class = 'medical';

-- Machine and outdoor days count too, not only phone punches. Half an hour of
-- overlap is allowed there: people leave a little after the half day begins.
create or replace function hrms.leave_attendance_conflicts(p_employee uuid, p_days jsonb) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from jsonb_to_recordset(p_days) as d(day date, slot text, start_at timestamptz, end_at timestamptz,
                                       split_at timestamptz)
  where exists (
    select 1 from hrms.attendance_sessions s
    where s.employee_id = p_employee and s.shift_date = d.day and s.effective_in_at is not null
      and hrms.overlap_seconds(
            s.effective_in_at, coalesce(s.effective_out_at, greatest(now(), s.effective_in_at)),
            case when d.slot = 'PM' then d.split_at else d.start_at end,
            case when d.slot = 'AM' then d.split_at else d.end_at end) > 0)
  or exists (
    select 1 from hrms.device_attendance_days v
    where v.employee_id = p_employee and v.local_date = d.day and coalesce(v.corrected_in_at, v.first_in_at) is not null
      and hrms.overlap_seconds(
            coalesce(v.corrected_in_at, v.first_in_at),
            coalesce(v.out_at, greatest(now(), coalesce(v.corrected_in_at, v.first_in_at))),
            case when d.slot = 'PM' then d.split_at else d.start_at end,
            case when d.slot = 'AM' then d.split_at else d.end_at end) > 1800);
$$;

do $$
declare v_org uuid;
begin
  for v_org in select id from hrms.organizations loop
    perform hrms.ensure_leave_rules(v_org);
  end loop;
end;
$$;

-- ------------------------------------------------------- shift grace period

-- Shifts still on the old 30-minute default get 15 minutes from tomorrow; a
-- grace someone chose stays. Past days keep the grace they had.
alter table hrms.shift_versions alter column grace_seconds set default 900;
do $$
declare
  v record;
  v_ids uuid[];
begin
  for v in
    select sv.*, hrms.org_today(sv.org_id) as today
    from hrms.shift_versions sv
    where sv.state = 'published' and sv.grace_seconds = 1800
      and (sv.effective_from > hrms.org_today(sv.org_id)
           or sv.id = (select c.id from hrms.shift_versions c where c.shift_id = sv.shift_id and c.state = 'published'
                       and c.effective_from <= hrms.org_today(sv.org_id)
                       order by c.effective_from desc, c.version_no desc limit 1))
    order by sv.shift_id, sv.effective_from
  loop
    continue when v.effective_from <= v.today and exists (select 1 from hrms.shift_versions c where c.shift_id = v.shift_id
      and c.state = 'published' and c.effective_from = v.today + 1);
    insert into hrms.shift_versions (org_id, shift_id, version_no, effective_from, start_local, end_local, weekly_mask,
      grace_seconds, lunch_start_local, lunch_end_local, lunch_paid, early_entry_seconds, early_credit,
      checkout_extension_enabled, checkout_extension_seconds, state, published_at)
    values (v.org_id, v.shift_id, (select max(version_no) + 1 from hrms.shift_versions where shift_id = v.shift_id),
      greatest(v.effective_from, v.today + 1), v.start_local, v.end_local, v.weekly_mask,
      900, v.lunch_start_local, v.lunch_end_local, v.lunch_paid, v.early_entry_seconds, v.early_credit,
      v.checkout_extension_enabled, v.checkout_extension_seconds, 'published', now());
    select coalesce(array_agg(distinct a.employee_id), '{}') into v_ids from hrms.shift_assignments a
    where a.shift_id = v.shift_id and (a.effective_to is null or a.effective_to > v.today);
    perform hrms.refresh_future_instances(v.org_id, v_ids, v.today + 1, v.today + 60);
  end loop;
  update hrms.shift_versions set grace_seconds = 900 where state = 'draft' and grace_seconds = 1800;
end;
$$;

select hrms.apply_api_grants();
