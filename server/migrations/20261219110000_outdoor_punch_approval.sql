-- Outdoor punch-ins need HR/Admin approval.
--
-- Before: an outdoor punch-in was written straight into hrms.outside_work and
-- counted as a full working day at once; HR or a team leader could only
-- reject it afterwards. Now the punch-in is a request
-- (hrms.outdoor_punch_requests, status pending). Only when HR or Admin
-- approves it is the hrms.outside_work row created, so every existing rule
-- that reads outside_work (attendance, lateness, deductions, salary estimate,
-- dashboard) sees approved days only and needs no change. The person is told
-- the decision, and "My punch" shows Waiting for approval / Approved /
-- Not approved.

create table hrms.outdoor_punch_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  employee_id uuid not null,
  work_date date not null,
  reason text not null check (char_length(reason) between 1 and 500),
  punch_in_at timestamptz not null,
  -- Set when the person asked for a time other than "now" (a day they forgot to punch).
  requested_in_at timestamptz,
  punch_out_at timestamptz,
  photo_file_version_id uuid not null,
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  outside_work_id uuid references hrms.outside_work(id),
  reviewed_by uuid references hrms.employees(id),
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  created_at timestamptz not null default now(),
  foreign key (org_id, employee_id) references hrms.employees(org_id, id) on delete restrict,
  check (punch_out_at is null or punch_out_at > punch_in_at),
  check (status <> 'approved' or outside_work_id is not null)
);
-- One open (waiting or approved) outdoor punch-in per person per day.
create unique index outdoor_punch_one_open on hrms.outdoor_punch_requests (employee_id, work_date)
  where status in ('pending', 'approved');
create index outdoor_punch_org_status on hrms.outdoor_punch_requests (org_id, status, work_date desc);
create index outdoor_punch_photo on hrms.outdoor_punch_requests (photo_file_version_id);
create index outdoor_punch_outside_work on hrms.outdoor_punch_requests (outside_work_id) where outside_work_id is not null;
alter table hrms.outdoor_punch_requests enable row level security;

-- Earlier outdoor punch-ins were counted at once: keep them as approved
-- (or rejected, when someone rejected them afterwards).
insert into hrms.outdoor_punch_requests (org_id, employee_id, work_date, reason, punch_in_at, punch_out_at,
  photo_file_version_id, latitude, longitude, status, outside_work_id, reviewed_by, reviewed_at, review_note, created_at)
select ow.org_id, ow.employee_id, ow.work_date, ow.reason, ow.punch_in_at, ow.punch_out_at,
       ow.photo_file_version_id, ow.latitude, ow.longitude,
       case when ow.revoked_at is null then 'approved' else 'rejected' end, ow.id,
       ow.revoked_by, ow.revoked_at, ow.revoke_reason, ow.created_at
from hrms.outside_work ow
where ow.kind = 'outdoor';

-- ----------------------------------------------------------------- shape

create or replace function hrms.outdoor_request_json(p_r hrms.outdoor_punch_requests, p_actor hrms.actor) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_r.id, 'work_date', p_r.work_date, 'reason', p_r.reason,
    'punch_in_at', p_r.punch_in_at, 'punch_out_at', p_r.punch_out_at,
    'requested', p_r.requested_in_at is not null,
    'photo_file_version_id', p_r.photo_file_version_id,
    'latitude', p_r.latitude, 'longitude', p_r.longitude,
    'status', case p_r.status when 'pending' then 'pending' when 'approved' then 'counted' else 'rejected' end,
    'created_at', p_r.created_at,
    'approved_at', case when p_r.status = 'approved' then p_r.reviewed_at end,
    'approved_by', case when p_r.status = 'approved' then (select full_name from hrms.employees where id = p_r.reviewed_by) end,
    'rejected_at', case when p_r.status = 'rejected' then p_r.reviewed_at end,
    'reject_reason', case when p_r.status = 'rejected' then p_r.review_note end,
    'rejected_by', case when p_r.status = 'rejected' then (select full_name from hrms.employees where id = p_r.reviewed_by) end,
    'employee', (select jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name)
                 from hrms.employees e where e.id = p_r.employee_id),
    'can_review', p_r.status = 'pending' and p_r.employee_id <> p_actor.employee_id and hrms.is_hr_or_admin(p_actor),
    'can_reject', p_r.status = 'approved' and p_r.employee_id <> p_actor.employee_id and hrms.is_hr_or_admin(p_actor));
