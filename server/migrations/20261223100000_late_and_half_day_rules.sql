-- Late and half-day rules of the company, from the month this goes live:
--
--   Late          the first 15 minutes are free, counted in whole minutes: for a
--                 10:00 start 10:15 is on time and 10:16 is late.
--   Later start   a shift may name another shift a person can move to on a day
--                 they come late: 9-6 staff in by 10:15 work 10-7 and are not
--                 late. Leaving before 7 keeps the 9:00 start, so the day is late.
--   4 lates       every 4 late days in a month cut half a day.
--   Half day      half a day's salary is cut: half-day leave, a half day marked by
--                 HR, or working only one half of the shift. Medical leave is paid.
--
-- Earlier months keep the rules they had. Functions marked "from" are their
-- latest versions with these rules added.

alter table hrms.organizations
  add column late_half_rules_from date not null default '2000-01-01';
update hrms.organizations set late_half_rules_from = date_trunc('month', hrms.org_today(id))::date;

alter table hrms.pay_rules drop constraint pay_rules_late_rule_check;
alter table hrms.pay_rules add constraint pay_rules_late_rule_check
  check (late_rule in ('time', 'four_lates', 'four_lates_half', 'none'));
insert into hrms.pay_rules (org_id, from_month, late_rule)
select id, late_half_rules_from, 'four_lates_half' from hrms.organizations
on conflict (org_id, from_month) do update set late_rule = excluded.late_rule, updated_at = now();

-- ------------------------------------------------------------------- shifts

alter table hrms.shift_versions add column later_shift_id uuid,
  add constraint shift_versions_later_shift foreign key (org_id, later_shift_id) references hrms.shifts(org_id, id),
  add constraint shift_versions_later_other check (later_shift_id is distinct from shift_id);

-- The three shifts the company works, where they are missing, and the later
-- start of the 9:00 shift.
-- Published versions are locked against edits; the update below only fills the
-- new column. (Outside the loop: a table that is being read cannot be altered.)
alter table hrms.shift_versions disable trigger shift_versions_guard;
do $$
declare
  v_org record;
  v_s record;
  v_id uuid;
  v_ten uuid;
  v_mask smallint;
begin
  for v_org in select o.id, hrms.org_today(o.id) as today from hrms.organizations o
               where exists (select 1 from hrms.shift_versions v where v.org_id = o.id and v.state = 'published') loop
    select v.weekly_mask into v_mask from hrms.shift_versions v
    left join hrms.shift_assignments a on a.shift_id = v.shift_id and a.effective_to is null
    where v.org_id = v_org.id and v.state = 'published'
    group by v.id order by count(a.id) desc, v.effective_from desc limit 1;
    for v_s in select * from (values (1, '10 AM to 7 PM', time '10:00', time '19:00'),
                                     (2, '9 AM to 6 PM', time '09:00', time '18:00'),
                                     (3, '10:45 AM to 7:45 PM', time '10:45', time '19:45')) t(n, name, s, e) order by n loop
      select c.shift_id into v_id from (
        select distinct on (v.shift_id) v.shift_id, v.start_local, v.end_local
        from hrms.shift_versions v join hrms.shifts sh on sh.id = v.shift_id and sh.active
        where v.org_id = v_org.id and v.state = 'published'
        order by v.shift_id, v.effective_from desc, v.version_no desc) c
      where c.start_local = v_s.s and c.end_local = v_s.e
      order by (select count(*) from hrms.shift_assignments a where a.shift_id = c.shift_id and a.effective_to is null) desc
      limit 1;
      if v_id is null then
        insert into hrms.shifts (org_id, name) values (v_org.id, v_s.name) on conflict (org_id, name) do nothing returning id into v_id;
        if v_id is not null then
          insert into hrms.shift_versions (org_id, shift_id, version_no, effective_from, start_local, end_local, weekly_mask,
            grace_seconds, state, published_at)
          values (v_org.id, v_id, 1, v_org.today, v_s.s, v_s.e, v_mask, 900, 'published', now());
        end if;
      end if;
      if v_s.n = 1 then v_ten := v_id; end if;
    end loop;
    if v_ten is not null then
      update hrms.shift_versions set later_shift_id = v_ten
      where org_id = v_org.id and start_local = '09:00' and end_local = '18:00' and shift_id <> v_ten;
    end if;
  end loop;
end;
$$;
alter table hrms.shift_versions enable trigger shift_versions_guard;

-- The hours of the later shift when this day moves to it, else no row: in after
-- the grace of the own shift but inside the grace of the later one, and still
-- there (or gone) at the later end.
create or replace function hrms.later_shift_hours(
  p_version uuid, p_day date, p_tz text, p_start timestamptz, p_grace integer, p_in timestamptz, p_out timestamptz
) returns table (start_at timestamptz, end_at timestamptz, split_at timestamptz, grace_seconds integer, expected_seconds integer)
language sql stable security definer set search_path = '' as $$
  select t.s, t.e, t.s + (t.e - t.s) / 2, l.grace_seconds, extract(epoch from (t.e - t.s))::integer
  from hrms.shift_versions own
  join lateral (
    select v.* from hrms.shift_versions v
    where v.shift_id = own.later_shift_id and v.state = 'published' and v.effective_from <= greatest(p_day, own.effective_from)
    order by v.effective_from desc, v.version_no desc limit 1
  ) l on true
  cross join lateral (select (p_day + l.start_local) at time zone p_tz as s, (p_day + l.end_local) at time zone p_tz as e) t
  where own.id = p_version and not l.crosses_midnight and t.s > p_start
    and date_trunc('minute', p_in) > p_start + make_interval(secs => p_grace)
    and date_trunc('minute', p_in) <= t.s + make_interval(secs => l.grace_seconds)
    and (p_out is null or p_out >= t.e);
