-- Work expenses: a shoot, a subscription, a domain, travel or anything else
-- bought for work. The employee sends the amount, what it was for and up to
-- five photos or PDFs (bill, payment page, scanner). Only an Admin decides; HR
-- sees the request and its files but the server refuses a decision from HR.
-- After approval an Admin marks it as paid and the employee is told.
-- An expense is money for the company's work: it is never read by payroll.

alter table hrms.requests drop constraint requests_kind_check;
alter table hrms.requests add constraint requests_kind_check check (kind in (
  'leave', 'correction', 'bank_details', 'profile_details', 'employee_details',
  'employee_assignment', 'employee_status', 'salary_change', 'payslip_publish',
  'late_excuse', 'wfh', 'comp_off', 'permission', 'expense'
));

create table hrms.expense_payments (
  request_id uuid primary key references hrms.requests(id) on delete restrict,
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  paid_at timestamptz not null default now(),
  paid_by uuid not null references hrms.employees(id)
);
alter table hrms.expense_payments enable row level security;

create or replace function hrms.expense_category_label(p_category text) returns text
language sql immutable set search_path = '' as $$
  select case p_category
    when 'shoot' then 'Outdoor shoot'
    when 'subscription' then 'Subscription'
    when 'domain' then 'Domain or hosting'
    when 'travel' then 'Travel'
    else 'Other work expense' end;
$$;

