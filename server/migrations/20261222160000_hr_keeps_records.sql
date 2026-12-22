-- Records are kept by HR and Admin.
--
--   * An employee can look at their profile, bank account and documents but not
--     change them. HR and Admin can change all of it, for anyone.
--   * Adding a person saves every detail at once: work, personal, bank, salary.
--   * HR and Admin can set the times of any day, and record or remove leave.
--   * Interns: university, student number and the last day. Pay stops there.
--   * An outdoor punch-in needs the photo and the place where it was taken.
--
-- Functions marked "from" are their latest versions with these rules added.

alter table hrms.employees
  add column employment_type text not null default 'employee' check (employment_type in ('employee', 'intern', 'contract')),
  add column university text check (char_length(university) <= 160),
  add column student_no text check (char_length(student_no) <= 60);

-- -------------------------------------------------- employees only look

-- from 20261001300000_employee_documents.sql
create or replace function hrms.can_upload(p_actor hrms.actor, p_class text, p_owner uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case p_class
    when 'payslip' then hrms.can_manage_payroll(p_actor)
    when 'avatar' then hrms.is_admin(p_actor) or hrms.has_perm(p_actor, 'hr.master_data')
    when 'employee_document' then hrms.is_admin(p_actor)
                                  or hrms.has_perm(p_actor, 'hr.master_data')
    when 'company_policy' then hrms.is_admin(p_actor) or hrms.has_perm(p_actor, 'policy.draft')
    else p_owner = p_actor.employee_id end;
$$;

-- from 20261001300000_employee_documents.sql
create or replace function hrms.can_edit_employee_document(p_actor hrms.actor, p_rec hrms.file_records)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_rec.class = 'employee_document' and p_rec.org_id = p_actor.org_id and p_rec.removed_at is null
     and (hrms.is_admin(p_actor) or hrms.has_perm(p_actor, 'hr.master_data'));
$$;

-- from 20260929100700_people_reports.sql
create or replace function public.update_my_profile(p_patch jsonb, p_expected_version integer) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_allowed text[] := array['personal_email', 'personal_phone', 'address', 'emergency_contact_name',
                            'emergency_contact_phone', 'date_of_birth'];
  v_key text;
begin
  if not hrms.is_hr_or_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your details are changed by HR or Admin.');
  end if;
  for v_key in select jsonb_object_keys(coalesce(p_patch, '{}'::jsonb)) loop
    if not (v_key = any(v_allowed)) then
      perform hrms.raise_error('ACCESS_DENIED', 'This field is managed by HR.',
        jsonb_build_object(v_key, 'Managed by HR'));
    end if;
  end loop;
  perform hrms.save_private_details(v_actor, v_actor.employee_id, p_patch, p_expected_version);
  return public.get_my_profile();
end;
$$;

-- from 20261003133000_profile_detail_approvals.sql
create or replace function public.save_profile_details_request(
  p_request_id uuid,
  p_patch jsonb,
  p_expected_private_version integer,
  p_expected_request_version integer,
  p_operation_key uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_class text := hrms.change_initiator_class(v_actor);
  v_patch jsonb := hrms.normalize_private_details_patch(p_patch);
  v_req hrms.requests;
  v_current_version integer;
  v_route jsonb;
  v_reviewer uuid;
  v_from text;
  v_payload jsonb;
  v_hash text;
  v_replay jsonb;
  v_result jsonb;
begin
  if not hrms.is_hr_or_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your details are changed by HR or Admin.');
  end if;
  v_hash := hrms.sha256_hex(concat_ws(
    '|', p_request_id, v_patch::text, p_expected_private_version,
    p_expected_request_version));
  v_replay := hrms.idem_claim(
    v_actor.employee_id, v_actor.org_id, 'profile-details.save',
    p_operation_key, v_hash);
  if v_replay is not null then return v_replay; end if;

  perform pg_advisory_xact_lock(
    hashtext('profile-details'), hashtext(v_actor.employee_id::text));
  select version into v_current_version
  from hrms.employee_private_details
  where employee_id = v_actor.employee_id;
  v_current_version := coalesce(v_current_version, 1);
  if p_expected_private_version is null or v_current_version <> p_expected_private_version then
    perform hrms.raise_error(
      'STALE_VERSION', 'These details changed. Reload and try again.', null, true);
  end if;

  if v_class = 'admin' then
    if p_request_id is not null then
      perform hrms.raise_error('REQUEST_LOCKED', 'Admin profile changes are applied immediately.');
    end if;
    perform hrms.save_private_details(
      v_actor, v_actor.employee_id, v_patch, p_expected_private_version);
    v_result := hrms.ok(
      jsonb_build_object('applied', true, 'approval_required', false),
      p_expected_private_version + 1);
    perform hrms.idem_complete(
      v_actor.employee_id, 'profile-details.save', p_operation_key, v_result);
    return v_result;
  end if;

  v_route := hrms.change_reviewer(v_actor.org_id, v_actor.employee_id, v_class);
  v_reviewer := nullif(v_route ->> 'reviewer_id', '')::uuid;
  v_payload := jsonb_build_object(
    'target_version', v_current_version,
    'patch', v_patch);

  if p_request_id is null then
    if exists (
      select 1 from hrms.requests
      where employee_id = v_actor.employee_id and kind = 'profile_details'
        and state in ('submitted', 'under_review', 'returned')) then
      perform hrms.raise_error(
        'REQUEST_LOCKED', 'A profile-details request is already pending.');
    end if;
    insert into hrms.requests (
      org_id, employee_id, target_employee_id, kind, state,
      assigned_reviewer_id, route_snapshot, submitted_at
    ) values (
      v_actor.org_id, v_actor.employee_id, v_actor.employee_id,
      'profile_details', 'submitted', v_reviewer,
      v_route || jsonb_build_object(
        'initiator_id', v_actor.employee_id,
        'target_employee_id', v_actor.employee_id,
        'change_category', 'profile_details'),
      now())
    returning * into v_req;
    insert into hrms.request_revisions (
      request_id, revision_no, payload, created_by
    ) values (v_req.id, 1, v_payload, v_actor.employee_id);
    perform hrms.request_event(
      v_req, 'submitted', v_actor.employee_id, null, null, 'submitted');
  else
    select * into v_req
    from hrms.requests where id = p_request_id for update;
    if not found or v_req.org_id <> v_actor.org_id
       or v_req.employee_id <> v_actor.employee_id
       or v_req.kind <> 'profile_details' then
      perform hrms.raise_error('ACCESS_DENIED');
    end if;
    if v_req.state not in ('submitted', 'returned') then
      perform hrms.raise_error(
        'REQUEST_LOCKED', 'This request can no longer be edited.');
    end if;
    if p_expected_request_version is null
       or v_req.version <> p_expected_request_version then
      perform hrms.raise_error(
        'STALE_VERSION', 'This request changed. Reload and try again.', null, true);
    end if;
    v_from := v_req.state;
    update hrms.requests set
      current_revision = current_revision + 1,
      version = version + 1,
      state = 'submitted',
      edited = true,
      assigned_reviewer_id = v_reviewer,
      locked_revision = null,
      submitted_at = now(),
      route_snapshot = v_route || jsonb_build_object(
        'initiator_id', v_actor.employee_id,
        'target_employee_id', v_actor.employee_id,
        'change_category', 'profile_details')
    where id = v_req.id returning * into v_req;
    insert into hrms.request_revisions (
      request_id, revision_no, payload, created_by
    ) values (
      v_req.id, v_req.current_revision, v_payload, v_actor.employee_id);
    perform hrms.request_event(
      v_req,
      case when v_from = 'returned' then 'resubmitted' else 'edited' end,
      v_actor.employee_id, null, v_from, 'submitted');
  end if;

  if v_reviewer is null then
    perform hrms.alert_missing_reviewer(v_req);
  else
    perform hrms.notify_request(
      v_req, v_reviewer, 'request.submitted',
      'Profile details to review',
      'An employee submitted profile details for approval.', true);
  end if;
  perform hrms.audit(
    v_actor.org_id, v_actor.employee_id,
    'employee.profile_details_submitted', 'request', v_req.id,
    jsonb_build_object(
      'revision', v_req.current_revision,
      'initiator_class', v_class,
      'fields', (select jsonb_agg(k order by k) from jsonb_object_keys(v_patch) k)),
    'business', v_actor.employee_id);

  v_result := hrms.ok(hrms.request_detail(v_req), v_req.version);
  perform hrms.idem_complete(
    v_actor.employee_id, 'profile-details.save', p_operation_key, v_result);
  return v_result;
end;
$$;

-- from 20261003134000_bank_detail_role_approvals.sql
create or replace function public.save_bank_details_request(
  p_request_id uuid, p_bank_name text, p_account_holder text, p_account_number text,
  p_ifsc text, p_reason text, p_attachment_file_version_id uuid,
  p_expected_version integer, p_operation_key uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_class text := hrms.change_initiator_class(v_actor);
  v_req hrms.requests;
  v_profile hrms.salary_profiles;
  v_bank text := hrms.clean_text(p_bank_name, 120);
  v_holder text := hrms.clean_text(p_account_holder, 200);
  v_digits text := regexp_replace(coalesce(p_account_number, ''), '\D', '', 'g');
  v_last4 text;
  v_ifsc text := nullif(upper(regexp_replace(coalesce(p_ifsc, ''), '\s', '', 'g')), '');
  v_reason text := hrms.clean_text(p_reason, 500);
  v_errors jsonb := '{}'::jsonb;
  v_change boolean;
  v_mode text;
  v_target_version integer;
  v_route jsonb;
  v_reviewer uuid;
  v_payload jsonb;
  v_previous jsonb;
  v_result jsonb;
  v_hash text;
  v_replay jsonb;
  v_from text;
  v_applied_version integer;
begin
  if not hrms.is_hr_or_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your details are changed by HR or Admin.');
  end if;
  v_hash := hrms.sha256_hex(concat_ws(
    '|', p_request_id, v_bank, v_holder, v_digits, v_ifsc,
    v_reason, p_attachment_file_version_id, p_expected_version));
  v_replay := hrms.idem_claim(
    v_actor.employee_id, v_actor.org_id, 'bank-details.save',
    p_operation_key, v_hash);
  if v_replay is not null then return v_replay; end if;

  perform pg_advisory_xact_lock(
    hashtext('bank-details'), hashtext(v_actor.employee_id::text));
  select * into v_profile
  from hrms.salary_profiles where employee_id = v_actor.employee_id;
  v_target_version := coalesce(v_profile.version, 1);
  v_change := found and v_profile.bank_status = 'approved';
  v_mode := case when v_change then 'change' else 'initial' end;

  if p_request_id is not null then
    select * into v_req from hrms.requests where id = p_request_id for update;
    if not found or v_req.employee_id <> v_actor.employee_id
       or v_req.kind <> 'bank_details' then
      perform hrms.raise_error('ACCESS_DENIED');
    end if;
    if v_req.state not in ('submitted', 'returned') then
      perform hrms.raise_error(
        'REQUEST_LOCKED', 'This request can no longer be edited.');
    end if;
    if v_req.version <> p_expected_version then
      perform hrms.raise_error(
        'STALE_VERSION', 'This request changed. Reload and try again.', null, true);
    end if;
    select payload into v_previous from hrms.request_revisions
    where request_id = v_req.id and revision_no = v_req.current_revision;
    v_mode := coalesce(v_previous ->> 'mode', v_mode);
    v_change := v_mode = 'change';
    p_attachment_file_version_id := coalesce(
      p_attachment_file_version_id,
      (v_previous ->> 'attachment_file_version_id')::uuid);
  elsif v_class <> 'admin' and exists (
    select 1 from hrms.requests
    where employee_id = v_actor.employee_id and kind = 'bank_details'
      and state in ('submitted', 'under_review', 'returned')) then
    perform hrms.raise_error(
      'REQUEST_LOCKED', 'A bank-details request is already pending.');
  end if;

  if v_bank is null then v_errors := v_errors || '{"bank_name":"Required"}'::jsonb; end if;
  if v_holder is null then v_errors := v_errors || '{"account_holder":"Required"}'::jsonb; end if;
  if length(v_digits) < 4 or length(v_digits) > 18 then
    v_errors := v_errors || '{"account_number":"Enter 4 to 18 digits"}'::jsonb;
  else
    v_last4 := right(v_digits, 4);
  end if;
  if v_ifsc is null or v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    v_errors := v_errors || '{"ifsc":"Use an IFSC like HDFC0001234"}'::jsonb;
  end if;
  if v_change and v_reason is null then
    v_errors := v_errors || '{"reason":"Explain why the approved account must change"}'::jsonb;
  end if;
  if p_attachment_file_version_id is null then
    v_errors := v_errors || '{"attachment":"Upload bank proof"}'::jsonb;
  elsif not exists (
    select 1
    from hrms.file_versions fv
    join hrms.file_records fr on fr.id = fv.file_record_id
    where fv.id = p_attachment_file_version_id
      and fr.org_id = v_actor.org_id
      and fr.owner_employee_id = v_actor.employee_id
      and fr.class = 'correction_attachment'
      and fr.current_version_id = fv.id
      and fv.state in ('validated', 'published')) then
    v_errors := v_errors || '{"attachment":"Upload the proof again"}'::jsonb;
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error(
      'VALIDATION_FAILED', 'Please check the bank details.', v_errors);
  end if;

  v_payload := jsonb_build_object(
    'mode', v_mode,
    'target_version', v_target_version,
    'bank_name', v_bank,
    'account_holder', v_holder,
    'account_last4', v_last4,
    'ifsc', v_ifsc,
    'reason', v_reason,
    'attachment_file_version_id', p_attachment_file_version_id);

  if v_class = 'admin' then
    if p_request_id is not null then
      perform hrms.raise_error(
        'REQUEST_LOCKED', 'Admin bank changes are applied immediately.');
    end if;
    v_applied_version := hrms.apply_bank_values(
      v_actor, v_actor.employee_id, v_payload, null);
    v_result := hrms.ok(
      jsonb_build_object(
        'applied', true, 'approval_required', false,
        'bank_status', 'approved', 'account_last4', v_last4),
      v_applied_version);
    perform hrms.idem_complete(
      v_actor.employee_id, 'bank-details.save', p_operation_key, v_result);
    return v_result;
  end if;

  v_route := hrms.change_reviewer(v_actor.org_id, v_actor.employee_id, v_class);
  v_reviewer := nullif(v_route ->> 'reviewer_id', '')::uuid;
  if p_request_id is null then
    insert into hrms.requests (
      org_id, employee_id, target_employee_id, kind, state,
      assigned_reviewer_id, route_snapshot, submitted_at
    ) values (
      v_actor.org_id, v_actor.employee_id, v_actor.employee_id,
      'bank_details', 'submitted', v_reviewer,
      v_route || jsonb_build_object(
        'mode', v_mode,
        'initiator_id', v_actor.employee_id,
        'target_employee_id', v_actor.employee_id,
        'change_category', 'bank_details'),
      now())
    returning * into v_req;
    insert into hrms.request_revisions (
      request_id, revision_no, payload, created_by
    ) values (v_req.id, 1, v_payload, v_actor.employee_id);
    perform hrms.request_event(
      v_req, 'submitted', v_actor.employee_id, null, null, 'submitted');
  else
    v_from := v_req.state;
    update hrms.requests set
      current_revision = current_revision + 1,
      version = version + 1,
      state = 'submitted',
      edited = true,
      assigned_reviewer_id = v_reviewer,
      locked_revision = null,
      submitted_at = now(),
      route_snapshot = v_route || jsonb_build_object(
        'mode', v_mode,
        'initiator_id', v_actor.employee_id,
        'target_employee_id', v_actor.employee_id,
        'change_category', 'bank_details')
    where id = v_req.id returning * into v_req;
    insert into hrms.request_revisions (
      request_id, revision_no, payload, created_by
    ) values (
      v_req.id, v_req.current_revision, v_payload, v_actor.employee_id);
    perform hrms.request_event(
      v_req,
      case when v_from = 'returned' then 'resubmitted' else 'edited' end,
      v_actor.employee_id, null, v_from, 'submitted');
  end if;

  if v_reviewer is null then
    perform hrms.alert_missing_reviewer(v_req);
  else
    perform hrms.notify_request(
      v_req, v_reviewer, 'request.submitted',
      'Bank details to review',
      'An employee submitted bank details for approval.', true);
  end if;
  perform hrms.audit(
    v_actor.org_id, v_actor.employee_id,
    'salary.bank_details_submitted', 'request', v_req.id,
    jsonb_build_object(
      'mode', v_mode,
      'revision', v_req.current_revision,
      'initiator_class', v_class),
    'business', v_actor.employee_id);

  v_result := hrms.ok(hrms.request_detail(v_req), v_req.version);
  perform hrms.idem_complete(
    v_actor.employee_id, 'bank-details.save', p_operation_key, v_result);
  return v_result;
end;
$$;

-- from 20261001400000_company_policy_manage.sql
create or replace function public.list_my_documents() returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
begin
  return hrms.ok(jsonb_build_object(
    'company', (select coalesce(jsonb_agg(jsonb_build_object(
                  'record_id', r.id, 'title', r.title, 'document_date', r.document_date,
                  'file_version_id', v.id, 'version_no', v.version_no, 'published_at', v.published_at,
                  'mime', coalesce(v.detected_mime, v.declared_mime), 'size_bytes', v.size_bytes,
                  'can_edit', hrms.can_edit_document(v_actor, r))
                  order by v.published_at desc), '[]'::jsonb)
                from hrms.file_records r join hrms.file_versions v on v.id = r.current_version_id
                where r.org_id = v_actor.org_id and r.class = 'company_policy' and r.removed_at is null
                  and v.state = 'published'),
    'mine', (select coalesce(jsonb_agg(jsonb_build_object(
               'record_id', r.id, 'title', r.title, 'class', r.class, 'document_date', r.document_date,
               'file_version_id', v.id, 'version_no', v.version_no, 'state', v.state,
               'mime', coalesce(v.detected_mime, v.declared_mime), 'size_bytes', v.size_bytes,
               'created_at', v.created_at, 'added_by_me', r.created_by = v_actor.employee_id,
               'can_edit', hrms.can_edit_employee_document(v_actor, r)) order by v.created_at desc), '[]'::jsonb)
             from hrms.file_records r
             join lateral (select * from hrms.file_versions fv where fv.file_record_id = r.id
                           order by fv.version_no desc limit 1) v on true
             where r.owner_employee_id = v_actor.employee_id and r.class = 'employee_document'
               and r.removed_at is null
               and v.state in ('validated', 'published', 'archived', 'deleted')),
    'count', hrms.live_document_count(v_actor.employee_id),
    'limit', hrms.employee_document_limit(),
    'title_max', hrms.employee_document_title_max(),
    'can_upload', hrms.can_upload(v_actor, 'employee_document', v_actor.employee_id),
    'can_publish_policy', hrms.is_admin(v_actor) or hrms.has_perm(v_actor, 'policy.draft')));
end;
$$;

-- ------------------------------------------------- HR and Admin edit it all

-- from 20260929100700_people_reports.sql
create or replace function public.get_employee(p_employee_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_emp hrms.employees;
  v_today date := hrms.org_today(v_actor.org_id);
  v_private hrms.employee_private_details;
begin
  if not hrms.can_view_hr(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_emp from hrms.employees where id = p_employee_id and org_id = v_actor.org_id;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_private from hrms.employee_private_details where employee_id = v_emp.id;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'employee.viewed', 'employee', v_emp.id, null, 'access', v_emp.id);
  return hrms.ok(hrms.employee_card(v_emp, v_today) || jsonb_build_object(
    'employment_type', v_emp.employment_type, 'university', v_emp.university, 'student_no', v_emp.student_no,
    'review_date', (v_emp.join_date + interval '6 months')::date,
    'status', v_emp.status, 'provisioning_state', v_emp.provisioning_state, 'join_date', v_emp.join_date,
    'end_date', v_emp.end_date, 'must_change_password', v_emp.must_change_password,
    'credential_hold', v_emp.credential_hold_operation_id is not null, 'alias_anomaly_at', v_emp.alias_anomaly_at,
    'roles', to_jsonb(hrms.employee_roles(v_emp.id)),
    'permissions', (select coalesce(jsonb_agg(g.permission), '[]'::jsonb) from hrms.permission_grants g
                    where g.employee_id = v_emp.id and g.revoked_at is null),
    'private', jsonb_build_object('personal_email', v_private.personal_email, 'personal_phone', v_private.personal_phone,
      'address', v_private.address, 'emergency_contact_name', v_private.emergency_contact_name,
      'emergency_contact_phone', v_private.emergency_contact_phone, 'date_of_birth', v_private.date_of_birth,
      'version', v_private.version),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('team', t.name, 'team_id', t.id, 'from', m.effective_from,
                'to', m.effective_to, 'reason', m.reason) order by m.effective_from desc), '[]'::jsonb)
              from hrms.team_memberships m join hrms.teams t on t.id = m.team_id where m.employee_id = v_emp.id),
    'offices', (select coalesce(jsonb_agg(jsonb_build_object('office', o.name, 'office_id', o.id, 'from', a.effective_from,
                  'to', a.effective_to) order by a.effective_from desc), '[]'::jsonb)
                from hrms.office_assignments a join hrms.offices o on o.id = a.office_id where a.employee_id = v_emp.id),
    'shifts', (select coalesce(jsonb_agg(jsonb_build_object('shift', s.name, 'shift_id', s.id, 'from', a.effective_from,
                 'to', a.effective_to) order by a.effective_from desc), '[]'::jsonb)
               from hrms.shift_assignments a join hrms.shifts s on s.id = a.shift_id where a.employee_id = v_emp.id),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'platform', d.platform, 'label', d.device_label,
                  'attestation_level', d.attestation_level, 'registered_at', d.registered_at,
                  'last_used_at', d.last_used_at, 'revoked_at', d.revoked_at, 'revoke_reason', d.revoke_reason)
                  order by d.registered_at desc), '[]'::jsonb)
                from hrms.devices d where d.employee_id = v_emp.id),
    'can_manage_payroll', hrms.can_manage_payroll(v_actor),
    'can_edit', hrms.can_master_data(v_actor),
    'version', v_emp.version), v_emp.version);