$$;

-- Late is counted in whole minutes: 10:15:59 is still 10:15.
drop function hrms.calc_day(boolean, timestamptz, timestamptz, timestamptz, integer, integer, integer, boolean, integer,
  timestamptz, timestamptz, integer);
-- from 20260929100100_scheduling.sql
create or replace function hrms.calc_day(
  p_is_required boolean,
  p_start timestamptz,
  p_end timestamptz,
  p_split timestamptz,
  p_expected_seconds integer,
  p_leave_slots integer,
  p_grace_seconds integer,
  p_early_credit boolean,
  p_extension_seconds integer,
  p_in timestamptz,
  p_out timestamptz,
  p_unpaid_seconds integer default 0,
  p_whole_minutes boolean default true
) returns hrms.day_calc
language plpgsql
immutable
set search_path = ''
as $$
declare
  r hrms.day_calc;
  v_credit_start timestamptz;
  v_credit_end timestamptz;
  v_leave_start timestamptz;
  v_leave_end timestamptz;
begin
  r.presence_seconds := case when p_in is not null and p_out is not null and p_out > p_in
                             then extract(epoch from (p_out - p_in))::integer else 0 end;
  r.is_late := false; r.late_seconds := 0;
  r.is_early_departure := false; r.early_seconds := 0;
  r.leave_conflict_seconds := 0;

  if not p_is_required or p_leave_slots = 3 then
    r.required_seconds := 0;
    r.credited_seconds := 0;
    r.shortfall_seconds := 0;
    r.extra_seconds := 0;
    if p_leave_slots = 3 then
      r.leave_conflict_seconds := r.presence_seconds;
    end if;
    return r;
  end if;

  if p_leave_slots = 1 then          -- AM leave: work the PM half
    r.required_start := p_split; r.required_end := p_end;
    v_leave_start := p_start; v_leave_end := p_split;
  elsif p_leave_slots = 2 then       -- PM leave: work the AM half
    r.required_start := p_start; r.required_end := p_split;
    v_leave_start := p_split; v_leave_end := p_end;
  else
    r.required_start := p_start; r.required_end := p_end;
  end if;

  if p_leave_slots in (1, 2) then
    r.required_seconds := p_expected_seconds / 2;
    v_credit_start := r.required_start;
    v_credit_end := r.required_end;
  else
    r.required_seconds := p_expected_seconds;
    v_credit_start := case when p_early_credit and p_in is not null and p_in < p_start then p_in else p_start end;
    v_credit_end := p_end + make_interval(secs => p_extension_seconds);
  end if;

  if p_in is not null and p_out is not null and p_out > p_in then
    r.credited_seconds := greatest(0,
      hrms.overlap_seconds(p_in, p_out, v_credit_start, v_credit_end) - coalesce(p_unpaid_seconds, 0));
    if v_leave_start is not null then
      r.leave_conflict_seconds := hrms.overlap_seconds(p_in, p_out, v_leave_start, v_leave_end);
    end if;
  else
    r.credited_seconds := 0;
  end if;

  if p_in is not null and (case when p_whole_minutes then date_trunc('minute', p_in) else p_in end)
                          > r.required_start + make_interval(secs => p_grace_seconds) then
    r.is_late := true;
    r.late_seconds := extract(epoch from (p_in - r.required_start))::integer;
  end if;
  if p_out is not null and p_out < r.required_end then
    r.is_early_departure := true;
    r.early_seconds := extract(epoch from (r.required_end - p_out))::integer;
  end if;

  r.shortfall_seconds := greatest(0, r.required_seconds - r.credited_seconds);
  r.extra_seconds := greatest(0, r.credited_seconds - r.required_seconds);
  return r;
end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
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
           coalesce(sl.slots, 0) as leave_slots,
           w.shift_date >= o.late_half_rules_from as new_rules
    from hrms.work_schedule_instances w
    join hrms.organizations o on o.id = w.org_id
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
  select e.employee_id, e.shift_date, e.id, e.kind, e.is_required, e.timezone, coalesce(l.start_at, e.start_at), coalesce(l.end_at, e.end_at),
         coalesce(l.split_at, e.half_split_at), e.lunch_start_at, e.lunch_end_at, e.lunch_paid,
         coalesce(l.grace_seconds, e.grace_seconds), coalesce(l.expected_seconds, e.expected_seconds),
         e.start_at - make_interval(secs => e.early_entry_seconds),
         coalesce(l.end_at, e.end_at) + make_interval(secs => e.checkout_extension_seconds),
         e.office_id,
         e.s_id, e.e_state, e.e_in, e.e_out, e.e_source, e.e_rev,
         e.leave_slots,
         hrms.day_status(e.kind, e.is_required, e.start_at,
                         coalesce(l.end_at, e.end_at) + make_interval(secs => e.checkout_extension_seconds),
                         e.e_state, e.leave_slots, p_now),
         hrms.calc_day(e.is_required, coalesce(l.start_at, e.start_at), coalesce(l.end_at, e.end_at),
                       coalesce(l.split_at, e.half_split_at), coalesce(l.expected_seconds, e.expected_seconds),
                       e.leave_slots, coalesce(l.grace_seconds, e.grace_seconds), e.early_credit, e.checkout_extension_seconds,
                       e.c_in, e.c_out, 0, e.new_rules)
  from eff e
  -- Looked up only for the few days that began after the grace.
  left join lateral (
    select h.* from hrms.later_shift_hours(e.shift_version_id, e.shift_date, e.timezone, e.start_at, e.grace_seconds,
                                           e.c_in, e.c_out) h
    where e.new_rules and e.is_required and e.leave_slots = 0 and e.c_in is not null
      and coalesce(e.e_source, '') not in ('outside', 'wfh')
      and date_trunc('minute', e.c_in) > e.start_at + make_interval(secs => e.grace_seconds)
  ) l on true;