-- "₹4,500" or "₹1,25,000.50" (Indian grouping).
create or replace function hrms.rupees(p_amount numeric) returns text
language sql immutable set search_path = '' as $$
  with a as (select trunc(p_amount)::text as w, round(p_amount - trunc(p_amount), 2) as f)
  select '₹' || case when length(w) <= 3 then w
      else regexp_replace(left(w, length(w) - 3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(w, 3) end
    || case when f > 0 then substr(to_char(f, '0.00'), 3) else '' end from a;
$$;

-- An expense as the lists show it.
create or replace function hrms.expense_json(p_req hrms.requests) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('amount', (rv.payload ->> 'amount')::numeric, 'category', rv.payload ->> 'category',
    'category_label', hrms.expense_category_label(rv.payload ->> 'category'),
    'spent_on', rv.payload ->> 'spent_on', 'paid_at', p.paid_at)
  from hrms.request_revisions rv
  left join hrms.expense_payments p on p.request_id = rv.request_id
  where rv.request_id = p_req.id and rv.revision_no = p_req.current_revision;
$$;

-- Who may look at a request in the approvals page. HR sees expenses without
-- being able to decide them.
create or replace function hrms.can_see_review(p_actor hrms.actor, p_req hrms.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_req.state <> 'draft' and (hrms.review_authority(p_actor, p_req) is not null
    or (p_req.kind = 'expense' and p_req.org_id = p_actor.org_id and p_req.employee_id <> p_actor.employee_id
        and hrms.is_hr_or_admin(p_actor)));
$$;

create or replace function public.save_expense_request(
  p_request_id uuid, p_amount numeric, p_category text, p_spent_on date, p_details text, p_files jsonb,
  p_expected_version integer, p_operation_key uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
  v_details text := hrms.clean_text(p_details, 500);
  v_files jsonb := coalesce(nullif(p_files, 'null'::jsonb), '[]'::jsonb);
  v_today date := hrms.org_today(v_actor.org_id);
  v_errors jsonb := '{}'::jsonb;
  v_replay jsonb;
  v_payload jsonb;
  v_admin uuid;
  v_name text;
  v_was text := 'draft';
  v_result jsonb;
begin
  v_replay := hrms.idem_claim(v_actor.employee_id, v_actor.org_id, 'expense.save', p_operation_key,
    hrms.sha256_hex(concat_ws('|', p_request_id, p_amount, p_category, p_spent_on, v_details, v_files, p_expected_version)));
  if v_replay is not null then return v_replay; end if;

  if p_amount is null or p_amount <= 0 or p_amount > 10000000 or p_amount <> round(p_amount, 2) then
    v_errors := v_errors || '{"amount":"Enter the amount in rupees"}';
  end if;
  if p_category is null or p_category not in ('shoot', 'subscription', 'domain', 'travel', 'other') then
    v_errors := v_errors || '{"category":"Choose what it is for"}';
  end if;
  if p_spent_on is null or p_spent_on not between v_today - 366 and v_today + 60 then
    v_errors := v_errors || '{"spent_on":"Choose a date in the last year or the next 60 days"}';
  end if;
  if v_details is null or char_length(v_details) < 3 then
    v_errors := v_errors || '{"details":"Say what it is for"}';
  end if;
  if jsonb_typeof(v_files) <> 'array' or jsonb_array_length(v_files) > 5 then
    v_errors := v_errors || '{"files":"Add up to 5 files"}';
  elsif exists (
    select 1 from jsonb_array_elements_text(v_files) f(id)
    where not exists (
      select 1 from hrms.file_versions fv join hrms.file_records fr on fr.id = fv.file_record_id
      where fv.id::text = f.id and fr.org_id = v_actor.org_id and fr.owner_employee_id = v_actor.employee_id
        and fr.class = 'correction_attachment' and fv.state in ('validated', 'published'))) then
    v_errors := v_errors || '{"files":"Add the files again"}';
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the request.', v_errors);
  end if;

  if p_request_id is not null then
    select * into v_req from hrms.requests where id = p_request_id for update;
    if not found or v_req.employee_id <> v_actor.employee_id or v_req.kind <> 'expense' then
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
  v_payload := jsonb_build_object('amount', p_amount, 'category', p_category, 'spent_on', p_spent_on,
    'reason', v_details, 'files', v_files);

  if p_request_id is null then
    insert into hrms.requests (org_id, employee_id, kind, state)
    values (v_actor.org_id, v_actor.employee_id, 'expense', 'draft') returning * into v_req;
  else
    update hrms.requests set current_revision = current_revision + 1, version = version + 1,
      edited = (v_was <> 'draft') where id = v_req.id returning * into v_req;
  end if;
  insert into hrms.request_revisions (request_id, revision_no, payload, created_by)
  values (v_req.id, v_req.current_revision, v_payload, v_actor.employee_id);

  if v_was = 'submitted' then
    perform hrms.request_event(v_req, 'edited', v_actor.employee_id, null, v_was, v_req.state);
  elsif hrms.is_admin(v_actor) then
    update hrms.requests set state = 'approved', submitted_at = now(), decided_at = now(),
      decided_by = v_actor.employee_id, approved_revision = current_revision, assigned_reviewer_id = null,
      route_snapshot = jsonb_build_object('mode', 'self_admin'), version = version + 1
    where id = v_req.id returning * into v_req;
    perform hrms.request_event(v_req, 'auto_approved', v_actor.employee_id, null, v_was, 'approved');
  else
    -- Any Admin may decide; one is named so that it never counts as unassigned.
    select e.id into v_admin from hrms.employees e
    where e.org_id = v_actor.org_id and hrms.is_hr_admin_reviewer(e.id, v_actor.employee_id)
      and 'admin' = any(hrms.employee_roles(e.id))
    order by e.employee_code, e.id limit 1;
    update hrms.requests set state = 'submitted', submitted_at = now(), version = version + 1,
      assigned_reviewer_id = v_admin, route_snapshot = jsonb_build_object('mode', 'admin', 'reviewer_id', v_admin)
    where id = v_req.id returning * into v_req;
    perform hrms.request_event(v_req, case when v_was = 'returned' then 'resubmitted' else 'submitted' end,
      v_actor.employee_id, null, v_was, 'submitted');
    if v_admin is null then
      perform hrms.alert_missing_reviewer(v_req);
    end if;
    select left(full_name, 90) into v_name from hrms.employees where id = v_actor.employee_id;
    perform hrms.notify_request(v_req, e.id, 'request.submitted', 'Expense request',
      v_name || ' asked for ' || hrms.rupees(p_amount) || ' (' || lower(hrms.expense_category_label(p_category))
        || '). Tap to approve or reject.', true)
    from hrms.employees e
    where e.org_id = v_actor.org_id and hrms.is_hr_admin_reviewer(e.id, v_actor.employee_id)
      and 'admin' = any(hrms.employee_roles(e.id));
  end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id,
    'expense.' || case when p_request_id is null then 'created' else 'edited' end, 'request', v_req.id,
    jsonb_build_object('revision', v_req.current_revision, 'state', v_req.state, 'amount', p_amount, 'category', p_category),
    'business', v_actor.employee_id);
  v_result := hrms.ok(hrms.request_detail(v_req), v_req.version);
  perform hrms.idem_complete(v_actor.employee_id, 'expense.save', p_operation_key, v_result);
  return v_result;
end;
$$;

-- An approved expense was paid back to the person. Admin only; once.
create or replace function public.mark_expense_paid(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
  v_amount numeric;
begin
  if not hrms.is_admin(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_req from hrms.requests where id = p_request_id and org_id = v_actor.org_id and kind = 'expense' for update;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_req.state <> 'approved' then
    perform hrms.raise_error('VALIDATION_FAILED', 'Only an approved expense can be marked as paid.');
  end if;
  insert into hrms.expense_payments (request_id, org_id, paid_by)
  values (v_req.id, v_req.org_id, v_actor.employee_id) on conflict do nothing;
  if found then
    v_amount := (hrms.expense_json(v_req) ->> 'amount')::numeric;
    if v_req.employee_id <> v_actor.employee_id then
      perform hrms.notify_request(v_req, v_req.employee_id, 'request.paid', 'Expense paid',
        hrms.rupees(v_amount) || ' for your work expense was paid.', false);
    end if;
    perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'expense.paid', 'request', v_req.id,
      jsonb_build_object('amount', v_amount), 'business', v_req.employee_id);
  end if;
  return hrms.ok(hrms.request_summary(v_req), v_req.version);
end;
$$;

-- ------------------------------------------------ existing functions, plus this kind

-- from 20261106120000_attendance_requests.sql
create or replace function hrms.review_authority(
  p_actor hrms.actor, p_req hrms.requests
) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_req.org_id <> p_actor.org_id or p_req.employee_id = p_actor.employee_id then
    return null;
  end if;
  -- Money for work: any Admin, nobody else.
  if p_req.kind = 'expense' then
    return case when not hrms.is_admin(p_actor) then null
                when p_req.assigned_reviewer_id = p_actor.employee_id then 'assigned' else 'pool' end;
  end if;
  if hrms.is_employee_change_kind(p_req.kind)
     or (p_req.kind = 'bank_details'
         and p_req.route_snapshot ->> 'initiator_class' in ('employee', 'hr')) then
    return hrms.change_review_authority(p_actor, p_req);
  end if;
  if hrms.is_pool_kind(p_req.kind) then
    if not hrms.is_hr_or_admin(p_actor) then return null; end if;
    if p_req.assigned_reviewer_id = p_actor.employee_id then return 'assigned'; end if;
    return 'pool';
  end if;
  if p_req.kind = 'bank_details'
     and p_req.route_snapshot ->> 'mode' = 'change'
     and not hrms.is_admin(p_actor) then return null; end if;
  if p_req.assigned_reviewer_id = p_actor.employee_id then return 'assigned'; end if;
  if hrms.is_admin(p_actor) then return 'admin'; end if;
  return null;
end;
$$;

-- from 20261222130000_permission_requests.sql
create or replace function hrms.change_category_label(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'leave' then 'Leave'
    when 'correction' then 'Attendance correction'
    when 'late_excuse' then 'Late arrival'
    when 'wfh' then 'Work from home'
    when 'comp_off' then 'Comp-off'
    when 'permission' then 'Permission'
    when 'expense' then 'Expense'
    when 'profile_details' then 'Profile details'
    when 'employee_details' then 'Employee details'
    when 'employee_assignment' then 'Employee assignment'
    when 'employee_status' then 'Employee status'
    when 'salary_change' then 'Salary change'
    when 'payslip_publish' then 'Payslip publication'
    when 'bank_details' then 'Bank details'
    else 'Request' end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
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
    elsif v_req.kind = 'expense' then
      null; -- nothing else to change: it is paid by hand and marked as paid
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
    case when v_to = 'returned' then case when v_req.kind = 'expense' then 'Admin' else 'HR' end
                || ' asked for changes. Open the request to update it.'
         when v_req.kind = 'expense' and v_to = 'approved'
           then hrms.rupees((v_payload ->> 'amount')::numeric) || ' is approved. You will be told when it is paid.'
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

-- from 20261003134000_bank_detail_role_approvals.sql
create or replace function public.reassign_request(
  p_request_id uuid, p_new_reviewer_id uuid, p_reason text,
  p_expected_version integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
  v_reason text := hrms.clean_text(p_reason, 1000);
  v_old uuid;
  v_roles text[];
  v_class text;
begin
  if not hrms.is_admin(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_reason is null then
    perform hrms.raise_error(
      'VALIDATION_FAILED', 'A reason is required.', '{"reason":"Required"}'::jsonb);
  end if;
  select * into v_req from hrms.requests
  where id = p_request_id and org_id = v_actor.org_id for update;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_req.kind = 'expense' then
    perform hrms.raise_error('VALIDATION_FAILED', 'Any Admin can decide an expense. It cannot be given to someone else.');
  end if;
  if not hrms.is_eligible_reviewer(p_new_reviewer_id, v_req.employee_id) then
    perform hrms.raise_error(
      'VALIDATION_FAILED', 'Choose an eligible approver other than the requester.',
      '{"reviewer_id":"Not an eligible approver"}'::jsonb);
  end if;

  v_roles := hrms.employee_roles(p_new_reviewer_id);
  if v_req.kind = 'leave' then
    if not (v_roles && array['hr', 'admin']) then
      perform hrms.raise_error(
        'VALIDATION_FAILED', 'Leave can be assigned only to HR or Admin.',
        '{"reviewer_id":"HR/Admin required"}'::jsonb);
    end if;
  elsif hrms.is_employee_change_kind(v_req.kind)
        or (v_req.kind = 'bank_details'
            and v_req.route_snapshot ->> 'initiator_class' in ('employee', 'hr')) then
    v_class := v_req.route_snapshot ->> 'initiator_class';
    if (v_class = 'hr' and not ('admin' = any(v_roles)))
       or (v_class = 'employee' and not (v_roles && array['hr', 'admin']))
       or v_class not in ('employee', 'hr') then
      perform hrms.raise_error(
        'VALIDATION_FAILED',
        case when v_class = 'hr'
          then 'HR-originated changes must be assigned to an Admin.'
          else 'Employee changes must be assigned to HR or Admin.' end,
        '{"reviewer_id":"Not allowed for this employee-data request"}'::jsonb);
    end if;
  elsif v_req.kind = 'bank_details' then
    if (v_req.route_snapshot ->> 'mode' = 'change'
        and not ('admin' = any(v_roles)))
       or (v_req.route_snapshot ->> 'mode' <> 'change'
           and not (v_roles && array['hr', 'admin'])) then
      perform hrms.raise_error(
        'VALIDATION_FAILED', 'Choose an eligible bank-details approver.',
        '{"reviewer_id":"Not allowed for this bank request"}'::jsonb);
    end if;
  end if;

  if v_req.version <> p_expected_version then
    perform hrms.raise_error('STALE_VERSION', 'This request changed. Reload it.', null, true);
  end if;
  if v_req.state not in (
    'submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending') then
    perform hrms.raise_error(
      'REQUEST_LOCKED', 'Only pending requests can be reassigned.');
  end if;

  v_old := v_req.assigned_reviewer_id;
  update hrms.requests set
    assigned_reviewer_id = p_new_reviewer_id,
    version = version + 1,
    route_snapshot = coalesce(route_snapshot, '{}'::jsonb)
      || jsonb_build_object(
        'reassigned_from', v_old, 'reassigned_by', v_actor.employee_id)
  where id = v_req.id returning * into v_req;
  perform hrms.request_event(
    v_req, 'reassigned', v_actor.employee_id, v_reason,
    v_req.state, v_req.state);
  perform hrms.notify_request(
    v_req, p_new_reviewer_id, 'request.reassigned',
    'Request assigned to you',
    'A request was assigned to you for review.', true);
  perform hrms.audit(
    v_actor.org_id, v_actor.employee_id,
    'request.reassigned', 'request', v_req.id,
    jsonb_build_object(
      'from', v_old, 'to', p_new_reviewer_id,
      'reason', v_reason, 'category', v_req.kind),
    'business', hrms.change_target_employee(v_req));
  return hrms.ok(hrms.request_summary(v_req), v_req.version);
end;
$$;

-- from 20261003131000_employee_data_approvals.sql
create or replace function hrms.request_summary(p_req hrms.requests) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_req.id, 'kind', p_req.kind, 'state', p_req.state, 'version', p_req.version,
    'current_revision', p_req.current_revision, 'edited', p_req.edited,
    'request_mode', p_req.route_snapshot ->> 'mode',
    'initiator_class', p_req.route_snapshot ->> 'initiator_class',
    'change_category', case when hrms.is_employee_change_kind(p_req.kind)
                            then hrms.change_category_label(p_req.kind) end,
    'employee', jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name),
    'target_employee', case when t.id is null then null else
      jsonb_build_object('id', t.id, 'code', t.employee_code, 'name', t.full_name) end,
    'leave_type', case when lt.id is null then null else
      jsonb_build_object('id', lt.id, 'code', lt.code, 'name', lt.name) end,
    'start_date', p_req.start_date, 'end_date', p_req.end_date, 'units', p_req.units,
    'target_shift_date', p_req.target_shift_date,
    'expense', case when p_req.kind = 'expense' then hrms.expense_json(p_req) end,
    'submitted_at', p_req.submitted_at, 'first_opened_at', p_req.first_opened_at,
    'reviewer_assigned', p_req.assigned_reviewer_id is not null,
    'created_at', p_req.created_at, 'updated_at', p_req.updated_at
  )
  from hrms.employees e
  left join hrms.employees t on t.id = hrms.change_target_employee(p_req)
  left join hrms.leave_types lt on lt.id = p_req.leave_type_id
  where e.id = p_req.employee_id;
$$;

-- from 20261223120000_one_tap_approvals.sql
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
  v_by_group jsonb;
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
      and hrms.can_see_review(v_actor, r)
    group by r.kind
  ) k;

  select coalesce(jsonb_object_agg(g, n), '{}'::jsonb) into v_by_group
  from (
    select hrms.request_group(x.kind) as g, sum(x.n) as n
    from (select key as kind, value::integer as n from jsonb_each_text(v_by_kind)
          union all select 'outdoor', count(*) from hrms.outdoor_punch_requests op
            where op.org_id = v_actor.org_id and op.status = 'pending' and op.employee_id <> v_me
          union all select 'punch_fix', count(*) from hrms.punch_fix_requests f
            where f.org_id = v_actor.org_id and f.status = 'pending' and f.employee_id <> v_me) x
    group by 1 having sum(x.n) > 0
  ) k;

  return hrms.ok(jsonb_build_object(
    'by_group', v_by_group,
    -- Approved expenses nobody has paid yet, for whoever pays them.
    'to_pay', case when hrms.is_admin(v_actor) then (
      select jsonb_build_object('count', count(*), 'amount', coalesce(sum((hrms.expense_json(r) ->> 'amount')::numeric), 0))
      from hrms.requests r where r.org_id = v_actor.org_id and r.employee_id <> v_me and r.kind = 'expense' and r.state = 'approved'
        and not exists (select 1 from hrms.expense_payments p where p.request_id = r.id)) end,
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

-- from 20261223120000_one_tap_approvals.sql
create or replace function public.list_request_center(
  p_kind text default null,             -- a request kind, 'outdoor' / 'punch_fix', or a group (hrms.request_group)
  p_state text default null,            -- null = waiting, 'completed' = decided, 'unpaid' = expenses to pay, or one state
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
    'withdrawal_pending', 'cancellation_pending', 'unpaid'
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

  select coalesce(jsonb_agg(u.j || hrms.review_card(v_actor, u.kind, u.id) order by u.at desc, u.id desc), '[]'::jsonb) into v_rows
  from (
    select x.at, x.id, x.kind,
           x.j || jsonb_build_object('department', (select d.name from hrms.departments d where d.id = e.department_id)) as j
    from (
      -- Leave, work from home, late arrivals, corrections, employee-data changes.
      select r.submitted_at as at, r.id, r.kind::text as kind, r.state::text as state, r.employee_id,
             hrms.request_summary(r) as j
      from hrms.requests r
      where r.org_id = v_actor.org_id
        and r.employee_id <> v_actor.employee_id
        and r.state <> 'draft'
        and (p_kind is null or r.kind = p_kind or hrms.request_group(r.kind) = p_kind)
        and hrms.can_see_review(v_actor, r)
        -- What someone may only look at stays out of their to-do list; its own group shows it.
        and (p_kind is not null or p_state is not null or hrms.review_authority(v_actor, r) is not null)
        and (p_state is distinct from 'unpaid' or (r.kind = 'expense'
             and not exists (select 1 from hrms.expense_payments p where p.request_id = r.id)))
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
        and (p_kind is null or p_kind in ('outdoor', 'attendance'))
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
        and (p_kind is null or p_kind in ('punch_fix', 'attendance'))
    ) x
    join hrms.employees e on e.id = x.employee_id
    where case
        when p_state is null then x.state in ('submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending')
        when p_state = 'completed' then x.state in ('approved', 'rejected', 'cancelled')
        when p_state = 'unpaid' then x.state = 'approved' and x.kind = 'expense'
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

-- from 20261001200000_salary_sheets.sql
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
    'Employee ID', 'Name', 'Designation', 'Department', 'Team', 'Roles', 'Office', 'Shift', 'Status',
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
    'Team', 'Department', 'Manager', 'Members', 'Status'), 'rows', v_rows);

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

select hrms.apply_api_grants();