$$;

-- ---------------------------------------------------------------- person

create or replace function public.get_my_punch_day(p_date text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_tz text;
  v_today date := hrms.org_today(v_actor.org_id);
  v_date date := hrms.parse_day(p_date, v_today, 31);
  v_d hrms.device_attendance_days;
  v_or hrms.outdoor_punch_requests;
  v_fix hrms.punch_fix_requests;
  v_label text;
  v_has_day boolean;
  v_outdoor_open boolean;
begin
  select timezone into v_tz from hrms.organizations where id = v_actor.org_id;
  select * into v_d from hrms.device_attendance_days
  where org_id = v_actor.org_id and employee_id = v_actor.employee_id and local_date = v_date;
  v_has_day := v_d.first_in_at is not null;
  if v_has_day then
    select d.label into v_label from hrms.device_punch_events p
    join hrms.attendance_devices d on d.serial = p.serial where p.id = v_d.first_in_punch_id;
  end if;
  select * into v_or from hrms.outdoor_punch_requests
  where employee_id = v_actor.employee_id and work_date = v_date
  order by status in ('pending', 'approved') desc, created_at desc limit 1;
  v_outdoor_open := v_or.id is not null and v_or.status in ('pending', 'approved') and v_or.punch_out_at is null;
  select * into v_fix from hrms.punch_fix_requests
  where employee_id = v_actor.employee_id and local_date = v_date
  order by created_at desc limit 1;

  return hrms.ok(jsonb_build_object(
    'date', to_char(v_date, 'YYYY-MM-DD'),
    'is_today', v_date = v_today,
    'has_machines', hrms.org_has_machines(v_actor.org_id),
    'day', case when v_has_day then jsonb_build_object(
      'first_in_at', v_d.first_in_at, 'out_at', v_d.out_at, 'out_source', v_d.out_source,
      'worked_minutes', v_d.worked_minutes, 'scan_count', v_d.scan_count, 'machine', v_label,
      'machine_in_at', (select device_time from hrms.device_punch_events where id = v_d.first_in_punch_id),
      'in_corrected', v_d.corrected_in_at is not null, 'app_out_reason', v_d.app_out_reason,
      'correction_reason', v_d.correction_reason) end,
    'outdoor', case when v_or.id is not null then hrms.outdoor_request_json(v_or, v_actor) end,
    'fix', case when v_fix.id is not null then hrms.fix_json(v_fix, v_actor) end,
    'can_app_out', v_date >= v_today - 2 and (
      (v_has_day and v_d.scan_count = 1 and v_d.corrected_out_at is null and v_d.app_out_at is null)
      or (not v_has_day and v_outdoor_open)),
    'can_outdoor_in', v_date = v_today and not v_has_day
      and not exists (select 1 from hrms.outside_work w where w.employee_id = v_actor.employee_id
                      and w.work_date = v_date and w.revoked_at is null)
      and not exists (select 1 from hrms.outdoor_punch_requests r where r.employee_id = v_actor.employee_id
                      and r.work_date = v_date and r.status in ('pending', 'approved')),
    'can_request_fix', v_has_day and (v_fix.id is null or v_fix.status <> 'pending')
  ));
end;
$$;

create or replace function public.app_punch_out(p_date text default null, p_out_time text default null, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_tz text;
  v_today date := hrms.org_today(v_actor.org_id);
  v_date date := hrms.parse_day(p_date, v_today, 2);
  v_out timestamptz;
  v_in timestamptz;
  v_reason text := hrms.clean_text(p_reason, 300);
  v_need_reason boolean;
  v_d hrms.device_attendance_days;
  v_or hrms.outdoor_punch_requests;
  v_name text;
begin
  select timezone into v_tz from hrms.organizations where id = v_actor.org_id;
  v_out := hrms.local_clock(v_date, p_out_time, v_tz, 'out_time');
  if v_out is null then
    if v_date <> v_today then
      perform hrms.raise_error('VALIDATION_FAILED', 'Enter the time you left.', '{"out_time":"required"}'::jsonb);
    end if;
    v_out := now();
  end if;
  if v_out > now() + interval '1 minute' then
    perform hrms.raise_error('VALIDATION_FAILED', 'The punch-out cannot be in the future.', '{"out_time":"future"}'::jsonb);
  end if;
  v_need_reason := v_date <> v_today or now() - v_out > interval '15 minutes';
  if v_need_reason and (v_reason is null or char_length(v_reason) < 3) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Say why you are setting an earlier time.', '{"reason":"required"}'::jsonb);
  end if;

  perform hrms.device_lock_org(v_actor.org_id);
  select * into v_d from hrms.device_attendance_days
  where org_id = v_actor.org_id and employee_id = v_actor.employee_id and local_date = v_date for update;

  if v_d.first_in_at is not null then
    if v_d.scan_count >= 2 then
      perform hrms.raise_error('CONFLICT', 'You already punched out at the machine that day.');
    elsif v_d.corrected_out_at is not null then
      perform hrms.raise_error('CONFLICT', 'HR has already set your punch-out for that day.');
    elsif v_d.app_out_at is not null then
      perform hrms.raise_error('CONFLICT', 'You already punched out from the app that day.');
    end if;
    v_in := v_d.first_in_at;
  else
    -- An outdoor punch-in, waiting for approval or approved.
    select * into v_or from hrms.outdoor_punch_requests
    where employee_id = v_actor.employee_id and work_date = v_date and status in ('pending', 'approved')
    for update;
    if v_or.id is null then
      perform hrms.raise_error('NOT_FOUND', 'There is no punch-in for that day. Punch in at the machine first.');
    elsif v_or.punch_out_at is not null then
      perform hrms.raise_error('CONFLICT', 'You already punched out from the app that day.');
    end if;
    v_in := v_or.punch_in_at;
  end if;
  if v_out <= v_in then
    perform hrms.raise_error('VALIDATION_FAILED', 'The punch-out must be after your punch-in at '
      || hrms.fmt_clock(v_in, v_tz) || '.', '{"out_time":"before_in"}'::jsonb);
  end if;
  if v_out >= (v_date + 1)::timestamp at time zone v_tz then
    perform hrms.raise_error('VALIDATION_FAILED', 'The punch-out must be on the same day.', '{"out_time":"next_day"}'::jsonb);
  end if;

  if v_or.id is null then
    update hrms.device_attendance_days
    set app_out_at = v_out, app_out_reason = v_reason, app_out_set_at = now()
    where org_id = v_actor.org_id and employee_id = v_actor.employee_id and local_date = v_date;
    perform hrms.device_refresh_day(v_actor.org_id, v_actor.employee_id, v_date);
  else
    update hrms.outdoor_punch_requests set punch_out_at = v_out where id = v_or.id;
    if v_or.outside_work_id is not null then
      update hrms.outside_work set punch_out_at = v_out where id = v_or.outside_work_id;
    end if;
  end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'attendance_day.app_out', 'employee', v_actor.employee_id,
    jsonb_build_object('date', v_date, 'out_at', v_out, 'reason', v_reason, 'outdoor', v_or.id is not null),
    'business', v_actor.employee_id);
  if v_need_reason then
    select full_name into v_name from hrms.employees where id = v_actor.employee_id;
    perform hrms.notify(v_actor.org_id, w, 'attendance.app_out', left(v_name, 80) || ' punched out from the app',
      'For ' || to_char(v_date, 'DD Mon') || ' at ' || hrms.fmt_clock(v_out, v_tz) || '. Reason: ' || left(v_reason, 140),
      '/devices?date=' || to_char(v_date, 'YYYY-MM-DD'))
    from hrms.punch_watchers(v_actor.org_id, v_actor.employee_id, v_date) w;
  end if;
  return hrms.ok(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'), 'out_at', v_out));
end;
$$;

-- The person may ask for a day (today or one of the last 7) and the time they
-- started. Left blank it is "now". HR sees that the time was asked for, and the
-- day only counts once HR approves.
drop function if exists public.outdoor_punch_in(text, uuid, double precision, double precision);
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
  if (p_latitude is null) <> (p_longitude is null)
     or p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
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

-- ------------------------------------------------------------- HR / Admin

-- Rows in the range, plus every punch-in still waiting (whatever its date),
-- for the person themself, HR/Admin and their team leaders (view only).
create or replace function public.list_outdoor_punches(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
  v_to date := coalesce(p_to, v_today);
  v_from date := coalesce(p_from, v_to - 6);
begin
  if v_from > v_to or v_to - v_from > 62 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Pick up to 62 days.', '{"from":"range"}'::jsonb);
  end if;
  return hrms.ok(jsonb_build_object('from', v_from, 'to', v_to,
    'pending', (select count(*) from hrms.outdoor_punch_requests r
                where r.org_id = v_actor.org_id and r.status = 'pending'
                  and (r.employee_id = v_actor.employee_id or hrms.can_see_work(v_actor, r.employee_id))),
    'rows', coalesce((
      select jsonb_agg(hrms.outdoor_request_json(r, v_actor)
                       order by r.status = 'pending' desc, r.work_date desc, r.punch_in_at desc)
      from hrms.outdoor_punch_requests r
      where r.org_id = v_actor.org_id
        and (r.work_date between v_from and v_to or r.status = 'pending')
        and (r.employee_id = v_actor.employee_id or hrms.can_see_work(v_actor, r.employee_id))
    ), '[]'::jsonb)));
end;
$$;

-- Approve (it counts as a working day from then on) or reject. Rejecting an
-- approved punch-in takes the day back. p_id is the punch-in id; the id of
-- its outside_work row is accepted too (older clients).
create or replace function public.review_outdoor_punch(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
  v_note text := hrms.clean_text(p_note, 500);
  v_or hrms.outdoor_punch_requests;
  v_ow_id uuid;
begin
  select * into v_or from hrms.outdoor_punch_requests
  where org_id = v_actor.org_id and (id = p_id or outside_work_id = p_id)
  order by id = p_id desc limit 1
  for update;
  if v_or.id is null then perform hrms.raise_error('NOT_FOUND', 'That outdoor punch-in was not found.'); end if;
  if v_or.employee_id = v_actor.employee_id then
    perform hrms.raise_error('ACCESS_DENIED', 'Someone else must decide on your own punch-in.');
  end if;
  if not p_approve and (v_note is null or char_length(v_note) < 3) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Say why it is rejected.', '{"reason":"required","note":"required"}'::jsonb);
  end if;

  if p_approve then
    if v_or.status <> 'pending' then perform hrms.raise_error('CONFLICT', 'This punch-in was already decided.'); end if;
    perform hrms.device_lock_org(v_actor.org_id);
    if exists (select 1 from hrms.outside_work w where w.employee_id = v_or.employee_id
               and w.work_date = v_or.work_date and w.revoked_at is null) then
      perform hrms.raise_error('CONFLICT', 'Outside work is already recorded for that day.');
    end if;
    insert into hrms.outside_work (org_id, employee_id, work_date, reason, granted_by, kind,
                                   punch_in_at, punch_out_at, photo_file_version_id, latitude, longitude)
    values (v_or.org_id, v_or.employee_id, v_or.work_date, v_or.reason, v_actor.employee_id, 'outdoor',
            v_or.punch_in_at, v_or.punch_out_at, v_or.photo_file_version_id, v_or.latitude, v_or.longitude)
    returning id into v_ow_id;
    update hrms.outdoor_punch_requests set status = 'approved', outside_work_id = v_ow_id,
      reviewed_by = v_actor.employee_id, reviewed_at = now(), review_note = v_note
    where id = v_or.id returning * into v_or;
  else
    if v_or.status = 'rejected' then perform hrms.raise_error('CONFLICT', 'It was already rejected.'); end if;
    if v_or.outside_work_id is not null then
      update hrms.outside_work set revoked_at = now(), revoked_by = v_actor.employee_id, revoke_reason = v_note
      where id = v_or.outside_work_id and revoked_at is null;
    end if;
    update hrms.outdoor_punch_requests set status = 'rejected',
      reviewed_by = v_actor.employee_id, reviewed_at = now(), review_note = v_note
    where id = v_or.id returning * into v_or;
  end if;

  perform hrms.audit(v_actor.org_id, v_actor.employee_id,
    case when p_approve then 'attendance.outdoor_approved' else 'attendance.outdoor_rejected' end,
    'outdoor_punch_request', v_or.id, jsonb_build_object('date', v_or.work_date, 'note', v_note),
    'business', v_or.employee_id);
  perform hrms.notify(v_actor.org_id, v_or.employee_id,
    case when p_approve then 'attendance.outdoor_approved' else 'attendance.outdoor_rejected' end,
    case when p_approve then 'Outdoor punch-in on ' || to_char(v_or.work_date, 'DD Mon') || ' approved'
         else 'Outdoor punch-in on ' || to_char(v_or.work_date, 'DD Mon') || ' not accepted' end,
    coalesce(left(v_note, 160), case when p_approve then 'It counts as a working day.' end),
    '/attendance/today?date=' || to_char(v_or.work_date, 'YYYY-MM-DD'));
  return hrms.ok(hrms.outdoor_request_json(v_or, v_actor));
end;
$$;

create or replace function public.reject_outdoor_punch(p_id uuid, p_reason text) returns jsonb
language sql security definer set search_path = '' as $$
  select public.review_outdoor_punch(p_id, false, p_reason);
$$;

-- Outdoor photos: the person, HR/Admin and their team leaders may view them
-- while the punch-in waits, as well as after it is decided.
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
    -- Request attachments: owner, or the reviewer through the CURRENT review
    -- lock of the revision that references this file. Medical attachments
    -- additionally need the documents.medical grant (or Admin).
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
        and rv.payload ->> 'attachment_file_version_id' = v_ver.id::text
        and r.state in ('under_review', 'approved', 'rejected', 'withdrawal_pending', 'cancellation_pending')
        and r.locked_revision = r.current_revision
      limit 1;
      v_ok := v_req.id is not null and hrms.review_authority(v_actor, v_req) is not null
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

-- The HR/Admin home: "Outdoor punch-ins" now counts the ones waiting for a decision.
create or replace function public.get_dashboard() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
  v_month date := date_trunc('month', v_today)::date;
  v_me uuid := v_actor.employee_id;
  v_d hrms.device_attendance_days;
  v_team uuid[];
  v_all uuid[];
  v_team_json jsonb;
  v_org_json jsonb;
begin
  select * into v_d from hrms.device_attendance_days
  where org_id = v_actor.org_id and employee_id = v_me and local_date = v_today;

  -- Team leaders: the members of the teams they lead today.
  if cardinality(hrms.leads_teams(v_me, v_today)) > 0 then
    select coalesce(array_agg(e.id), array[]::uuid[]) into v_team
    from hrms.employees e
    where e.org_id = v_actor.org_id and e.status = 'active' and e.id <> v_me
      and hrms.team_on(e.id, v_today) = any(hrms.leads_teams(v_me, v_today))
      and hrms.can_see_work(v_actor, e.id);
    v_team_json := hrms.day_people(v_actor.org_id, v_team, v_today)
      || jsonb_build_object('open_tasks', (select count(*) from hrms.tasks t
                                           where t.assigned_to = any(v_team) and t.status in ('todo', 'in_progress')),
                            'overdue_tasks', (select count(*) from hrms.tasks t
                                              where t.assigned_to = any(v_team) and t.status in ('todo', 'in_progress')
                                                and t.due_date < v_today));
  end if;

  if hrms.is_hr_or_admin(v_actor) then
    select coalesce(array_agg(e.id), array[]::uuid[]) into v_all
    from hrms.employees e where e.org_id = v_actor.org_id and e.status = 'active';
    v_org_json := hrms.day_people(v_actor.org_id, v_all, v_today) || jsonb_build_object(
      'waiting', jsonb_build_object(
        'requests', (select count(*) from hrms.requests r
                     where r.org_id = v_actor.org_id and r.state in ('submitted', 'under_review') and r.employee_id <> v_me),
        'punch_fixes', (select count(*) from hrms.punch_fix_requests f
                        where f.org_id = v_actor.org_id and f.status = 'pending' and f.employee_id <> v_me),
        'outdoor_today', (select count(*) from hrms.outdoor_punch_requests op
                          where op.org_id = v_actor.org_id and op.status = 'pending' and op.employee_id <> v_me),
        'machine_people', (select count(*) from hrms.device_users u
                           where u.org_id = v_actor.org_id
                             and not exists (select 1 from hrms.device_user_links l
                                             where l.org_id = u.org_id and l.pin = u.pin and l.unlinked_at is null
                                               and (l.serial is null or l.serial = u.serial)))),
      'week', (select jsonb_agg(jsonb_build_object(
                  'date', to_char(g.day, 'YYYY-MM-DD'),
                  'punched_in', (select count(*) from hrms.device_attendance_days d
                                 where d.org_id = v_actor.org_id and d.local_date = g.day and d.first_in_at is not null
                                   and d.employee_id = any(v_all)),
                  'outdoor', (select count(*) from hrms.outside_work w
                              where w.org_id = v_actor.org_id and w.work_date = g.day and w.kind = 'outdoor'
                                and w.revoked_at is null and w.employee_id = any(v_all)),
                  'on_leave', (select count(distinct s.employee_id) from hrms.leave_day_slots s
                               where s.org_id = v_actor.org_id and s.day = g.day and s.state = 'approved'
                                 and s.employee_id = any(v_all))) order by g.day)
               from generate_series(v_today - 6, v_today, interval '1 day') as gs(ts), lateral (select gs.ts::date as day) g)
    );
  end if;

  return hrms.ok(jsonb_build_object(
    'date', to_char(v_today, 'YYYY-MM-DD'),
    'has_machines', hrms.org_has_machines(v_actor.org_id),
    'me', jsonb_build_object(
      'today', jsonb_build_object(
        'first_in_at', v_d.first_in_at, 'out_at', case when v_d.out_source <> 'auto' then v_d.out_at end,
        'out_source', v_d.out_source, 'worked_minutes', v_d.worked_minutes,
        'outdoor', (select case when w.revoked_at is null then 'counted' else 'rejected' end
                    from hrms.outside_work w where w.employee_id = v_me and w.work_date = v_today and w.kind = 'outdoor'
                    order by w.revoked_at is null desc, w.created_at desc limit 1)),
      'month', (select jsonb_build_object(
                  'days', count(*) filter (where d.first_in_at is not null),
                  'worked_minutes', coalesce(sum(d.worked_minutes), 0),
                  'missed_out', count(*) filter (where d.out_source = 'auto' or (d.out_source is null and d.local_date < v_today)))
                from hrms.device_attendance_days d
                where d.org_id = v_actor.org_id and d.employee_id = v_me and d.local_date between v_month and v_today),
      'outdoor_days', (select count(*) from hrms.outside_work w where w.employee_id = v_me
                       and w.work_date between v_month and v_today and w.kind = 'outdoor' and w.revoked_at is null),
      'week', (select jsonb_agg(jsonb_build_object(
                  'date', to_char(g.day, 'YYYY-MM-DD'),
                  'worked_minutes', (select d.worked_minutes from hrms.device_attendance_days d
                                     where d.org_id = v_actor.org_id and d.employee_id = v_me and d.local_date = g.day),
                  'in', exists (select 1 from hrms.device_attendance_days d
                                where d.org_id = v_actor.org_id and d.employee_id = v_me and d.local_date = g.day
                                  and d.first_in_at is not null)) order by g.day)
               from generate_series(v_today - 6, v_today, interval '1 day') as gs(ts), lateral (select gs.ts::date as day) g),
      'tasks', (select jsonb_build_object(
                  'open', count(*),
                  'overdue', count(*) filter (where t.due_date < v_today),
                  'due_today', count(*) filter (where t.due_date = v_today))
                from hrms.tasks t where t.assigned_to = v_me and t.status in ('todo', 'in_progress')),
      'report_minutes_today', (select coalesce(sum(w.minutes), 0) from hrms.work_logs w where w.employee_id = v_me and w.work_date = v_today),
      'report_entries_today', (select count(*) from hrms.work_logs w where w.employee_id = v_me and w.work_date = v_today),
      'open_requests', (select count(*) from hrms.requests r
                        where r.employee_id = v_me and r.state in ('draft', 'submitted', 'under_review', 'returned')),
      'pending_fixes', (select count(*) from hrms.punch_fix_requests f where f.employee_id = v_me and f.status = 'pending')
    ),
    'team', v_team_json,
    'org', v_org_json
  ));
end;
$$;

select hrms.apply_api_grants();
