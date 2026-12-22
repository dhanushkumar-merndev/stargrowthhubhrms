-- [web-hrms] Permission: a few hours off inside a working day (come late, leave
-- early, or step out). The employee asks; any HR/Admin except the requester
-- approves, like late arrival and work from home. 15 minutes to 4 hours, one
-- a day; longer than that is a half-day leave. It never touches leave
-- balances. When it covers the start of the shift, that day's late arrival is
-- not counted, exactly as an approved late-arrival request.
--
-- Functions below marked "from" are the latest versions plus this new kind.
-- notify_pool_on_submit also gets its missing comp-off wording (it used to say
-- "work from home" for comp-off).

alter table hrms.requests drop constraint requests_kind_check;
alter table hrms.requests add constraint requests_kind_check check (kind in (
  'leave', 'correction', 'bank_details', 'profile_details', 'employee_details',
  'employee_assignment', 'employee_status', 'salary_change', 'payslip_publish',
  'late_excuse', 'wfh', 'comp_off', 'permission'
));

create table hrms.permissions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  employee_id uuid not null references hrms.employees(id) on delete restrict,
  work_date date not null,
  from_at timestamptz not null,
  to_at timestamptz not null,
  request_id uuid not null unique references hrms.requests(id) on delete restrict,
  approved_by uuid not null references hrms.employees(id),
  created_at timestamptz not null default now(),
  check (to_at > from_at),
  unique (employee_id, work_date)
);
alter table hrms.permissions enable row level security;

-- from 20261114170000_web_comp_off.sql
create or replace function hrms.is_pool_kind(p_kind text) returns boolean
language sql immutable set search_path = '' as $$
  select p_kind in ('leave', 'correction', 'late_excuse', 'wfh', 'comp_off', 'permission');
$$;

