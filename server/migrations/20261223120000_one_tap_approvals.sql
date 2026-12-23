-- Who may look at a request in the approvals page.
create or replace function hrms.can_see_review(p_actor hrms.actor, p_req hrms.requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_req.state <> 'draft' and hrms.review_authority(p_actor, p_req) is not null;
$$;

-- One-tap approvals. The approvals page shows everything needed to decide on
-- each card, and one call opens, locks and decides a request together.
--
-- Who may decide does not change (hrms.review_authority), a request that changed
-- since the card was drawn is refused (STALE_VERSION), and the history still
-- records both the opening and the decision. An Admin who approves a request
-- that is assigned to someone else no longer has to type a reason; "Approved by
-- Admin" is recorded. Rejecting always needs one.

create or replace function hrms.request_group(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind in ('leave', 'permission', 'comp_off') then 'time_off'
    when p_kind in ('late_excuse', 'correction', 'wfh', 'outdoor', 'punch_fix') then 'attendance'
    when p_kind = 'expense' then 'expenses'
    else 'people_pay' end;
$$;

-- A stored file as the card needs it: nothing for one that is gone.
create or replace function hrms.file_card(p_file_version_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', v.id, 'mime', coalesce(v.detected_mime, v.declared_mime), 'name', v.original_filename)
  from hrms.file_versions v where v.id = p_file_version_id and v.state in ('validated', 'published') and v.object_key is not null;
$$;

-- What a reviewer needs beside the summary, for one row of the list.
create or replace function hrms.review_card(p_actor hrms.actor, p_kind text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_req hrms.requests;
  v_payload jsonb;
  v_waiting boolean;
  v_type hrms.leave_types;
  v_out jsonb;
begin
  if p_kind = 'outdoor' then
    select jsonb_build_object('can_decide', o.status = 'pending',
      'payload', jsonb_build_object('punch_in_at', o.punch_in_at, 'punch_out_at', o.punch_out_at),
      'place', case when o.latitude is not null then jsonb_build_object('latitude', o.latitude, 'longitude', o.longitude) end,
      'files', coalesce((select jsonb_agg(f) from hrms.file_card(o.photo_file_version_id) f where f is not null), '[]'::jsonb),
      'decision_note', o.review_note) into v_out
    from hrms.outdoor_punch_requests o where o.id = p_id;
    return v_out;
  elsif p_kind = 'punch_fix' then
    select jsonb_build_object('can_decide', f.status = 'pending',
      'payload', jsonb_build_object('proposed_in_at', f.in_at, 'proposed_out_at', f.out_at),
      'files', '[]'::jsonb, 'decision_note', f.review_note) into v_out
    from hrms.punch_fix_requests f where f.id = p_id;
    return v_out;
  end if;

  select * into v_req from hrms.requests where id = p_id;
  select payload into v_payload from hrms.request_revisions where request_id = v_req.id and revision_no = v_req.current_revision;
  v_waiting := v_req.state in ('submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending');
  v_out := jsonb_build_object(
    'can_decide', v_waiting and hrms.review_authority(p_actor, v_req) is not null,
    'payload', v_payload - 'account_number', 'reason', v_payload ->> 'reason',
    'files', (select coalesce(jsonb_agg(f order by x.n), '[]'::jsonb)
              from (select v_payload ->> 'attachment_file_version_id' as id, 0 as n
                    union all select t.id, t.n::integer from jsonb_array_elements_text(
                      case jsonb_typeof(v_payload -> 'files') when 'array' then v_payload -> 'files' else '[]'::jsonb end)
                      with ordinality t(id, n)) x
              cross join lateral hrms.file_card(x.id::uuid) f where f is not null),
    -- Why the person wants to take it back, or why it was not approved.
    'ask_reason', case when v_req.state in ('withdrawal_pending', 'cancellation_pending') then
      (select ev.reason from hrms.approval_events ev where ev.request_id = v_req.id
         and ev.action in ('withdrawal_requested', 'cancellation_requested') order by ev.id desc limit 1) end,
    'decision_note', case when not v_waiting then
      (select ev.reason from hrms.approval_events ev where ev.request_id = v_req.id
         and ev.action in ('approved', 'rejected', 'returned') order by ev.id desc limit 1) end);
  if v_req.kind = 'leave' and v_waiting then
    select * into v_type from hrms.leave_types where id = v_req.leave_type_id;
    v_out := v_out || jsonb_build_object(
      'medical', v_type.attachment_class is not distinct from 'medical',
      'proof_missing', v_type.requires_attachment and v_payload ->> 'attachment_file_version_id' is null,
      'balance_left', case when v_type.paid then (
        select sum(av.available)::integer from hrms.leave_accounts acc
        cross join lateral hrms.allocation_availability(array[acc.id]) av
        where acc.employee_id = v_req.employee_id and acc.leave_type_id = v_req.leave_type_id
          and av.valid_from <= v_req.start_date and av.valid_to > v_req.start_date
          and acc.leave_year = hrms.leave_year_of((select o.leave_year_start_month from hrms.organizations o where o.id = v_req.org_id), v_req.start_date)) end,
      'attendance_conflicts', case when v_req.state in ('submitted', 'under_review')
        then hrms.leave_attendance_conflicts(v_req.employee_id, v_payload -> 'days') else 0 end);
  end if;
  return v_out;
end;
$$;

-- One request for the approvals page of its own: the card and the history.
-- Reading does not lock it; review_request checks the version instead.
create or replace function public.get_review_request(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
begin
  select * into v_req from hrms.requests where id = p_request_id;
  if not found or not hrms.can_see_review(v_actor, v_req) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'request.review_viewed', 'request', v_req.id,
    jsonb_build_object('revision', v_req.current_revision), 'access', v_req.employee_id);
  return hrms.ok(hrms.request_detail(v_req) || hrms.review_card(v_actor, v_req.kind, v_req.id), v_req.version);
end;
$$;

-- Decides a request as it was shown: approve, reject, or return for changes.
-- For someone who asked to take a request back, approve accepts that and
-- reject keeps the request.
create or replace function public.review_request(
  p_request_id uuid, p_decision text, p_reason text default null, p_expected_version integer default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_req hrms.requests;
  v_authority text;
  v_reason text := hrms.clean_text(p_reason, 1000);
begin
  if p_decision is null or p_decision not in ('approve', 'reject', 'return') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown decision');
  end if;
  select * into v_req from hrms.requests where id = p_request_id for update;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_req.employee_id = v_actor.employee_id then
    perform hrms.raise_error('SELF_APPROVAL_FORBIDDEN', 'You cannot decide your own request.');
  end if;
  v_authority := hrms.review_authority(v_actor, v_req);
  if v_authority is null then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_req.version is distinct from p_expected_version
     or v_req.state not in ('submitted', 'under_review', 'withdrawal_pending', 'cancellation_pending') then
    perform hrms.raise_error('STALE_VERSION', 'This request changed. Reload it before deciding.', null, true);
  end if;
  if p_decision <> 'approve' and v_reason is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'A reason is required.', '{"reason":"Required"}'::jsonb);
  end if;
  if v_authority = 'admin' then v_reason := coalesce(v_reason, 'Approved by Admin'); end if;

  if v_req.state in ('withdrawal_pending', 'cancellation_pending') then
    if p_decision = 'return' then
      perform hrms.raise_error('VALIDATION_FAILED', 'Approve or reject this one.');
    end if;
    if v_req.state = 'withdrawal_pending' then
      return public.resolve_withdrawal(v_req.id, p_decision = 'approve', v_reason, v_req.version);
    end if;
    return public.resolve_cancellation(v_req.id, p_decision = 'approve', v_reason, v_req.version);
  end if;
  if v_req.state = 'submitted' then
    perform public.open_request_for_review(v_req.id, case when v_authority = 'admin' then v_reason end);
    select * into v_req from hrms.requests where id = v_req.id;
  end if;
  return hrms.decide_request_core(v_actor, v_req.id, p_decision, v_reason, v_req.version);
end;
$$;

-- ------------------------------------------------ the list, with what each card needs

-- from 20261219120000_request_center.sql
create or replace function public.list_request_center(
  p_kind text default null,             -- a request kind, 'outdoor' / 'punch_fix', or a group (hrms.request_group)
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

-- from 20261219120000_request_center.sql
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
      and hrms.review_authority(v_actor, r) is not null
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

-- from 20261219110000_outdoor_punch_approval.sql
create or replace function public.internal_authorize_file_access(
  p_auth_user_id uuid, p_session_id uuid, p_email text, p_file_version_id uuid, p_purpose text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.resolve_actor(p_auth_user_id, p_session_id, p_email, 'business');
  v_ver hrms.file_versions;
  v_rec hrms.file_records;
  v_slip hrms.payslips;
  v_ok boolean := false;
  v_grant uuid;
  v_req hrms.requests;
  v_gone boolean;
begin
  if p_purpose not in ('view', 'download', 'review') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown purpose');
  end if;
  select * into v_ver from hrms.file_versions where id = p_file_version_id;
  if not found or v_ver.org_id <> v_actor.org_id then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_rec from hrms.file_records where id = v_ver.file_record_id;
  v_gone := v_ver.state in ('deleted', 'deletion_pending', 'archived');

  if v_rec.class = 'payslip' then
    if hrms.can_manage_payroll(v_actor) then
      v_ok := v_ver.state in ('validated', 'published', 'superseded') or v_gone;
    elsif v_rec.owner_employee_id = v_actor.employee_id then
      select * into v_slip from hrms.payslips where file_record_id = v_rec.id;
      -- Member window: by salary month (business period), never upload date.
      v_ok := (v_ver.state = 'published' or v_gone) and v_slip.current_file_version_id = v_ver.id
              and v_slip.salary_month >= hrms.payslip_window_start(v_actor.org_id)
              and v_slip.salary_month <= date_trunc('month', hrms.org_today(v_actor.org_id))::date;
    end if;
  elsif v_rec.class = 'avatar' then
    v_ok := v_ver.state = 'published';
  elsif v_rec.class = 'company_policy' then
    v_ok := v_ver.state = 'published' or hrms.is_admin(v_actor) or hrms.has_perm(v_actor, 'policy.draft');
  elsif v_rec.class = 'employee_document' then
    v_ok := (v_ver.state in ('validated', 'published') or v_gone) and (
              v_rec.owner_employee_id = v_actor.employee_id
              or hrms.has_perm(v_actor, 'hr.employees.view'));
  else
    -- Request attachments: owner, or whoever may see the request that carries
    -- this file now. Medical attachments additionally need the documents.medical
    -- grant (or Admin).
    if v_rec.owner_employee_id = v_actor.employee_id then
      v_ok := v_ver.state in ('validated', 'published');
    elsif exists (select 1 from hrms.outdoor_punch_requests op
                  where op.photo_file_version_id = v_ver.id and op.org_id = v_actor.org_id
                    and op.employee_id = v_rec.owner_employee_id
                    and (hrms.can_see_work(v_actor, op.employee_id) or hrms.is_hr_or_admin(v_actor))) then
      v_ok := v_ver.state in ('validated', 'published');
    else
      select r.* into v_req from hrms.requests r
      join hrms.request_revisions rv on rv.request_id = r.id and rv.revision_no = r.current_revision
      where r.employee_id = v_rec.owner_employee_id
        and (rv.payload ->> 'attachment_file_version_id' = v_ver.id::text or rv.payload -> 'files' ? v_ver.id::text)
        and r.state in ('submitted', 'under_review', 'approved', 'rejected', 'withdrawal_pending', 'cancellation_pending')
      limit 1;
      v_ok := v_req.id is not null and hrms.can_see_review(v_actor, v_req)
              and (v_rec.class <> 'medical_attachment' or hrms.is_admin(v_actor)
                   or hrms.has_perm(v_actor, 'documents.medical'));
    end if;
  end if;

  if not v_ok then
    perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'file.access_denied', 'file_version', v_ver.id,
      jsonb_build_object('class', v_rec.class, 'purpose', p_purpose), 'access', v_rec.owner_employee_id);
    perform hrms.raise_error('ACCESS_DENIED');
  end if;

  if v_gone or v_ver.object_key is null then
    return jsonb_build_object('available', false, 'reason', 'archived',
      'message', 'This file was archived locally. Contact HR for a copy.');
  end if;

  insert into hrms.file_access_grants (org_id, actor_id, file_version_id, purpose, link_ttl_seconds)
  values (v_actor.org_id, v_actor.employee_id, v_ver.id, p_purpose, 60)
  returning id into v_grant;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'file.access_granted', 'file_version', v_ver.id,
    jsonb_build_object('class', v_rec.class, 'purpose', p_purpose, 'grant_id', v_grant), 'access',
    v_rec.owner_employee_id);
  return jsonb_build_object('available', true, 'grant_id', v_grant, 'bucket', 'hrms-files',
    'object_key', v_ver.object_key, 'ttl_seconds', 60, 'mime', coalesce(v_ver.detected_mime, v_ver.declared_mime),
    'filename', v_ver.original_filename, 'size_bytes', v_ver.size_bytes);
end;
$$;

select hrms.apply_api_grants();
