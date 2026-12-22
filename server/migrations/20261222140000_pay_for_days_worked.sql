-- Pay from days worked, for one person and for everyone, and deleting a payslip.
--
--   pay for a month = monthly salary / days in the month x paid days
--   paid days       = days employed so far - days cut
--   days cut        = absent + unpaid leave + 1 for every 4 late days
--
-- Weekly offs, holidays and paid or medical leave are paid. earned_so_far
-- counts the days up to today; estimated_pay assumes the rest of the month is
-- worked. Someone who joined or left inside the month is paid from or to that
-- day (before, they were shown the whole month).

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
           r.is_required, r.shift_date,
           exists (select 1 from hrms.late_excuses x where x.employee_id = r.employee_id
                   and x.shift_date = r.shift_date and x.revoked_at is null) as excused
    from bounds b, hrms.attendance_rows(p_org, p_employee_ids, b.m_from, b.upto, p_now) r
    where b.upto >= b.m_from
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
           coalesce(a.late_days, 0) / 4 as late_penalty_days,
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
           p.late_penalty_days + p.unpaid_with_days + p.unpaid_without_days as cut_days,
           case when p.monthly_salary is not null then round(p.monthly_salary / p.days_in_month
             * (p.late_penalty_days + p.unpaid_with_days + p.unpaid_without_days), 2) end as deduction
    from per p
  )
  select m.employee_id, jsonb_build_object(
    'month', m.m_from, 'counted_to', m.upto, 'days_in_month', m.days_in_month,
    'present_days', m.present_days,
    'worked_days', m.worked_days, 'worked_seconds', m.worked_seconds, 'workdays_so_far', m.workdays_so_far,
    'late_days', m.late_days, 'excused_late_days', m.excused_late_days,
    'late_penalty_days', m.late_penalty_days,
    'lates_until_next_cut', 4 - (m.late_days % 4),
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
      then round(m.monthly_salary * greatest(0, m.counted_days - m.cut_days) / m.days_in_month, 2) end,
    'estimated_pay', case when m.monthly_salary is not null
      then round(m.monthly_salary * greatest(0, m.employed_days - m.cut_days) / m.days_in_month, 2) end)
  from money m;
$$;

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
                           - 'earned_so_far';
  end if;
  return hrms.ok(v_summary || jsonb_build_object('employee', (
    select jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name,
                              'position_label', e.position_label, 'designation', e.designation)
    from hrms.employees e where e.id = v_emp)));
end;
$$;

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

create or replace function public.list_payslip_uploads(
  p_employee_id uuid default null, p_salary_month date default null, p_limit integer default 25,
  p_offset integer default 0
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_rows jsonb;
  v_total integer;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select count(*) into v_total
  from hrms.payslips p
  where p.org_id = v_actor.org_id and (p_employee_id is null or p.employee_id = p_employee_id)
    and (p_salary_month is null or p.salary_month = date_trunc('month', p_salary_month)::date)
    -- A deleted payslip leaves the list; its history stays in the activity log.
    and exists (select 1 from hrms.file_versions v where v.file_record_id = p.file_record_id and v.state <> 'deleted');
  select coalesce(jsonb_agg(x.j order by x.salary_month desc, x.code), '[]'::jsonb) into v_rows
  from (
    select p.salary_month, e.employee_code as code, jsonb_build_object(
      'payslip_id', p.id, 'salary_month', p.salary_month, 'version', p.version,
      'employee', jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name),
      'published_at', p.published_at, 'net_amount', p.net_amount, 'current_file_version_id', p.current_file_version_id,
      'versions', (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', v.id, 'version_no', v.version_no, 'state', v.state, 'size_bytes', v.size_bytes,
                     'filename', v.original_filename, 'created_at', v.created_at, 'published_at', v.published_at,
                     'validation_error', v.validation_error, 'replace_reason', v.replace_reason)
                     order by v.version_no desc), '[]'::jsonb)
                   from hrms.file_versions v where v.file_record_id = p.file_record_id)) as j
    from hrms.payslips p
    join hrms.employees e on e.id = p.employee_id
    where p.org_id = v_actor.org_id and (p_employee_id is null or p.employee_id = p_employee_id)
      and (p_salary_month is null or p.salary_month = date_trunc('month', p_salary_month)::date)
      -- A deleted payslip leaves the list; its history stays in the activity log.
      and exists (select 1 from hrms.file_versions v where v.file_record_id = p.file_record_id and v.state <> 'deleted')
    order by p.salary_month desc, e.employee_code
    limit v_limit offset v_offset
  ) x;
  return hrms.ok(jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset));
