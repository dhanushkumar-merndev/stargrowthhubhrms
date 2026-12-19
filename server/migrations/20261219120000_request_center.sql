-- Request center for HR and Admin: one inbox for every kind of request, with
-- counts and filters (type, status, employee, department, dates).
--
-- Additive only. The existing list_review_queue and every decision function
-- are untouched: approving or rejecting still goes through them (decide_request,
-- review_outdoor_punch, review_punch_fix), so authorization, locking and the
-- audit trail do not change. These two functions only READ. Outdoor punch-ins
-- and punch fixes keep their own tables (they change attendance and have their
-- own rules) and are shown in the same list.

create or replace function public.list_request_center(
  p_kind text default null,             -- a request kind, or 'outdoor' / 'punch_fix'
  p_state text default null,            -- null = waiting, 'completed' = decided, or one state
  p_search text default null,           -- employee name or code
  p_from date default null,             -- submitted on or after (office date)
  p_to date default null,               -- submitted on or before (office date)
  p_department_id uuid default null,
  p_limit integer default 25,
  p_before_submitted_at timestamptz default null,
  p_before_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pat text;
  v_rows jsonb;
begin
  if p_state is not null and p_state not in (
    'completed', 'submitted', 'under_review', 'approved', 'rejected', 'cancelled',
    'withdrawal_pending', 'cancellation_pending'
  ) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown review status.');
  end if;
  if p_from is not null and p_to is not null and p_to < p_from then
    perform hrms.raise_error('VALIDATION_FAILED', 'The end date must be on or after the start date.',
      jsonb_build_object('to', 'The end date must be on or after the start date.'));
  end if;
  if v_search is not null then
    v_pat := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select coalesce(jsonb_agg(u.j order by u.at desc, u.id desc), '[]'::jsonb) into v_rows
  from (
    select x.at, x.id,
           x.j || jsonb_build_object('department', (select d.name from hrms.departments d where d.id = e.department_id)) as j
    from (
      -- Leave, work from home, late arrivals, corrections, employee-data changes.
      select r.submitted_at as at, r.id, r.kind::text as kind, r.state::text as state, r.employee_id,
             hrms.request_summary(r) as j
      from hrms.requests r
      where r.org_id = v_actor.org_id
        and r.employee_id <> v_actor.employee_id
        and r.state <> 'draft'
        and (p_kind is null or r.kind = p_kind)
        and hrms.review_authority(v_actor, r) is not null
      union all
      -- Outdoor punch-ins.
      select o.created_at, o.id, 'outdoor', case o.status when 'pending' then 'submitted' else o.status end, o.employee_id,
             jsonb_build_object(
               'id', o.id, 'kind', 'outdoor',
               'state', case o.status when 'pending' then 'submitted' else o.status end,
               'version', 1, 'edited', false, 'units', null,
               'employee', jsonb_build_object('id', oe.id, 'code', oe.employee_code, 'name', oe.full_name),
               'start_date', o.work_date, 'end_date', o.work_date,
               'submitted_at', o.created_at, 'created_at', o.created_at, 'updated_at', coalesce(o.reviewed_at, o.created_at),
               'reason', o.reason)
      from hrms.outdoor_punch_requests o
      join hrms.employees oe on oe.id = o.employee_id
      where o.org_id = v_actor.org_id and o.employee_id <> v_actor.employee_id
        and (p_kind is null or p_kind = 'outdoor')
      union all
      -- Punch fixes (a withdrawn one was taken back by the person: not listed).
      select f.created_at, f.id, 'punch_fix', case f.status when 'pending' then 'submitted' else f.status end, f.employee_id,
             jsonb_build_object(
               'id', f.id, 'kind', 'punch_fix',
               'state', case f.status when 'pending' then 'submitted' else f.status end,
               'version', 1, 'edited', false, 'units', null,
               'employee', jsonb_build_object('id', fe.id, 'code', fe.employee_code, 'name', fe.full_name),
               'start_date', f.local_date, 'end_date', f.local_date,
               'submitted_at', f.created_at, 'created_at', f.created_at, 'updated_at', coalesce(f.reviewed_at, f.created_at),
               'reason', f.reason)
      from hrms.punch_fix_requests f
      join hrms.employees fe on fe.id = f.employee_id
      where f.org_id = v_actor.org_id and f.employee_id <> v_actor.employee_id
        and f.status in ('pending', 'approved', 'rejected')
        and (p_kind is null or p_kind = 'punch_fix')
    ) x
    join hrms.employees e on e.id = x.employee_id
    where case
        when p_state is null then x.state in ('submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending')
        when p_state = 'completed' then x.state in ('approved', 'rejected', 'cancelled')
        else x.state = p_state end
      and (p_department_id is null or e.department_id = p_department_id)
      and (v_pat is null or e.full_name ilike v_pat or e.employee_code ilike v_pat)
      and (p_from is null or (x.at at time zone v_actor.timezone)::date >= p_from)
      and (p_to is null or (x.at at time zone v_actor.timezone)::date <= p_to)
      and (p_before_submitted_at is null or (x.at, x.id) < (p_before_submitted_at, p_before_id))
    order by x.at desc, x.id desc
    limit v_limit
  ) u;
  return hrms.ok(v_rows);
end;
$$;

-- Counts for the top of the page. Waiting is "right now"; approved and
-- rejected count decisions on requests submitted in the chosen window.
create or replace function public.request_center_summary(
  p_from date default null,
  p_to date default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
  v_me uuid := v_actor.employee_id;
  v_tz text := v_actor.timezone;
  v_waiting integer;
  v_approved integer;
  v_rejected integer;
  v_by_kind jsonb;
begin
  with mine as (
    select r.kind, r.state, r.submitted_at
    from hrms.requests r
    where r.org_id = v_actor.org_id and r.employee_id <> v_me and r.state <> 'draft'
      and hrms.review_authority(v_actor, r) is not null
  )
  select
    count(*) filter (where state in ('submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending')),
    count(*) filter (where state = 'approved'
      and (p_from is null or (submitted_at at time zone v_tz)::date >= p_from)
      and (p_to is null or (submitted_at at time zone v_tz)::date <= p_to)),
    count(*) filter (where state = 'rejected'
      and (p_from is null or (submitted_at at time zone v_tz)::date >= p_from)
      and (p_to is null or (submitted_at at time zone v_tz)::date <= p_to))
  into v_waiting, v_approved, v_rejected from mine;

  select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) into v_by_kind
  from (
    select r.kind, count(*) as n
    from hrms.requests r
    where r.org_id = v_actor.org_id and r.employee_id <> v_me
      and r.state in ('submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending')
      and hrms.review_authority(v_actor, r) is not null
    group by r.kind
  ) k;

  return hrms.ok(jsonb_build_object(
    'waiting', v_waiting + (select count(*) from hrms.outdoor_punch_requests op
                            where op.org_id = v_actor.org_id and op.status = 'pending' and op.employee_id <> v_me)
                         + (select count(*) from hrms.punch_fix_requests f
                            where f.org_id = v_actor.org_id and f.status = 'pending' and f.employee_id <> v_me),
    'approved', v_approved + (select count(*) from hrms.outdoor_punch_requests op
                              where op.org_id = v_actor.org_id and op.status = 'approved' and op.employee_id <> v_me
                                and (p_from is null or (op.created_at at time zone v_tz)::date >= p_from)
                                and (p_to is null or (op.created_at at time zone v_tz)::date <= p_to)),
    'rejected', v_rejected + (select count(*) from hrms.outdoor_punch_requests op
                              where op.org_id = v_actor.org_id and op.status = 'rejected' and op.employee_id <> v_me
                                and (p_from is null or (op.created_at at time zone v_tz)::date >= p_from)
                                and (p_to is null or (op.created_at at time zone v_tz)::date <= p_to)),
    'by_kind', v_by_kind,
    'outdoor_waiting', (select count(*) from hrms.outdoor_punch_requests op
                        where op.org_id = v_actor.org_id and op.status = 'pending' and op.employee_id <> v_me),
    'punch_fixes_waiting', (select count(*) from hrms.punch_fix_requests f
                            where f.org_id = v_actor.org_id and f.status = 'pending' and f.employee_id <> v_me)
  ));
end;
$$;

select hrms.apply_api_grants();