end;
$$;

-- from 20261003133000_profile_detail_approvals.sql
create or replace function public.get_my_profile() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_emp hrms.employees;
  v_today date := hrms.org_today(v_actor.org_id);
  v_private hrms.employee_private_details;
begin
  select * into v_emp from hrms.employees where id = v_actor.employee_id;
  select * into v_private from hrms.employee_private_details where employee_id = v_emp.id;
  return hrms.ok(hrms.employee_card(v_emp, v_today) || jsonb_build_object(
    'employment_type', v_emp.employment_type, 'university', v_emp.university, 'student_no', v_emp.student_no,
    'review_date', (v_emp.join_date + interval '6 months')::date,
    'join_date', v_emp.join_date, 'end_date', v_emp.end_date, 'status', v_emp.status,
    'roles', to_jsonb(v_actor.roles),
    'manager', (select jsonb_build_object('id', e.id, 'name', e.full_name, 'code', e.employee_code)
                from hrms.employees e
                where e.id = hrms.manager_of_team_on(hrms.team_on(v_emp.id, v_today), v_today)),
    'office', (select jsonb_build_object('id', o.id, 'name', o.name) from hrms.office_assignments a
               join hrms.offices o on o.id = a.office_id
               where a.employee_id = v_emp.id and daterange(a.effective_from, a.effective_to, '[)') @> v_today),
    'shift', (select jsonb_build_object('id', s.id, 'name', s.name, 'start_local', v.start_local, 'end_local', v.end_local,
                                        'lunch_paid', v.lunch_paid, 'lunch_start_local', v.lunch_start_local,
                                        'lunch_end_local', v.lunch_end_local, 'grace_seconds', v.grace_seconds,
                                        'weekly_mask', v.weekly_mask)
              from hrms.shift_assignments a join hrms.shifts s on s.id = a.shift_id
              join lateral (select * from hrms.shift_versions sv where sv.shift_id = s.id and sv.state = 'published'
                            and sv.effective_from <= v_today order by sv.effective_from desc limit 1) v on true
              where a.employee_id = v_emp.id and daterange(a.effective_from, a.effective_to, '[)') @> v_today),
    'private', jsonb_build_object(
      'personal_email', v_private.personal_email,
      'personal_phone', v_private.personal_phone,
      'address', v_private.address,
      'emergency_contact_name', v_private.emergency_contact_name,
      'emergency_contact_phone', v_private.emergency_contact_phone,
      'date_of_birth', v_private.date_of_birth,
      'version', coalesce(v_private.version, 1)),
    'profile_request', (
      select jsonb_build_object(
        'id', r.id, 'state', r.state, 'version', r.version,
        'submitted_at', r.submitted_at,
        'reviewer_assigned', r.assigned_reviewer_id is not null)
      from hrms.requests r
      where r.employee_id = v_emp.id and r.kind = 'profile_details'
        and r.state in ('submitted', 'under_review', 'returned')
      order by r.created_at desc limit 1),
    'version', v_emp.version));