$$;

-- Only one half of the shift was worked: in after the middle, or out before it.
-- Outside work, work from home and a late arrival HR approved do not count.
create or replace function hrms.missed_half(r hrms.attendance_row) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when not coalesce(r.is_required, false) or coalesce(r.leave_slots, 0) <> 0 or r.effective_in_at is null
      or r.status not in ('present', 'in_progress', 'needs_correction')
      or coalesce(r.effective_source, '') in ('outside', 'wfh') then false
    when r.effective_in_at >= r.split_at or (r.status = 'present' and r.effective_out_at <= r.split_at) then
      exists (select 1 from hrms.employees e join hrms.organizations o on o.id = e.org_id
              where e.id = r.employee_id and r.shift_date >= o.late_half_rules_from)
      and (r.effective_in_at < r.split_at or not exists (
        select 1 from hrms.late_excuses x where x.employee_id = r.employee_id and x.shift_date = r.shift_date
          and x.revoked_at is null))
    else false end;
$$;

-- A late day that counts: worked, not approved by HR, and not already a half day.
create or replace function hrms.counts_as_late(r hrms.attendance_row) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when (r.calc).is_late and r.status in ('present', 'in_progress', 'needs_correction') then
    not hrms.missed_half(r) and not exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                                            and x.shift_date = r.shift_date and x.revoked_at is null)
    else false end;
$$;

-- After a late punch: the 3rd late of a month warns, every 4th says what is cut.
create or replace function hrms.notify_late_count(p_org uuid, p_employee uuid, p_day date, p_lates integer, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_rule text := hrms.late_rule(p_org, p_day);
  v_half boolean := v_rule = 'four_lates_half';
begin
  if v_rule not in ('four_lates', 'four_lates_half') or coalesce(p_lates, 0) = 0 then return; end if;
  if p_lates % 4 = 0 then
    perform hrms.notify(p_org, p_employee, 'attendance.late_penalty', 'Late ' || p_lates || ' times this month',
      'Every 4 late days cut ' || case when v_half then 'half a day' else '1 day' end || ' of salary. This month: '
        || case when v_half then trim_scale((p_lates / 4) * 0.5) else p_lates / 4 end || ' day(s). '
        || 'If you had a reason, send a late arrival request.', '/attendance', null, md5(p_key || ':late_penalty')::uuid);
  elsif p_lates % 4 = 3 then
    perform hrms.notify(p_org, p_employee, 'attendance.late_warning', 'Late ' || p_lates || ' times this month',
      'One more late day this month cuts ' || case when v_half then 'half a day' else '1 day' end || ' of salary. '
        || 'If you had a reason, send a late arrival request.', '/attendance', null, md5(p_key || ':late_warning')::uuid);
  end if;
end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
create or replace function hrms.late_rule(p_org uuid, p_day date) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select r.late_rule from hrms.pay_rules r
                   where r.org_id = p_org and r.from_month <= p_day
                   order by r.from_month desc limit 1), 'four_lates_half');
$$;