end;
$$;

-- Deletes a month's payslip: every stored version is removed from storage and
-- the month goes back to "not published". The row, who did it and why stay.
create or replace function public.remove_payslip(p_payslip_id uuid, p_reason text, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_slip hrms.payslips;
  v_reason text := hrms.clean_text(p_reason, 300);
  v_bytes bigint;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_slip from hrms.payslips where id = p_payslip_id and org_id = v_actor.org_id for update;
  if not found then perform hrms.raise_error('NOT_FOUND', 'This payslip no longer exists.'); end if;
  if v_slip.employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own payslip is changed by an Admin.');
  end if;
  if v_slip.version is distinct from p_expected_version then
    perform hrms.raise_error('STALE_VERSION', 'This payslip changed. Reload and try again.', null, true);
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Say why it is deleted.', '{"reason":"Required"}'::jsonb);
  end if;
  perform 1 from hrms.file_versions where file_record_id = v_slip.file_record_id for update;
  if exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id
             and state in ('requested', 'quarantined') and upload_expires_at > now()) then
    perform hrms.raise_error('VALIDATION_FAILED', 'A file is still uploading. Try again in a few minutes.', null, true);
  end if;
  if exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id and state = 'deletion_pending') then
    perform hrms.raise_error('PERIOD_BUSY', 'Files for this period are being cleaned up. Try again later.', null, true);
  end if;
  if exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id and state = 'archived') then
    perform hrms.raise_error('CONFLICT', 'This payslip is in a closed yearly archive and cannot be deleted.');
  end if;
  if not exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id
                 and state in ('validated', 'published', 'superseded')) then
    perform hrms.raise_error('CONFLICT', 'This payslip is already deleted.');
  end if;

  insert into hrms.file_purge_queue (org_id, file_version_id, object_key)
  select v.org_id, v.id, v.object_key from hrms.file_versions v
  where v.file_record_id = v_slip.file_record_id and v.state in ('validated', 'published', 'superseded')
    and v.object_key is not null;
  with gone as (
    update hrms.file_versions v
       set state = 'deleted', deleted_at = now(), deleted_by = v_actor.employee_id,
           tombstone = jsonb_build_object('sha256', v.sha256, 'size_bytes', v.size_bytes, 'removed', true,
                                          'deleted_at', now())
     where v.file_record_id = v_slip.file_record_id and v.state in ('validated', 'published', 'superseded')
    returning v.size_bytes
  )
  select coalesce(sum(size_bytes), 0) into v_bytes from gone;
  update hrms.storage_ledger set used_bytes = greatest(0, used_bytes - v_bytes), updated_at = now()
  where org_id = v_actor.org_id;
  update hrms.file_records set current_version_id = null where id = v_slip.file_record_id;
  update hrms.payslips
     set current_file_version_id = null, published_at = null, published_by = null, net_amount = null, version = version + 1
   where id = v_slip.id returning * into v_slip;
  perform hrms.mark_exports_stale(v_actor.org_id, v_slip.salary_month, v_slip.salary_month, 'Files changed after the export');
  update hrms.sheet_sync set sync_requested_at = now() where org_id = v_actor.org_id and enabled;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'payslip.removed', 'payslip', v_slip.id,
    jsonb_build_object('salary_month', v_slip.salary_month, 'reason', v_reason, 'bytes', v_bytes), 'business', v_slip.employee_id);
  return hrms.ok(jsonb_build_object('payslip_id', v_slip.id, 'salary_month', v_slip.salary_month), v_slip.version);
end;
$$;

select hrms.apply_api_grants();