create or replace function hrms.change_category_label(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'leave' then 'Leave'
    when 'correction' then 'Attendance correction'
    when 'late_excuse' then 'Late arrival'
    when 'wfh' then 'Work from home'
    when 'comp_off' then 'Comp-off'
    when 'permission' then 'Permission'
    when 'profile_details' then 'Profile details'
    when 'employee_details' then 'Employee details'
    when 'employee_assignment' then 'Employee assignment'
    when 'employee_status' then 'Employee status'
    when 'salary_change' then 'Salary change'
    when 'payslip_publish' then 'Payslip publication'
    when 'bank_details' then 'Bank details'
    else 'Request' end;
$$;

create or replace function hrms.apply_attendance_request(
  p_req hrms.requests, p_payload jsonb, p_approver uuid
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_req.kind = 'late_excuse' then
    insert into hrms.late_excuses (org_id, employee_id, shift_date, request_id, approved_by)
    values (p_req.org_id, p_req.employee_id, (p_payload ->> 'shift_date')::date, p_req.id, p_approver)
    on conflict (employee_id, shift_date) where revoked_at is null do nothing;
  elsif p_req.kind = 'permission' then
    insert into hrms.permissions (org_id, employee_id, work_date, from_at, to_at, request_id, approved_by)
    values (p_req.org_id, p_req.employee_id, (p_payload ->> 'shift_date')::date,
            (p_payload ->> 'from_at')::timestamptz, (p_payload ->> 'to_at')::timestamptz, p_req.id, p_approver);
    -- Time off at the start of the shift: that day's late arrival is allowed.
    if (p_payload ->> 'covers_start')::boolean then
      insert into hrms.late_excuses (org_id, employee_id, shift_date, request_id, approved_by)
      values (p_req.org_id, p_req.employee_id, (p_payload ->> 'shift_date')::date, p_req.id, p_approver)
      on conflict (employee_id, shift_date) where revoked_at is null do nothing;
    end if;
  elsif p_req.kind = 'comp_off' then
    perform hrms.credit_comp_off(p_req, p_payload, p_approver);
  elsif p_req.kind = 'wfh' then
    insert into hrms.outside_work (org_id, employee_id, work_date, reason, granted_by, request_id, kind)
    select p_req.org_id, p_req.employee_id, d::date,
           coalesce(left(nullif(btrim(p_payload ->> 'reason'), ''), 500), 'Work from home'),
           p_approver, p_req.id, 'wfh'
    from jsonb_array_elements_text(p_payload -> 'days') d
    where not exists (select 1 from hrms.attendance_sessions s
                      where s.employee_id = p_req.employee_id and s.shift_date = d::date)
    on conflict (employee_id, work_date) where revoked_at is null do nothing;
  end if;
end;
$$;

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
           then 'Your permission ' || hrms.fmt_day_range(v_req.target_shift_date, null) || ' is approved.'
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

-- from 20261106120000_attendance_requests.sql
create or replace function hrms.notify_pool_on_submit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_req hrms.requests;
  v_name text;
  v_title text;
  v_body text;
begin
  if new.action not in ('submitted', 'resubmitted') then return null; end if;
  select * into v_req from hrms.requests where id = new.request_id;
  if not found or not hrms.is_pool_kind(v_req.kind) then return null; end if;
  select left(e.full_name, 90) into v_name from hrms.employees e where e.id = v_req.employee_id;
  v_title := case v_req.kind
    when 'leave' then 'Leave request'
    when 'correction' then 'Attendance correction request'
    when 'late_excuse' then 'Late arrival request'
    when 'comp_off' then 'Comp-off request'
    when 'permission' then 'Permission request'
    else 'Work from home request' end;
  v_body := v_name || case v_req.kind
    when 'leave' then ' applied for leave ' || hrms.fmt_day_range(v_req.start_date, v_req.end_date)
    when 'correction' then ' asked to correct attendance ' || hrms.fmt_day_range(v_req.target_shift_date, null)
    when 'late_excuse' then ' asked to excuse a late arrival ' || hrms.fmt_day_range(v_req.target_shift_date, null)
    when 'comp_off' then ' asked for comp-off for working ' || hrms.fmt_day_range(v_req.target_shift_date, null)
    when 'permission' then ' asked for permission ' || hrms.fmt_day_range(v_req.target_shift_date, null)
    else ' asked to work from home ' || hrms.fmt_day_range(v_req.start_date, v_req.end_date) end
    || '. Tap to approve or reject.';
  perform hrms.notify(v_req.org_id, e.id, 'request.submitted', v_title, v_body, '/approvals/' || v_req.id,
    jsonb_build_object('request_id', v_req.id, 'kind', v_req.kind),
    md5(v_req.id::text || ':pool:' || new.id::text || ':' || e.id::text)::uuid)
  from hrms.employees e
  where e.org_id = v_req.org_id
    and e.id is distinct from v_req.assigned_reviewer_id
    and hrms.is_hr_admin_reviewer(e.id, v_req.employee_id);
  return null;
end;
$$;

-- from 20261106130000_leave_categories_deductions.sql: the day also says
-- whether it has an approved permission or a half day marked by HR.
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
    'permission', (select jsonb_build_object('from_at', p.from_at, 'to_at', p.to_at) from hrms.permissions p
       where p.employee_id = r.employee_id and p.work_date = r.shift_date limit 1),
    -- A half day marked by HR ('first' | 'second'); shown, never recalculated here.
    'half_day_mark', (select m.half from hrms.half_day_marks m
       where m.employee_id = r.employee_id and m.work_date = r.shift_date and m.revoked_at is null limit 1)
  );
$$;

-- The time asked for, checked against the person's shift that day.
create or replace function hrms.validate_permission(
  p_actor hrms.actor, p_day date, p_from time, p_to time, p_request_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := hrms.org_today(p_actor.org_id);
  v_inst hrms.work_schedule_instances;
  v_from timestamptz;
  v_to timestamptz;
begin
  if p_day is null then return '{"errors":{"date":"Choose a day"}}'::jsonb; end if;
  if p_day < v_today - 7 or p_day > v_today + 30 then
    return '{"errors":{"date":"Choose a day from the last 7 days up to 30 days ahead"}}'::jsonb;
  end if;
  if p_from is null then return '{"errors":{"from_time":"Choose the start time"}}'::jsonb; end if;
  if p_to is null then return '{"errors":{"to_time":"Choose the end time"}}'::jsonb; end if;
  perform hrms.ensure_schedule_instances(p_actor.org_id, array[p_actor.employee_id], p_day, p_day);
  select * into v_inst from hrms.work_schedule_instances
  where employee_id = p_actor.employee_id and shift_date = p_day;
  if not found or not v_inst.is_required then
    return '{"errors":{"date":"This is not a working day for you"}}'::jsonb;
  end if;
  if hrms.approved_leave_slots(p_actor.employee_id, p_day) = 3 then
    return '{"errors":{"date":"You are on leave that day"}}'::jsonb;
  end if;
  -- Times are on the office clock; a night shift runs into the next date.
  v_from := (p_day + p_from) at time zone v_inst.timezone;
  v_to := (p_day + p_to) at time zone v_inst.timezone;
  if v_from < v_inst.start_at and v_from + interval '1 day' < v_inst.end_at then
    v_from := v_from + interval '1 day';
    v_to := v_to + interval '1 day';
  end if;
  if v_to <= v_from and (v_inst.end_at at time zone v_inst.timezone)::date > p_day then
    v_to := v_to + interval '1 day';
  end if;
  if v_to <= v_from then return '{"errors":{"to_time":"The end must be after the start"}}'::jsonb; end if;
  if v_to - v_from < interval '15 minutes' then
    return '{"errors":{"to_time":"Ask for at least 15 minutes"}}'::jsonb;
  end if;
  if v_to - v_from > interval '4 hours' then
    return '{"errors":{"to_time":"At most 4 hours. For longer, apply for a half day"}}'::jsonb;
  end if;
  if v_to <= v_inst.start_at or v_from >= v_inst.end_at then
    return '{"errors":{"from_time":"Choose a time inside your working hours"}}'::jsonb;
  end if;
  if exists (select 1 from hrms.permissions x where x.employee_id = p_actor.employee_id and x.work_date = p_day)
     or exists (select 1 from hrms.requests r where r.employee_id = p_actor.employee_id and r.kind = 'permission'
                and r.target_shift_date = p_day and r.id is distinct from p_request_id
                and r.state in ('draft', 'submitted', 'under_review', 'returned', 'withdrawal_pending')) then
    return '{"errors":{"date":"You already asked for permission on this day"}}'::jsonb;
  end if;
  return jsonb_build_object('errors', '{}'::jsonb, 'from_at', v_from, 'to_at', v_to,
    'covers_start', v_from <= v_inst.start_at + make_interval(secs => v_inst.grace_seconds));
end;
$$;

-- Ask for permission, or change a request HR has not opened yet.
create or replace function public.save_permission_request(
  p_request_id uuid, p_date date, p_from_time text, p_to_time text, p_reason text,
  p_expected_version integer, p_operation_key uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
  v_reason text := hrms.clean_text(p_reason, 500);
  v_replay jsonb;
  v_check jsonb;
  v_payload jsonb;
  v_route jsonb;
  v_was text := 'draft';
  v_result jsonb;
begin
  v_replay := hrms.idem_claim(v_actor.employee_id, v_actor.org_id, 'permission.save', p_operation_key,
    hrms.sha256_hex(concat_ws('|', p_request_id, p_date, p_from_time, p_to_time, v_reason, p_expected_version)));
  if v_replay is not null then return v_replay; end if;
  if v_reason is null or char_length(v_reason) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'A reason is required.', '{"reason":"Tell HR why"}'::jsonb);
  end if;
  if coalesce(p_from_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the request.', '{"from_time":"Choose the start time"}'::jsonb);
  end if;
  if coalesce(p_to_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the request.', '{"to_time":"Choose the end time"}'::jsonb);
  end if;
  -- One request at a time per person, so two taps cannot book a day twice.
  perform 1 from hrms.employees where id = v_actor.employee_id for update;
  if p_request_id is not null then
    select * into v_req from hrms.requests where id = p_request_id for update;
    if not found or v_req.employee_id <> v_actor.employee_id or v_req.kind <> 'permission' then
      perform hrms.raise_error('ACCESS_DENIED');
    end if;
    if v_req.state not in ('draft', 'submitted', 'returned') then
      perform hrms.raise_error('REQUEST_LOCKED', 'This request can no longer be edited.');
    end if;
    if v_req.version is distinct from p_expected_version then
      perform hrms.raise_error('STALE_VERSION', 'This request changed. Reload and try again.', null, true);
    end if;
    v_was := v_req.state;
  end if;

  v_check := hrms.validate_permission(v_actor, p_date, p_from_time::time, p_to_time::time, p_request_id);
  if v_check -> 'errors' <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the request.', v_check -> 'errors');
  end if;
  v_payload := jsonb_build_object('shift_date', p_date, 'from_at', v_check -> 'from_at', 'to_at', v_check -> 'to_at',
    'covers_start', v_check -> 'covers_start', 'reason', v_reason);

  if p_request_id is null then
    insert into hrms.requests (org_id, employee_id, kind, state, target_shift_date)
    values (v_actor.org_id, v_actor.employee_id, 'permission', 'draft', p_date) returning * into v_req;
  else
    update hrms.requests set current_revision = current_revision + 1, version = version + 1,
      edited = (v_was <> 'draft'), target_shift_date = p_date where id = v_req.id returning * into v_req;
  end if;
  insert into hrms.request_revisions (request_id, revision_no, payload, created_by)
  values (v_req.id, v_req.current_revision, v_payload, v_actor.employee_id);

  if v_was = 'submitted' then
    perform hrms.request_event(v_req, 'edited', v_actor.employee_id, null, v_was, v_req.state);
  elsif hrms.is_admin(v_actor) then
    perform hrms.apply_attendance_request(v_req, v_payload, v_actor.employee_id);
    update hrms.requests set state = 'approved', submitted_at = now(), decided_at = now(),
      decided_by = v_actor.employee_id, approved_revision = current_revision, assigned_reviewer_id = null,
      route_snapshot = jsonb_build_object('mode', 'self_admin'), version = version + 1
    where id = v_req.id returning * into v_req;
    perform hrms.request_event(v_req, 'auto_approved', v_actor.employee_id, null, v_was, 'approved');
  else
    v_route := hrms.resolve_reviewer(v_actor.org_id, v_actor.employee_id, 'permission', p_date);
    update hrms.requests set state = 'submitted', submitted_at = now(), version = version + 1,
      assigned_reviewer_id = case when v_was = 'returned' then assigned_reviewer_id
                                  else (v_route ->> 'reviewer_id')::uuid end,
      route_snapshot = case when v_was = 'returned' then route_snapshot else v_route end
    where id = v_req.id returning * into v_req;
    perform hrms.request_event(v_req, case when v_was = 'returned' then 'resubmitted' else 'submitted' end,
      v_actor.employee_id, null, v_was, 'submitted');
    if v_req.assigned_reviewer_id is null then
      perform hrms.alert_missing_reviewer(v_req);
    else
      perform hrms.notify_request(v_req, v_req.assigned_reviewer_id, 'request.submitted', 'Permission request',
        (select left(full_name, 90) from hrms.employees where id = v_actor.employee_id)
          || ' asked for permission ' || hrms.fmt_day_range(p_date, null) || '. Tap to approve or reject.', true);
    end if;
  end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id,
    'permission.' || case when p_request_id is null then 'created' else 'edited' end, 'request', v_req.id,
    jsonb_build_object('revision', v_req.current_revision, 'state', v_req.state, 'date', p_date), 'business', v_actor.employee_id);
  v_result := hrms.ok(hrms.request_detail(v_req), v_req.version);
  perform hrms.idem_complete(v_actor.employee_id, 'permission.save', p_operation_key, v_result);
  return v_result;
end;
$$;

-- Medical leave always needs its certificate, whatever the leave type form sends.
create or replace function hrms.medical_needs_certificate() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.requires_attachment := true;
  return new;
end;
$$;
create trigger leave_types_medical_certificate before insert or update on hrms.leave_types
  for each row when (new.attachment_class = 'medical' and not new.requires_attachment)
  execute function hrms.medical_needs_certificate();
update hrms.leave_types set requires_attachment = true where attachment_class = 'medical' and not requires_attachment;

select hrms.apply_api_grants();