-- from 20261222150000_leave_and_pay_rules.sql
create or replace function public.save_pay_rules(p_late_rule text, p_from_month date default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', coalesce(p_from_month, hrms.org_today(v_actor.org_id)))::date;
  v_before text := hrms.late_rule(v_actor.org_id, v_month);
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_late_rule is null or p_late_rule not in ('time', 'four_lates', 'four_lates_half', 'none') then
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

-- from 20261222150000_leave_and_pay_rules.sql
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
    select r.employee_id, r.status, (r.calc).is_late as is_late, r.leave_slots, x.half_missed, x.marked_half, r.effective_source,
           coalesce((r.calc).presence_seconds, 0) as presence_seconds,
           r.is_required, r.shift_date, coalesce((r.calc).late_seconds, 0) as late_seconds,
           greatest(1, extract(epoch from (r.end_at - r.start_at))) as shift_seconds,
           -- Permission inside the hours this person had to work that day.
           -- A day already cut by half is not cut for the hours away as well.
           case when r.status in ('present', 'in_progress', 'needs_correction') and not x.half_missed then coalesce((
             select sum(hrms.overlap_seconds(p.from_at, p.to_at, (r.calc).required_start, (r.calc).required_end))
             from hrms.permissions p where p.employee_id = r.employee_id and p.work_date = r.shift_date), 0)
             else 0 end as permission_seconds,
           exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                   and x.shift_date = r.shift_date and x.revoked_at is null) as excused
    from bounds b, hrms.attendance_rows(p_org, p_employee_ids, b.m_from, b.upto, p_now) r
    join hrms.employees em on em.id = r.employee_id
    join hrms.organizations o on o.id = p_org
    cross join lateral (select hrms.missed_half(r) as half_missed,
      r.is_required and r.shift_date >= o.late_half_rules_from and exists (
        select 1 from hrms.half_day_marks m where m.employee_id = r.employee_id and m.work_date = r.shift_date
          and m.revoked_at is null) as marked_half) x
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
           count(*) filter (where half_missed or marked_half) as half_days,
           count(*) filter (where is_late and not excused and not half_missed
                              and status in ('present', 'in_progress', 'needs_correction')) as late_days,
           count(*) filter (where is_late and excused
                              and status in ('present', 'in_progress', 'needs_correction')) as excused_late_days,
           coalesce(sum(late_seconds / shift_seconds) filter (where is_late and not excused and not half_missed
                              and status in ('present', 'in_progress', 'needs_correction')), 0) as late_time_days,
           coalesce(sum(late_seconds) filter (where is_late and not excused and not half_missed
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
           coalesce(a.half_days, 0) as half_days,
           coalesce(a.half_days, 0) * 0.5 as half_day_cut_days,
           hrms.late_rule(p_org, b.m_from) as late_rule,
           coalesce(a.late_seconds, 0)::bigint as late_seconds,
           case hrms.late_rule(p_org, b.m_from)
             when 'four_lates' then (coalesce(a.late_days, 0) / 4)::numeric
             when 'four_lates_half' then (coalesce(a.late_days, 0) / 4) * 0.5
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
           p.late_penalty_days + p.half_day_cut_days + p.permission_days + p.unpaid_with_days + p.unpaid_without_days as cut_days,
           case when p.monthly_salary is not null then round(p.monthly_salary / p.days_in_month
             * (p.late_penalty_days + p.half_day_cut_days + p.permission_days + p.unpaid_with_days + p.unpaid_without_days), 2) end as deduction
    from per p
  )
  select m.employee_id, jsonb_build_object(
    'month', m.m_from, 'counted_to', m.upto, 'days_in_month', m.days_in_month,
    'present_days', m.present_days,
    'worked_days', m.worked_days, 'worked_seconds', m.worked_seconds, 'workdays_so_far', m.workdays_so_far,
    'late_days', m.late_days, 'excused_late_days', m.excused_late_days,
    'late_penalty_days', m.late_penalty_days,
    -- Half days marked by HR and days with only one half worked, beside half-day leave.
    'half_days', m.half_days, 'half_day_cut_days', m.half_day_cut_days,
    'late_rule', m.late_rule, 'late_seconds', m.late_seconds,
    'lates_until_next_cut', case when m.late_rule in ('four_lates', 'four_lates_half') then 4 - (m.late_days % 4) end,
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

-- from 20261222150000_leave_and_pay_rules.sql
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
    -- Only one half was worked, so half the day is not paid.
    'missed_half', hrms.missed_half(r),
    -- In late, so this day runs on the later shift (9-6 staff on 10-7).
    'later_start', exists (select 1 from hrms.work_schedule_instances w where w.id = r.instance_id and w.start_at < r.start_at),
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
create or replace function hrms.attendance_totals(p_rows jsonb) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'required_seconds', coalesce(sum((r ->> 'required_seconds')::integer)
                                   filter (where r ->> 'status' in ('present', 'absent', 'leave')), 0),
    'credited_seconds', coalesce(sum((r ->> 'credited_seconds')::integer)
                                   filter (where r ->> 'status' = 'present'), 0),
    'shortfall_seconds', coalesce(sum((r ->> 'shortfall_seconds')::integer)
                                    filter (where r ->> 'status' in ('present', 'absent')), 0),
    'extra_seconds', coalesce(sum((r ->> 'extra_seconds')::integer) filter (where r ->> 'status' = 'present'), 0),
    'present_days', count(*) filter (where r ->> 'status' = 'present'),
    'absent_days', count(*) filter (where r ->> 'status' = 'absent'),
    'late_days', count(*) filter (where (r ->> 'is_late')::boolean
                                    and not coalesce((r ->> 'late_excused')::boolean, false)
                                    and not coalesce((r ->> 'missed_half')::boolean, false)
                                    and r ->> 'status' in ('present', 'in_progress', 'needs_correction')),
    'excused_late_days', count(*) filter (where (r ->> 'is_late')::boolean
                                            and coalesce((r ->> 'late_excused')::boolean, false)
                                            and r ->> 'status' in ('present', 'in_progress', 'needs_correction')),
    'leave_days', count(*) filter (where r ->> 'status' = 'leave'),
    'outside_days', count(*) filter (where r ->> 'effective_source' = 'outside'),
    'wfh_days', count(*) filter (where r ->> 'effective_source' = 'wfh'),
    'unresolved_days', count(*) filter (where r ->> 'status' in ('needs_correction', 'in_progress')),
    'is_partial', coalesce(bool_or(r ->> 'status' in ('needs_correction', 'in_progress')), false))
  from jsonb_array_elements(p_rows) r;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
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
      where hrms.counts_as_late(r)
      limit 1;
      if found then
        v_late := ' · Late by ' || hrms.fmt_minutes((v_row.calc).late_seconds);
        v_month := date_trunc('month', new.local_date)::date;
        select count(*) into v_lates
        from hrms.attendance_rows(new.org_id, array[new.employee_id], v_month, new.local_date, now()) r
        where hrms.counts_as_late(r);
      end if;
    exception when others then
      v_late := '';  -- a lateness lookup problem must never block the punch
      v_lates := null;
    end;
    perform hrms.notify(new.org_id, new.employee_id, 'attendance.device_in',
      'You punched in at ' || hrms.fmt_clock(new.first_in_at, v_tz) || v_late,
      coalesce(v_label || '. ', '') || 'Wrong time? Tap to ask for a fix. Forget to punch out later? Do it from here.',
      v_link, jsonb_build_object('date', new.local_date), md5(new.first_in_punch_id::text || ':device_in')::uuid);
    perform hrms.notify_late_count(new.org_id, new.employee_id, new.local_date, v_lates, new.first_in_punch_id::text);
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

-- from 20261222150000_leave_and_pay_rules.sql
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
  v_today_late boolean;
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
    select count(*), coalesce(bool_or(r.shift_date = v_day), false) into v_lates, v_today_late
    from hrms.attendance_rows(p_org, array[p_employee], date_trunc('month', v_day)::date, v_day, p_at) r
    where hrms.counts_as_late(r);
    -- The 4th late is said once, on the day it happens.
    if v_today_late then
      perform hrms.notify_late_count(p_org, p_employee, v_day, v_lates, p_event_id::text);
    end if;
  end if;
end;
$$;

-- from 20261114100000_web_punch.sql
create or replace function public.internal_commit_punch(
  p_auth_user_id uuid,
  p_session_id uuid,
  p_email text,
  p_operation_key uuid,
  p_payload_hash text,
  p_challenge_id uuid,
  p_action text,
  p_target_id uuid,
  p_device_id uuid,
  p_office_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy double precision,
  p_sample_at timestamptz,
  p_receipt_at timestamptz,
  p_integrity jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.resolve_actor(p_auth_user_id, p_session_id, p_email, 'business');
  v_emp hrms.employees;
  v_rec hrms.idempotency_records;
  v_ch hrms.punch_challenges;
  v_dev hrms.devices;
  v_inst hrms.work_schedule_instances;
  v_sess hrms.attendance_sessions;
  v_office hrms.offices;
  v_point extensions.geography;
  v_distance double precision;
  v_slots integer;
  v_calc hrms.day_calc;
  v_later record;
  v_required_start timestamptz;
  v_required_end timestamptz;
  v_window_open timestamptz;
  v_event_id uuid;
  v_result jsonb;
  v_hits integer;
  v_policy jsonb;
  v_net_ip inet;
  v_net_match boolean;
  v_integrity jsonb;
begin
  -- Serialise every punch for this employee.
  select * into v_emp from hrms.employees where id = v_actor.employee_id for update;

  -- 1. Committed replay first: original result, before any freshness checks.
  select * into v_rec from hrms.idempotency_records
  where actor_employee_id = v_actor.employee_id and scope = 'punch' and operation_key = p_operation_key;
  if found then
    if v_rec.request_hash <> p_payload_hash then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'IDEMPOTENCY_CONFLICT', 'This punch was already recorded with different details.', null, p_receipt_at);
    end if;
    return v_rec.result;
  end if;

  v_hits := hrms.rate_limit_hit('punch:' || v_actor.employee_id::text, interval '1 minute');
  if v_hits > 10 then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'RATE_LIMITED', 'Too many attempts. Wait a minute and try again.', null, p_receipt_at, true);
  end if;

  -- 2. Bounded verification deadline measured from trusted receipt time.
  if p_receipt_at is null or clock_timestamp() - p_receipt_at > interval '30 seconds'
     or p_receipt_at > clock_timestamp() + interval '1 second' then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'VERIFICATION_FAILED', 'Verification took too long. Please try again.', null, p_receipt_at, true);
  end if;

  if p_action not in ('IN', 'OUT') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown action');
  end if;

  -- 3. Challenge: single use, bound to actor/device/action/target, valid at receipt.
  select * into v_ch from hrms.punch_challenges
  where id = p_challenge_id for update;
  if not found or v_ch.employee_id <> v_actor.employee_id or v_ch.device_id <> p_device_id
     or v_ch.action <> p_action or v_ch.target_id <> p_target_id
     or v_ch.consumed_at is not null or v_ch.expires_at < p_receipt_at then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'VERIFICATION_FAILED', 'Verification failed. Please try again.',
      jsonb_build_object('reason', 'challenge'), p_receipt_at, true);
  end if;

  select * into v_dev from hrms.devices where id = p_device_id;
  if not found or v_dev.employee_id <> v_actor.employee_id or v_dev.revoked_at is not null then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'VERIFICATION_FAILED', 'This phone is not registered for punching.',
      jsonb_build_object('reason', 'device'), p_receipt_at);
  end if;
  if v_dev.attestation_level = 'hardware' and not v_dev.biometric_bound
     and (select require_biometric_punch from hrms.organizations where id = v_actor.org_id) then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'VERIFICATION_FAILED', 'Register this phone again with fingerprint or face unlock enabled.',
      jsonb_build_object('reason', 'biometric_required'), p_receipt_at);
  end if;
  if coalesce((p_integrity ->> 'mock_location')::boolean, false) then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'VERIFICATION_FAILED', 'Location could not be verified on this phone.',
      jsonb_build_object('reason', 'integrity'), p_receipt_at);
  end if;

  -- 4. Location sanity (malformed values are rejected at the edge as well).
  if p_latitude is null or p_longitude is null or p_accuracy is null
     or p_latitude = 'NaN'::double precision or p_longitude = 'NaN'::double precision
     or p_accuracy = 'NaN'::double precision
     or p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'LOCATION_REQUIRED', 'A valid location is required.', null, p_receipt_at);
  end if;

  -- 5. Lazy rollover of yesterday's stale open session (no fabricated OUT).
  perform hrms.rollover_stale_sessions(v_actor.employee_id, p_receipt_at);

  -- 6. Resolve the target shift / session.
  if p_action = 'IN' then
    select * into v_inst from hrms.work_schedule_instances
    where id = p_target_id and employee_id = v_actor.employee_id;
    if not found then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_SHIFT', 'No shift is scheduled for this check-in.', null, p_receipt_at);
    end if;
    if not v_inst.is_required then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_SHIFT', 'Today is not a working day for you.', jsonb_build_object('kind', v_inst.kind), p_receipt_at);
    end if;
    v_slots := hrms.approved_leave_slots(v_actor.employee_id, v_inst.shift_date);
    if v_slots = 3 then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_SHIFT', 'You are on approved leave today.', null, p_receipt_at);
    end if;
    v_required_start := case when v_slots = 1 then v_inst.half_split_at else v_inst.start_at end;
    v_required_end := case when v_slots = 2 then v_inst.half_split_at else v_inst.end_at end;
    v_window_open := v_required_start - make_interval(secs => v_inst.early_entry_seconds);
    if p_receipt_at < v_window_open or p_receipt_at >= v_required_end then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_PUNCH_SEQUENCE', 'Check-in is not open for this shift right now.',
        jsonb_build_object('opens_at', v_window_open, 'closes_at', v_required_end), p_receipt_at);
    end if;
    if exists (select 1 from hrms.attendance_sessions where schedule_instance_id = v_inst.id) then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_PUNCH_SEQUENCE', 'You have already checked in for this shift.', null, p_receipt_at);
    end if;
    if exists (select 1 from hrms.attendance_sessions where employee_id = v_actor.employee_id and state = 'open') then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_PUNCH_SEQUENCE', 'Check out of your current shift first.', null, p_receipt_at);
    end if;
  else
    select * into v_sess from hrms.attendance_sessions
    where id = p_target_id and employee_id = v_actor.employee_id for update;
    if not found or v_sess.state <> 'open' then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_PUNCH_SEQUENCE', 'There is no open check-in to close. Request a correction if needed.',
        null, p_receipt_at);
    end if;
    select * into v_inst from hrms.work_schedule_instances where id = v_sess.schedule_instance_id;
    if p_receipt_at > v_inst.end_at + make_interval(secs => v_inst.checkout_extension_seconds)
       or p_receipt_at <= v_sess.effective_in_at then
      return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
        'INVALID_PUNCH_SEQUENCE', 'The checkout window for this shift has closed. Request a correction.',
        null, p_receipt_at);
    end if;
  end if;

  -- 7. Office policy is rechecked now, not trusted from when the screen loaded.
  select o.* into v_office from hrms.offices o
  where o.id = v_inst.office_id and o.org_id = v_actor.org_id;
  if not found or not v_office.active or p_office_id is distinct from v_office.id
     or not exists (
       select 1 from hrms.office_assignments a
       where a.employee_id = v_actor.employee_id and a.office_id = v_office.id
         and daterange(a.effective_from, a.effective_to, '[)') @> v_inst.shift_date) then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'OUTSIDE_ZONE', 'You are not assigned to an active office for this shift.', null, p_receipt_at);
  end if;

  if p_accuracy <= 0 or p_accuracy > v_office.max_accuracy_m then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'LOCATION_INACCURATE', 'Location is not precise enough. Move to a spot with better signal and retry.',
      jsonb_build_object('accuracy_m', p_accuracy, 'max_m', v_office.max_accuracy_m), p_receipt_at, true);
  end if;
  if p_sample_at is null
     or p_receipt_at - p_sample_at > make_interval(secs => v_office.max_sample_age_s)
     or p_sample_at - p_receipt_at > interval '2 seconds' then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'LOCATION_STALE', 'Location reading is too old. Please retry.', null, p_receipt_at, true);
  end if;

  v_point := extensions.st_setsrid(extensions.st_makepoint(p_longitude, p_latitude), 4326)::extensions.geography;
  v_distance := extensions.st_distance(v_point, v_office.location);
  if v_distance > v_office.radius_m
     or (v_office.strict_mode and v_distance + p_accuracy > v_office.radius_m) then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'OUTSIDE_ZONE', 'You appear to be outside the office area.',
      jsonb_build_object('distance_m', round(v_distance::numeric, 1), 'radius_m', v_office.radius_m),
      p_receipt_at, true);
  end if;

  -- Office network (web): browsers cannot read Wi-Fi names, so when the
  -- office lists network ranges the request must come from one of them.
  -- The raw client IP is used only for this check and is never stored.
  v_net_ip := hrms.try_inet(p_integrity ->> 'client_ip');
  v_net_match := case when cardinality(v_office.network_cidrs) = 0 then null
                      else v_net_ip is not null and v_net_ip <<= any(v_office.network_cidrs) end;
  if v_net_match is false then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'NETWORK_REQUIRED', 'Connect to the office Wi-Fi or network and try again.',
      jsonb_build_object('reason', 'network'), p_receipt_at, true);
  end if;

  -- Office Wi-Fi names (phones only): the phone must be connected to one or
  -- see one nearby. Web devices are checked by network range above instead.
  if v_dev.platform <> 'web' and cardinality(v_office.wifi_ssids) > 0 and not exists (
       select 1 from unnest(v_office.wifi_ssids) w
       join (select p_integrity ->> 'wifi_ssid' as n
             union all
             select jsonb_array_elements_text(case when jsonb_typeof(p_integrity -> 'wifi_nearby') = 'array'
                                                    then p_integrity -> 'wifi_nearby' else '[]'::jsonb end)) seen
         on lower(btrim(w)) = lower(btrim(seen.n))) then
    return hrms.punch_reject(v_actor.org_id, v_actor.employee_id, p_operation_key, p_action,
      'WIFI_REQUIRED', 'Office Wi-Fi (' || array_to_string(v_office.wifi_ssids, ' or ')
        || ') was not found. Turn on Wi-Fi at the office and try again.',
      jsonb_build_object('wifi_ssid', p_integrity ->> 'wifi_ssid'), p_receipt_at, true);
  end if;
  v_integrity := (coalesce(p_integrity, '{}'::jsonb) - 'client_ip')
                 || jsonb_build_object('platform', v_dev.platform, 'network_match', v_net_match);

  v_policy := jsonb_build_object(
    'office_config_version', v_office.config_version, 'wifi_ssids', to_jsonb(v_office.wifi_ssids),
    'network_ranges', cardinality(v_office.network_cidrs),
    'radius_m', v_office.radius_m, 'max_accuracy_m', v_office.max_accuracy_m,
    'max_sample_age_s', v_office.max_sample_age_s, 'strict_mode', v_office.strict_mode,
    'shift_version_id', v_inst.shift_version_id, 'leave_slots', coalesce(v_slots, 0));

  -- 8. Commit event + session atomically.
  if p_action = 'IN' then
    insert into hrms.attendance_sessions (org_id, employee_id, schedule_instance_id, shift_date, state,
                                          effective_in_at, effective_source)
    values (v_actor.org_id, v_actor.employee_id, v_inst.id, v_inst.shift_date, 'open', p_receipt_at, 'gps')
    returning * into v_sess;
  end if;

  insert into hrms.attendance_events (org_id, employee_id, session_id, action, server_timestamp,
    operation_key, latitude, longitude, accuracy_m, sample_at, distance_m, office_id,
    office_config_version, device_id, integrity, policy_snapshot)
  values (v_actor.org_id, v_actor.employee_id, v_sess.id, p_action, p_receipt_at, p_operation_key,
    p_latitude, p_longitude, p_accuracy, p_sample_at, v_distance, v_office.id, v_office.config_version,
    p_device_id, hrms.redact(v_integrity), v_policy)
  returning id into v_event_id;

  if p_action = 'IN' then
    update hrms.attendance_sessions set in_event_id = v_event_id where id = v_sess.id;
  else
    update hrms.attendance_sessions
       set out_event_id = v_event_id, effective_out_at = p_receipt_at, state = 'closed',
           version = version + 1
     where id = v_sess.id;
  end if;

  update hrms.punch_challenges set consumed_at = clock_timestamp(), consumed_operation_key = p_operation_key
  where id = v_ch.id;
  update hrms.devices set last_used_at = p_receipt_at where id = v_dev.id;

  select * into v_sess from hrms.attendance_sessions where id = v_sess.id;
  -- A later start moves the day to the later shift, as in hrms.attendance_rows.
  v_slots := coalesce(v_slots, hrms.approved_leave_slots(v_actor.employee_id, v_inst.shift_date));
  if v_inst.is_required and v_slots = 0 then
    select h.* into v_later from hrms.later_shift_hours(v_inst.shift_version_id, v_inst.shift_date, v_inst.timezone,
      v_inst.start_at, v_inst.grace_seconds, v_sess.effective_in_at, v_sess.effective_out_at) h;
    if found then
      v_inst.start_at := v_later.start_at; v_inst.end_at := v_later.end_at; v_inst.half_split_at := v_later.split_at;
      v_inst.grace_seconds := v_later.grace_seconds; v_inst.expected_seconds := v_later.expected_seconds;
    end if;
  end if;
  v_calc := hrms.calc_day(v_inst.is_required, v_inst.start_at, v_inst.end_at, v_inst.half_split_at,
    v_inst.expected_seconds, coalesce(v_slots, hrms.approved_leave_slots(v_actor.employee_id, v_inst.shift_date)),
    v_inst.grace_seconds, v_inst.early_credit, v_inst.checkout_extension_seconds,
    v_sess.effective_in_at, v_sess.effective_out_at);

  v_result := jsonb_build_object(
    'ok', true,
    'data', jsonb_build_object(
      'operation_key', p_operation_key,
      'action', p_action,
      'event_id', v_event_id,
      'server_time', p_receipt_at,
      'distance_m', round(v_distance::numeric, 1),
      'session', hrms.session_view(v_sess.id),
      'is_late', v_calc.is_late,
      'late_seconds', v_calc.late_seconds,
      'is_early_departure', v_calc.is_early_departure,
      'credited_seconds', v_calc.credited_seconds,
      'required_seconds', v_calc.required_seconds
    ),
    'request_id', hrms.request_id()
  );

  insert into hrms.idempotency_records (actor_employee_id, scope, operation_key, org_id, request_hash, result)
  values (v_actor.employee_id, 'punch', p_operation_key, v_actor.org_id, p_payload_hash, v_result);

  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'attendance.punch_' || lower(p_action),
    'attendance_session', v_sess.id,
    jsonb_build_object('event_id', v_event_id, 'distance_m', round(v_distance::numeric, 1),
                       'accuracy_m', p_accuracy, 'integrity_level', p_integrity ->> 'level'),
    'business', v_actor.employee_id);

  perform hrms.notify_punch(v_actor.org_id, v_actor.employee_id, v_event_id, p_action, p_receipt_at,
    v_inst.timezone, v_calc.is_late, v_calc.late_seconds, v_calc.is_early_departure, v_calc.early_seconds);
  return v_result;