end;
$$;

-- from 20260929100700_people_reports.sql
create or replace function public.update_employee(p_employee_id uuid, p_patch jsonb, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_emp hrms.employees;
  v_before jsonb;
  v_end date;
  v_last date;
begin
  if not hrms.can_master_data(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_emp from hrms.employees where id = p_employee_id and org_id = v_actor.org_id for update;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_emp.version <> p_expected_version then
    perform hrms.raise_error('STALE_VERSION', 'This profile changed. Reload and try again.', null, true);
  end if;
  if p_patch ? 'department_id' and nullif(p_patch ->> 'department_id', '') is not null and not exists (
       select 1 from hrms.departments where id = (p_patch ->> 'department_id')::uuid and org_id = v_actor.org_id) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Unknown department.', '{"department_id":"Unknown"}'::jsonb);
  end if;
  if p_patch ? 'full_name' and hrms.clean_text(p_patch ->> 'full_name', 200) is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'Name is required.', '{"full_name":"Required"}'::jsonb);
  end if;
  if p_patch ? 'employment_type' and coalesce(p_patch ->> 'employment_type', '') not in ('employee', 'intern', 'contract') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose the kind of employment.', '{"employment_type":"Required"}'::jsonb);
  end if;
  v_end := case when p_patch ? 'end_date' then nullif(p_patch ->> 'end_date', '')::date else v_emp.end_date end;
  if v_emp.status = 'inactive' and v_end is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'Someone who left needs a last day.', '{"end_date":"Required"}'::jsonb);
  end if;
  v_before := jsonb_build_object('end_date', v_emp.end_date, 'employment_type', v_emp.employment_type, 'full_name', v_emp.full_name, 'designation', v_emp.designation,
    'department_id', v_emp.department_id, 'business_email', v_emp.business_email,
    'business_phone', v_emp.business_phone, 'join_date', v_emp.join_date);
  update hrms.employees set
    full_name = coalesce(hrms.clean_text(p_patch ->> 'full_name', 200), full_name),
    designation = case when p_patch ? 'designation' then hrms.clean_text(p_patch ->> 'designation', 120) else designation end,
    department_id = case when p_patch ? 'department_id' then nullif(p_patch ->> 'department_id', '')::uuid else department_id end,
    business_email = case when p_patch ? 'business_email' then hrms.clean_text(p_patch ->> 'business_email', 200) else business_email end,
    business_phone = case when p_patch ? 'business_phone' then hrms.clean_text(p_patch ->> 'business_phone', 40) else business_phone end,
    join_date = coalesce((p_patch ->> 'join_date')::date, join_date),
    end_date = v_end,
    employment_type = coalesce(p_patch ->> 'employment_type', employment_type),
    university = case when p_patch ? 'university' then hrms.clean_text(p_patch ->> 'university', 160) else university end,
    student_no = case when p_patch ? 'student_no' then hrms.clean_text(p_patch ->> 'student_no', 60) else student_no end,
    version = version + 1, updated_by = v_actor.employee_id
  where id = v_emp.id
  returning * into v_emp;
  if v_emp.end_date is not null and v_emp.end_date < v_emp.join_date then
    perform hrms.raise_error('VALIDATION_FAILED', 'Join date must be before the end date.', '{"join_date":"After end date","end_date":"Before the join date"}'::jsonb);
  end if;
  if v_emp.end_date is distinct from (v_before ->> 'end_date')::date then
    -- Days planned after the last day go away (or come back).
    select greatest(max(shift_date), hrms.org_today(v_actor.org_id) + 1) into v_last
    from hrms.work_schedule_instances where employee_id = v_emp.id;
    perform hrms.refresh_future_instances(v_actor.org_id, array[v_emp.id], hrms.org_today(v_actor.org_id) + 1, v_last);
  end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'employee.updated', 'employee', v_emp.id,
    jsonb_build_object('before', v_before, 'patch', p_patch), 'business', v_emp.id);
  return public.get_employee(v_emp.id);