end;
$$;

-- ------------------------------------------------------------ shift set-up

-- from 20260929100600_admin_config.sql
create or replace function public.list_shifts() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
begin
  if not (hrms.can_master_data(v_actor) or hrms.can_draft_policy(v_actor)) then
    perform hrms.raise_error('ACCESS_DENIED');
  end if;
  return hrms.ok((select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'active', s.active,
      'versions', (select coalesce(jsonb_agg(jsonb_build_object(
          'id', v.id, 'version_no', v.version_no, 'effective_from', v.effective_from, 'state', v.state,
          'start_local', v.start_local, 'end_local', v.end_local, 'crosses_midnight', v.crosses_midnight,
          'weekly_mask', v.weekly_mask, 'grace_seconds', v.grace_seconds,
          'lunch_start_local', v.lunch_start_local, 'lunch_end_local', v.lunch_end_local, 'lunch_paid', v.lunch_paid,
          'early_entry_seconds', v.early_entry_seconds, 'early_credit', v.early_credit,
          'checkout_extension_enabled', v.checkout_extension_enabled,
          'checkout_extension_seconds', v.checkout_extension_seconds,
          'expected_seconds', hrms.shift_length_seconds(v.start_local, v.end_local)
             - case when v.lunch_paid or v.lunch_start_local is null then 0
                    else hrms.shift_offset_seconds(v.lunch_start_local, v.lunch_end_local) end,
          'later_shift', (select jsonb_build_object('id', l.id, 'name', l.name) from hrms.shifts l where l.id = v.later_shift_id),
          'published_at', v.published_at) order by v.version_no desc), '[]'::jsonb)
        from hrms.shift_versions v where v.shift_id = s.id),
      'assigned_count', (select count(*) from hrms.shift_assignments a join hrms.employees e on e.id = a.employee_id
                         where a.shift_id = s.id and e.status = 'active'
                           and daterange(a.effective_from, a.effective_to, '[)') @> hrms.org_today(s.org_id)))
      order by s.name), '[]'::jsonb)
    from hrms.shifts s where s.org_id = v_actor.org_id));
end;
$$;

drop function public.save_shift_draft(uuid, text, date, time, time, integer, integer, time, time, integer, boolean, boolean, integer);
-- from 20260929100600_admin_config.sql
create or replace function public.save_shift_draft(
  p_shift_id uuid, p_name text, p_effective_from date, p_start_local time, p_end_local time, p_weekly_mask integer,
  p_grace_seconds integer, p_lunch_start_local time, p_lunch_end_local time, p_early_entry_seconds integer,
  p_early_credit boolean, p_checkout_extension_enabled boolean, p_checkout_extension_seconds integer,
  p_later_shift_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_shift hrms.shifts;
  v_ver hrms.shift_versions;
  v_errors jsonb;
begin
  if not (hrms.is_admin(v_actor) or hrms.can_draft_policy(v_actor)) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  v_errors := hrms.validate_shift(p_start_local, p_end_local, p_lunch_start_local, p_lunch_end_local);
  if p_effective_from is null then v_errors := v_errors || '{"effective_from":"Required"}'; end if;
  if coalesce(p_weekly_mask, 0) not between 1 and 127 then v_errors := v_errors || '{"weekly_mask":"Pick working days"}'; end if;
  if coalesce(p_grace_seconds, 0) not between 0 and 14400 then v_errors := v_errors || '{"grace_seconds":"0–240 min"}'; end if;
  if coalesce(p_checkout_extension_seconds, 0) not between 0 and 43200 then
    v_errors := v_errors || '{"checkout_extension_seconds":"0–720 min"}';
  end if;
  if p_later_shift_id is not null and (p_later_shift_id = p_shift_id or not exists (
       select 1 from hrms.shifts where id = p_later_shift_id and org_id = v_actor.org_id and active)) then
    v_errors := v_errors || '{"later_shift_id":"Choose another shift"}';
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the shift.', v_errors);
  end if;
  if p_shift_id is null then
    begin
      insert into hrms.shifts (org_id, name) values (v_actor.org_id, hrms.clean_text(p_name, 80)) returning * into v_shift;
    exception when unique_violation then
      perform hrms.raise_error('VALIDATION_FAILED', 'A shift with this name exists.', '{"name":"Already exists"}'::jsonb);
    end;
  else
    select * into v_shift from hrms.shifts where id = p_shift_id and org_id = v_actor.org_id for update;
    if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  end if;
  -- One open draft per shift: replace it.
  delete from hrms.shift_versions where shift_id = v_shift.id and state = 'draft';
  insert into hrms.shift_versions (org_id, shift_id, version_no, effective_from, start_local, end_local, weekly_mask,
    grace_seconds, lunch_start_local, lunch_end_local, lunch_paid, early_entry_seconds, early_credit,
    checkout_extension_enabled, checkout_extension_seconds, state, created_by, later_shift_id)
  values (v_actor.org_id, v_shift.id,
    coalesce((select max(version_no) from hrms.shift_versions where shift_id = v_shift.id), 0) + 1,
    p_effective_from, p_start_local, p_end_local, p_weekly_mask, coalesce(p_grace_seconds, 1800),
    p_lunch_start_local, p_lunch_end_local, true, coalesce(p_early_entry_seconds, 1800), coalesce(p_early_credit, false),
    coalesce(p_checkout_extension_enabled, true), coalesce(p_checkout_extension_seconds, 7200), 'draft',
    v_actor.employee_id, p_later_shift_id)
  returning * into v_ver;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'shift.draft_saved', 'shift_version', v_ver.id,
    jsonb_build_object('shift_id', v_shift.id, 'effective_from', p_effective_from));
  return hrms.ok(jsonb_build_object('shift_id', v_shift.id, 'version_id', v_ver.id, 'version_no', v_ver.version_no));