end;
$$;

-- The bank account of anyone. Only the last 4 digits are stored, as before.
create or replace function public.set_employee_bank(
  p_employee_id uuid, p_bank_name text, p_account_holder text, p_account_number text, p_ifsc text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_bank text := hrms.clean_text(p_bank_name, 120);
  v_holder text := hrms.clean_text(p_account_holder, 200);
  v_digits text := regexp_replace(coalesce(p_account_number, ''), '\D', '', 'g');
  v_ifsc text := nullif(upper(regexp_replace(coalesce(p_ifsc, ''), '\s', '', 'g')), '');
  v_errors jsonb := '{}'::jsonb;
  v_guard text := coalesce(current_setting('hrms.bank_approval_apply', true), '');
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own bank account is changed by an Admin.');
  end if;
  if not exists (select 1 from hrms.employees where id = p_employee_id and org_id = v_actor.org_id) then
    perform hrms.raise_error('NOT_FOUND', 'That employee was not found.');
  end if;
  if v_bank is null then v_errors := v_errors || '{"bank_name":"Required"}'; end if;
  if v_holder is null then v_errors := v_errors || '{"account_holder":"Required"}'; end if;
  if length(v_digits) not between 4 and 18 then v_errors := v_errors || '{"account_number":"Enter 4 to 18 digits"}'; end if;
  if v_ifsc is null or v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then v_errors := v_errors || '{"ifsc":"Use an IFSC like HDFC0001234"}'; end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the bank details.', v_errors);
  end if;
  insert into hrms.salary_profiles (employee_id, org_id, updated_by)
  values (p_employee_id, v_actor.org_id, v_actor.employee_id) on conflict (employee_id) do nothing;
  perform set_config('hrms.bank_approval_apply', 'on', true);
  update hrms.salary_profiles set bank_name = v_bank, account_holder = v_holder, account_last4 = right(v_digits, 4),
    ifsc = v_ifsc, bank_status = 'approved', bank_proof_file_version_id = null, bank_approved_at = now(),
    bank_approved_by = v_actor.employee_id, updated_by = v_actor.employee_id, version = version + 1
  where employee_id = p_employee_id;
  perform set_config('hrms.bank_approval_apply', v_guard, true);
  update hrms.sheet_sync set sync_requested_at = now() where org_id = v_actor.org_id and enabled;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.bank_details_updated', 'employee', p_employee_id,
    jsonb_build_object('bank_name', v_bank, 'account_last4', right(v_digits, 4)), 'business', p_employee_id);
  return hrms.ok(jsonb_build_object('account_last4', right(v_digits, 4)));