end;
$$;

-- --------------------------------------------------------------- half-day leave

-- A half day is unpaid: it is asked for as unpaid leave and uses no paid leave.
-- Days already asked for or approved stay as they are.
update hrms.leave_types set half_day_allowed = (category <> 'paid') where code <> 'COMP_OFF';

-- from 20261117120000_initial_leave_types.sql
create or replace function hrms.seed_initial_leave_types(p_org_id uuid) returns void
language sql
security definer
set search_path = ''
as $$
  insert into hrms.leave_types (org_id, code, name, paid, half_day_allowed,
                                requires_attachment, attachment_class, backdate_days)
  select p_org_id, t.code, t.name, t.paid, t.code <> 'PL',
         t.requires_attachment, t.attachment_class, t.backdate_days
  from (values
    ('PL', 'Paid leave', true, false, 'general', 7),
    ('ML', 'Medical leave', true, true, 'medical', 14),
    ('UL', 'Unpaid leave', false, false, 'general', 7)
  ) as t(code, name, paid, requires_attachment, attachment_class, backdate_days)
  where not exists (select 1 from hrms.leave_types lt where lt.org_id = p_org_id)
  on conflict (org_id, code) do nothing;
$$;

revoke all on function hrms.seed_initial_leave_types(uuid) from public, anon, authenticated;
select hrms.apply_api_grants();