end;
$$;

-- All details of a new person in one go: everything is saved, or nothing.
create or replace function public.save_onboarding(p_employee_id uuid, p_details jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_emp hrms.employees;
  v_bank jsonb := coalesce(p_details -> 'bank', '{}'::jsonb);
  v_version integer;
begin
  if not hrms.can_master_data(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_emp from hrms.employees where id = p_employee_id and org_id = v_actor.org_id;
  if not found then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if coalesce(p_details -> 'work', '{}'::jsonb) <> '{}'::jsonb then
    perform public.update_employee(v_emp.id, p_details -> 'work', v_emp.version);
  end if;
  if coalesce(p_details -> 'private', '{}'::jsonb) <> '{}'::jsonb then
    insert into hrms.employee_private_details (employee_id, org_id) values (v_emp.id, v_actor.org_id)
    on conflict (employee_id) do nothing;
    select version into v_version from hrms.employee_private_details where employee_id = v_emp.id;
    perform public.update_private_details(v_emp.id, p_details -> 'private', coalesce(v_version, 0));
  end if;
  if nullif(p_details ->> 'monthly_salary', '') is not null then
    perform public.set_employee_salary(v_emp.id,
      jsonb_build_object('monthly_salary', p_details ->> 'monthly_salary', 'effective_from', v_emp.join_date),
      'Joining salary', coalesce((select version from hrms.salary_profiles where employee_id = v_emp.id), 0));
  end if;
  if v_bank <> '{}'::jsonb then
    perform public.set_employee_bank(v_emp.id, v_bank ->> 'bank_name', v_bank ->> 'account_holder',
                                     v_bank ->> 'account_number', v_bank ->> 'ifsc');
  end if;
  return hrms.ok(jsonb_build_object('employee_id', v_emp.id));
end;
$$;

create or replace function hrms.require_hr_for(p_employee_id uuid) returns hrms.actor
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
begin
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own attendance and leave are changed by someone else in HR, or an Admin.');
  end if;
  if not exists (select 1 from hrms.employees where id = p_employee_id and org_id = v_actor.org_id) then
    perform hrms.raise_error('NOT_FOUND', 'That employee was not found.');
  end if;
  return v_actor;
end;
$$;

-- Sets the punch-in and punch-out of any past day (or today). Machine punches
-- stay as they were recorded; empty times bring them back.
create or replace function public.set_attendance_day(
  p_employee_id uuid, p_date date, p_in_time text, p_out_time text, p_reason text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_for(p_employee_id);
  v_reason text := hrms.clean_text(p_reason, 300);
  v_inst hrms.work_schedule_instances;
  v_sess hrms.attendance_sessions;
  v_day hrms.device_attendance_days;
  v_in_t time;
  v_out_t time;
  v_in timestamptz;
  v_out timestamptz;
  v_today date := hrms.org_today(v_actor.org_id);
begin
  begin
    v_in_t := nullif(btrim(coalesce(p_in_time, '')), '')::time;
    v_out_t := nullif(btrim(coalesce(p_out_time, '')), '')::time;
  exception when others then
    perform hrms.raise_error('VALIDATION_FAILED', 'Enter times like 10:00.');
  end;
  if v_reason is null or char_length(v_reason) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Give a reason.', '{"reason":"Required"}'::jsonb);
  end if;
  if p_date is null or p_date > v_today then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose today or an earlier day.', '{"date":"Not a past day"}'::jsonb);
  end if;
  perform hrms.device_lock_org(v_actor.org_id);
  perform hrms.ensure_schedule_instances(v_actor.org_id, array[p_employee_id], p_date, p_date);
  select * into v_inst from hrms.work_schedule_instances where employee_id = p_employee_id and shift_date = p_date;
  if not found then
    perform hrms.raise_error('VALIDATION_FAILED', 'This person has no shift on that day.', '{"date":"No shift"}'::jsonb);
  end if;
  select * into v_sess from hrms.attendance_sessions where schedule_instance_id = v_inst.id for update;
  select * into v_day from hrms.device_attendance_days
  where org_id = v_actor.org_id and employee_id = p_employee_id and local_date = p_date for update;

  if v_in_t is null and v_out_t is null then
    if v_sess.id is not null then
      perform hrms.raise_error('VALIDATION_FAILED', 'Enter the punch-in time.', '{"in_time":"Required"}'::jsonb);
    end if;
    if v_day.corrected_in_at is null and v_day.corrected_out_at is null then
      perform hrms.raise_error('VALIDATION_FAILED', 'Enter the punch-in time.', '{"in_time":"Required"}'::jsonb);
    end if;
    if v_day.scan_count = 0 then
      delete from hrms.device_attendance_days
      where org_id = v_actor.org_id and employee_id = p_employee_id and local_date = p_date;
    else
      update hrms.device_attendance_days set corrected_in_at = null, corrected_out_at = null, correction_reason = null,
        corrected_by = null, corrected_at = null
      where org_id = v_actor.org_id and employee_id = p_employee_id and local_date = p_date;
      perform hrms.device_refresh_day(v_actor.org_id, p_employee_id, p_date);
    end if;
  else
    if v_in_t is null then
      perform hrms.raise_error('VALIDATION_FAILED', 'Enter the punch-in time.', '{"in_time":"Required"}'::jsonb);
    end if;
    if v_out_t is null and p_date < v_today then
      perform hrms.raise_error('VALIDATION_FAILED', 'Enter the punch-out time.', '{"out_time":"Required"}'::jsonb);
    end if;
    v_in := (p_date + v_in_t) at time zone v_inst.timezone;
    v_out := (p_date + v_out_t) at time zone v_inst.timezone;
    -- A night shift ends on the next day.
    if v_out <= v_in and (v_inst.end_at at time zone v_inst.timezone)::date > p_date then v_out := v_out + interval '1 day'; end if;
    if v_out <= v_in then
      perform hrms.raise_error('VALIDATION_FAILED', 'The punch-out must be after the punch-in.', '{"out_time":"Before the punch-in"}'::jsonb);
    end if;
    if greatest(v_in, v_out) > now() + interval '1 minute' then
      perform hrms.raise_error('VALIDATION_FAILED', 'That time has not happened yet.', '{"out_time":"In the future"}'::jsonb);
    end if;
    if hrms.approved_leave_slots(p_employee_id, p_date) = 3 then
      perform hrms.raise_error('CONFLICT', 'This day is approved leave. Remove the leave first.');
    end if;
    if v_sess.id is not null then
      if v_out is null then
        perform hrms.raise_error('VALIDATION_FAILED', 'Enter the punch-out time.', '{"out_time":"Required"}'::jsonb);
      end if;
      insert into hrms.attendance_adjustments (org_id, employee_id, session_id, revision, based_on_revision,
        effective_in_at, effective_out_at, approved_by, reason)
      values (v_actor.org_id, p_employee_id, v_sess.id, v_sess.effective_revision + 1, v_sess.effective_revision,
              v_in, v_out, v_actor.employee_id, v_reason);
      update hrms.attendance_sessions
         set effective_in_at = v_in, effective_out_at = v_out, state = 'closed', needs_correction_reason = null,
             effective_source = case when in_event_id is null and out_event_id is null then 'manual' else 'mixed' end,
             effective_revision = effective_revision + 1, version = version + 1
       where id = v_sess.id;
    else
      insert into hrms.device_attendance_days as d (org_id, employee_id, local_date, first_in_at, corrected_in_at,
        corrected_out_at, correction_reason, corrected_by, corrected_at, out_at, out_source, worked_minutes)
      values (v_actor.org_id, p_employee_id, p_date, v_in, v_in, v_out, v_reason, v_actor.employee_id, now(), v_out,
              case when v_out is not null then 'hr' end, floor(extract(epoch from (v_out - v_in)) / 60)::integer)
      on conflict (org_id, employee_id, local_date) do update set
        first_in_at = case when d.scan_count = 0 then excluded.first_in_at else d.first_in_at end,
        corrected_in_at = excluded.corrected_in_at, corrected_out_at = excluded.corrected_out_at,
        correction_reason = excluded.correction_reason, corrected_by = excluded.corrected_by, corrected_at = now(),
        out_at = excluded.out_at, out_source = excluded.out_source, worked_minutes = excluded.worked_minutes,
        updated_at = now();
      perform hrms.device_refresh_day(v_actor.org_id, p_employee_id, p_date);
    end if;
  end if;

  perform hrms.mark_exports_stale(v_actor.org_id, p_date, p_date, 'Attendance changed after the export');
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'attendance_day.set', 'employee', p_employee_id,
    jsonb_build_object('date', p_date, 'in_at', v_in, 'out_at', v_out, 'reason', v_reason,
      'before', jsonb_build_object('in_at', coalesce(v_sess.effective_in_at, v_day.corrected_in_at, v_day.first_in_at),
                                   'out_at', coalesce(v_sess.effective_out_at, v_day.out_at))), 'business', p_employee_id);
  if p_employee_id <> v_actor.employee_id then
    perform hrms.notify(v_actor.org_id, p_employee_id, 'attendance.day_changed',
      'Attendance changed for ' || to_char(p_date, 'FMDD Mon'), v_reason, '/attendance/day?date=' || p_date::text);
  end if;
  return hrms.ok(jsonb_build_object('date', p_date, 'in_at', v_in, 'out_at', v_out));
end;
$$;

-- HR or Admin records leave for someone: approved at once. p_half is AM
-- (morning shift off), PM (afternoon shift off) or empty for whole days.
create or replace function public.record_leave(
  p_employee_id uuid, p_leave_type_id uuid, p_start_date date, p_end_date date, p_half text, p_reason text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_for(p_employee_id);
  v_type hrms.leave_types;
  v_req hrms.requests;
  v_calc jsonb;
  v_slot text := coalesce(nullif(upper(btrim(p_half)), ''), 'FULL');
  v_end date := case when coalesce(nullif(btrim(p_half), ''), 'FULL') = 'FULL' then coalesce(p_end_date, p_start_date) else p_start_date end;
  v_reason text := hrms.clean_text(p_reason, 1000);
begin
  select * into v_type from hrms.leave_types where id = p_leave_type_id and org_id = v_actor.org_id and active;
  if not found then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose the kind of leave.', '{"leave_type_id":"Required"}'::jsonb);
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Give a reason.', '{"reason":"Required"}'::jsonb);
  end if;
  v_calc := hrms.compute_leave_days(v_actor.org_id, p_employee_id, v_type, p_start_date, v_end, v_slot, v_slot);
  if v_calc -> 'errors' <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the dates.', v_calc -> 'errors');
  end if;
  if exists (select 1 from hrms.leave_day_slots s where s.employee_id = p_employee_id
             and s.day between p_start_date and v_end and s.state = 'reserved') then
    perform hrms.raise_error('CONFLICT', 'They already asked for leave on these days. Approve or reject that request.');
  end if;
  if hrms.leave_attendance_conflicts(p_employee_id, v_calc -> 'days') > 0 then
    perform hrms.raise_error('LEAVE_ATTENDANCE_CONFLICT', 'They punched in on one of these days.');
  end if;
  insert into hrms.requests (org_id, employee_id, kind, state, leave_type_id, start_date, end_date, units)
  values (v_actor.org_id, p_employee_id, 'leave', 'draft', v_type.id, p_start_date, v_end, (v_calc ->> 'units')::integer)
  returning * into v_req;
  insert into hrms.request_revisions (request_id, revision_no, payload, created_by)
  values (v_req.id, 1, jsonb_build_object(
    'leave_type_id', v_type.id, 'leave_type_code', v_type.code, 'leave_type_name', v_type.name,
    'start_date', p_start_date, 'end_date', v_end, 'start_slot', v_slot, 'end_slot', v_slot,
    'reason', v_reason, 'attachment_file_version_id', null,
    'units', (v_calc ->> 'units')::integer, 'days', v_calc -> 'days'), v_actor.employee_id);
  perform hrms.reserve_leave(v_actor.org_id, p_employee_id, v_req.id, 1, v_type, v_calc -> 'days');
  perform hrms.debit_request(v_req.id, 1, v_actor.employee_id);
  update hrms.requests set state = 'approved', submitted_at = now(), decided_at = now(), decided_by = v_actor.employee_id,
    approved_revision = 1, assigned_reviewer_id = null, route_snapshot = jsonb_build_object('mode', 'recorded_by_hr'),
    version = version + 1
  where id = v_req.id returning * into v_req;
  perform hrms.request_event(v_req, 'auto_approved', v_actor.employee_id, v_reason, 'draft', 'approved');
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'leave.recorded', 'request', v_req.id,
    jsonb_build_object('leave_type', v_type.code, 'start_date', p_start_date, 'end_date', v_end, 'half', v_slot,
                       'units', v_req.units, 'reason', v_reason), 'business', p_employee_id);
  if p_employee_id <> v_actor.employee_id then
    perform hrms.notify_request(v_req, p_employee_id, 'request.approved', v_type.name || ' recorded by HR',
      hrms.fmt_day_range(p_start_date, v_end), false);
  end if;
  return hrms.ok(jsonb_build_object('request_id', v_req.id, 'units', v_req.units));
end;
$$;

-- Takes an approved leave back; its days return to the balance.
create or replace function public.remove_leave(p_request_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor;
  v_req hrms.requests;
  v_from text;
  v_reason text := hrms.clean_text(p_reason, 1000);
begin
  select * into v_req from hrms.requests where id = p_request_id and kind = 'leave' for update;
  if not found then perform hrms.require_hr_admin(); perform hrms.raise_error('NOT_FOUND', 'That leave was not found.'); end if;
  v_actor := hrms.require_hr_for(v_req.employee_id);
  if v_req.state not in ('approved', 'cancellation_pending') then
    perform hrms.raise_error('CONFLICT', 'This leave is not approved, so there is nothing to remove.');
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Give a reason.', '{"reason":"Required"}'::jsonb);
  end if;
  v_from := v_req.state;
  perform hrms.credit_back_request(v_req.id, v_req.approved_revision, v_actor.employee_id);
  update hrms.requests set state = 'cancelled', version = version + 1, decided_at = now(), decided_by = v_actor.employee_id
  where id = v_req.id returning * into v_req;
  perform hrms.request_event(v_req, 'cancellation_approved', v_actor.employee_id, v_reason, v_from, 'cancelled');
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'leave.removed', 'request', v_req.id,
    jsonb_build_object('start_date', v_req.start_date, 'end_date', v_req.end_date, 'reason', v_reason), 'business', v_req.employee_id);
  if v_req.employee_id <> v_actor.employee_id then
    perform hrms.notify_request(v_req, v_req.employee_id, 'request.cancelled', 'Leave removed by HR', v_reason, false);
  end if;
  return hrms.ok(jsonb_build_object('request_id', v_req.id));
end;
$$;

-- ---------------------------------------------------- outdoor punch-in

-- from 20261219110000_outdoor_punch_approval.sql
create or replace function public.outdoor_punch_in(
  p_reason text, p_photo_file_version_id uuid,
  p_latitude double precision default null, p_longitude double precision default null,
  p_date text default null, p_time text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
  v_date date := hrms.parse_day(p_date, v_today, 7);
  v_tz text;
  v_req timestamptz;
  v_in timestamptz;
  v_reason text := hrms.clean_text(p_reason, 500);
  v_ver hrms.file_versions;
  v_rec hrms.file_records;
  v_errors jsonb := '{}'::jsonb;
  v_or hrms.outdoor_punch_requests;
  v_name text;
begin
  select timezone into v_tz from hrms.organizations where id = v_actor.org_id;
  v_req := hrms.local_clock(v_date, p_time, v_tz, 'time');
  if v_req is null and v_date <> v_today then
    v_errors := v_errors || '{"time":"Say what time you started"}';
  elsif v_req > now() + interval '1 minute' then
    v_errors := v_errors || '{"time":"That time has not happened yet"}';
  end if;
  v_in := coalesce(v_req, now());
  if v_reason is null or char_length(v_reason) < 5 then
    v_errors := v_errors || '{"reason":"Say where you are and what the work is"}';
  end if;
  if p_photo_file_version_id is null then
    v_errors := v_errors || '{"photo":"Take a photo as proof"}';
  else
    select * into v_ver from hrms.file_versions where id = p_photo_file_version_id and org_id = v_actor.org_id;
    select * into v_rec from hrms.file_records where id = v_ver.file_record_id;
    if v_ver.id is null or v_rec.owner_employee_id is distinct from v_actor.employee_id
       or v_rec.class <> 'correction_attachment' or v_ver.state not in ('validated', 'published')
       or coalesce(v_ver.detected_mime, v_ver.declared_mime) not like 'image/%'
       or v_ver.created_at < now() - interval '1 hour' then
      v_errors := v_errors || '{"photo":"Take the photo again"}';
    end if;
  end if;
  if p_latitude is null or p_longitude is null then
    v_errors := v_errors || '{"location":"Turn on location and allow it for this site"}';
  elsif p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
    v_errors := v_errors || '{"location":"Invalid location"}';
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the highlighted fields.', v_errors);
  end if;

  perform hrms.device_lock_org(v_actor.org_id);
  if exists (select 1 from hrms.device_attendance_days d where d.org_id = v_actor.org_id
             and d.employee_id = v_actor.employee_id and d.local_date = v_date and d.first_in_at is not null) then
    perform hrms.raise_error('CONFLICT', 'You already punched in at the machine that day.');
  end if;
  if exists (select 1 from hrms.outside_work w where w.employee_id = v_actor.employee_id
             and w.work_date = v_date and w.revoked_at is null) then
    perform hrms.raise_error('CONFLICT', 'Outside work is already recorded for you on that day.');
  end if;
  if exists (select 1 from hrms.outdoor_punch_requests r where r.employee_id = v_actor.employee_id
             and r.work_date = v_date and r.status in ('pending', 'approved')) then
    perform hrms.raise_error('CONFLICT', 'Your outdoor punch-in for that day is already sent.');
  end if;
  if (select count(*) from hrms.outdoor_punch_requests r where r.employee_id = v_actor.employee_id
      and r.work_date = v_date) >= 3 then
    perform hrms.raise_error('CONFLICT', 'Too many outdoor punch-ins that day. Ask HR.');
  end if;

  insert into hrms.outdoor_punch_requests (org_id, employee_id, work_date, reason, punch_in_at, requested_in_at,
                                           photo_file_version_id, latitude, longitude)
  values (v_actor.org_id, v_actor.employee_id, v_date, v_reason, v_in, v_req,
          p_photo_file_version_id, p_latitude, p_longitude)
  returning * into v_or;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'attendance.outdoor_in', 'outdoor_punch_request', v_or.id,
    jsonb_build_object('date', v_date, 'reason', v_reason, 'photo', p_photo_file_version_id,
                       'has_location', p_latitude is not null, 'requested_time', v_req),
    'business', v_actor.employee_id);
  select full_name into v_name from hrms.employees where id = v_actor.employee_id;
  perform hrms.notify(v_actor.org_id, w, 'attendance.outdoor_in',
    left(v_name, 80) || ' punched in from outside'
      || case when v_req is not null then ' for ' || to_char(v_date, 'DD Mon') || ' at ' || hrms.fmt_clock(v_req, v_tz) else '' end
      || ': approve?',
    left(v_reason, 160), '/attendance/outdoor', jsonb_build_object('outdoor_punch_id', v_or.id))
  from hrms.punch_watchers(v_actor.org_id, v_actor.employee_id, v_date) w;
  return hrms.ok(hrms.outdoor_request_json(v_or, v_actor));
end;
$$;


-- ---------------------------------------------------- holidays

-- Takes a coming holiday back: the day is a normal working day again.
create or replace function public.remove_holiday(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_row hrms.holidays;
  v_today date := hrms.org_today(v_actor.org_id);
begin
  perform hrms.require_holiday_manager(v_actor);
  select * into v_row from hrms.holidays where id = p_id and org_id = v_actor.org_id and state <> 'withdrawn' for update;
  if not found then perform hrms.raise_error('NOT_FOUND', 'That holiday was not found.'); end if;
  if v_row.state = 'published' and v_row.holiday_date <= v_today then
    perform hrms.raise_error('VALIDATION_FAILED', 'This holiday has started or passed, so it stays.');
  end if;
  update hrms.holidays set state = 'withdrawn', version = version + 1 where id = v_row.id;
  if v_row.state = 'published' then
    perform set_config('hrms.schedule_refresh', 'on', true);
    delete from hrms.work_schedule_instances w
    where w.org_id = v_actor.org_id and w.shift_date = v_row.holiday_date and w.kind = 'holiday'
      and not exists (select 1 from hrms.attendance_sessions s where s.schedule_instance_id = w.id);
    perform set_config('hrms.schedule_refresh', 'off', true);
    perform hrms.ensure_schedule_instances(v_actor.org_id, hrms.active_employee_ids(v_actor.org_id),
                                           v_row.holiday_date, v_row.holiday_date);
  end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'holiday.removed', 'holiday', v_row.id,
    jsonb_build_object('date', v_row.holiday_date, 'name', v_row.name));
  return hrms.ok(jsonb_build_object('id', v_row.id));
end;
$$;

select hrms.apply_api_grants();
