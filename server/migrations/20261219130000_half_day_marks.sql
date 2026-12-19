-- HR marks a half day for someone: the first half or the second half of a
-- working day. The marked half is excused (not required), so the person is
-- expected only for the other half. This is the same thing an approved
-- half-day leave does to the hours engine, without taking leave from the
-- person's balance. Nothing is deleted: an HR mistake is undone by removing
-- the mark, which keeps the row and who removed it.

create table hrms.half_day_marks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  employee_id uuid not null,
  work_date date not null,
  half text not null check (half in ('first', 'second')),
  reason text not null check (char_length(reason) between 5 and 300),
  marked_by uuid not null references hrms.employees(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references hrms.employees(id),
  revoke_reason text check (revoke_reason is null or char_length(revoke_reason) <= 300),
  foreign key (org_id, employee_id) references hrms.employees(org_id, id) on delete restrict,
  check ((revoked_at is null) = (revoked_by is null))
);
-- One open mark per person per day: marking twice cannot double up.
create unique index half_day_marks_one_open on hrms.half_day_marks (employee_id, work_date) where revoked_at is null;
create index half_day_marks_org_date on hrms.half_day_marks (org_id, work_date desc);
alter table hrms.half_day_marks enable row level security;

-- The hours engine asks this for every day it computes: now it also counts an
-- open half-day mark (first half = the morning slot, second half = the afternoon).
create or replace function hrms.approved_leave_slots(p_employee uuid, p_day date) returns integer
language sql
stable
set search_path = ''
as $$
  select case
    when bool_or(slot = 'FULL') or (bool_or(slot = 'AM') and bool_or(slot = 'PM')) then 3
    when bool_or(slot = 'AM') then 1
    when bool_or(slot = 'PM') then 2
    else 0 end
  from (
    select s.slot from hrms.leave_day_slots s
    where s.employee_id = p_employee and s.day = p_day and s.state = 'approved'
    union all
    select case m.half when 'first' then 'AM' else 'PM' end
    from hrms.half_day_marks m
    where m.employee_id = p_employee and m.work_date = p_day and m.revoked_at is null
  ) q(slot);
$$;

create or replace function public.mark_half_day(p_employee_id uuid, p_date date, p_half text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
  v_reason text := hrms.clean_text(p_reason, 300);
  v_emp hrms.employees;
  v_inst hrms.work_schedule_instances;
  v_sess hrms.attendance_sessions;
  v_slots integer;
  v_id uuid;
  v_today date := (now() at time zone v_actor.timezone)::date;
begin
  if p_half is null or p_half not in ('first', 'second') then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose the first half or the second half.', '{"half":"required"}'::jsonb);
  end if;
  if p_date is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose the day.', '{"date":"required"}'::jsonb);
  end if;
  if v_reason is null or char_length(v_reason) < 5 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Give a reason (at least 5 characters).', '{"reason":"required"}'::jsonb);
  end if;
  if p_date < v_today - 31 or p_date > v_today + 31 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Pick a day within 31 days of today.', '{"date":"out of range"}'::jsonb);
  end if;
  select * into v_emp from hrms.employees
  where id = p_employee_id and org_id = v_actor.org_id and status = 'active';
  if v_emp.id is null then perform hrms.raise_error('NOT_FOUND', 'That employee was not found.'); end if;
  if v_emp.id = v_actor.employee_id then
    perform hrms.raise_error('ACCESS_DENIED', 'Someone else must mark your half day.');
  end if;

  select * into v_inst from hrms.work_schedule_instances
  where employee_id = v_emp.id and shift_date = p_date;
  if v_inst.id is null or not v_inst.is_required then
    perform hrms.raise_error('VALIDATION_FAILED', 'That is not a working day for this person.', '{"date":"not a working day"}'::jsonb);
  end if;
  v_slots := hrms.approved_leave_slots(v_emp.id, p_date);
  if v_slots > 0 then
    perform hrms.raise_error('CONFLICT', 'This person already has leave or a half day on that date.');
  end if;
  -- Never excuse a half the person actually worked: that history stays as it is.
  select * into v_sess from hrms.attendance_sessions where schedule_instance_id = v_inst.id;
  if v_sess.id is not null and v_sess.effective_in_at is not null
     and hrms.overlap_seconds(v_sess.effective_in_at, coalesce(v_sess.effective_out_at, now()),
           case p_half when 'first' then v_inst.start_at else v_inst.half_split_at end,
           case p_half when 'first' then v_inst.half_split_at else v_inst.end_at end) > 0 then
    perform hrms.raise_error('CONFLICT', 'They already have attendance in that half. Use a correction instead.');
  end if;

  begin
    insert into hrms.half_day_marks (org_id, employee_id, work_date, half, reason, marked_by)
    values (v_actor.org_id, v_emp.id, p_date, p_half, v_reason, v_actor.employee_id)
    returning id into v_id;
  exception when unique_violation then
    perform hrms.raise_error('CONFLICT', 'A half day is already marked for that date.');
  end;

  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'attendance.half_day_marked', 'half_day_mark', v_id,
    jsonb_build_object('date', p_date, 'half', p_half, 'reason', v_reason), 'business', v_emp.id);
  perform hrms.notify(v_actor.org_id, v_emp.id, 'attendance.half_day_marked',
    'Half day marked for ' || to_char(p_date, 'DD Mon'),
    case p_half when 'first' then 'First half is excused. You work the second half.'
                else 'Second half is excused. You work the first half.' end,
    '/attendance/' || to_char(p_date, 'YYYY-MM-DD'));
  return hrms.ok(jsonb_build_object('id', v_id, 'date', p_date, 'half', p_half));
end;
$$;

create or replace function public.remove_half_day(p_id uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
  v_reason text := hrms.clean_text(p_reason, 300);
  v_m hrms.half_day_marks;
begin
  select * into v_m from hrms.half_day_marks where id = p_id and org_id = v_actor.org_id for update;
  if v_m.id is null then perform hrms.raise_error('NOT_FOUND', 'That half day was not found.'); end if;
  if v_m.revoked_at is not null then perform hrms.raise_error('CONFLICT', 'It was already removed.'); end if;
  update hrms.half_day_marks set revoked_at = now(), revoked_by = v_actor.employee_id, revoke_reason = v_reason
  where id = v_m.id;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'attendance.half_day_removed', 'half_day_mark', v_m.id,
    jsonb_build_object('date', v_m.work_date, 'half', v_m.half, 'reason', v_reason), 'business', v_m.employee_id);
  perform hrms.notify(v_actor.org_id, v_m.employee_id, 'attendance.half_day_removed',
    'Half day on ' || to_char(v_m.work_date, 'DD Mon') || ' removed', 'You are expected for the full day.',
    '/attendance/' || to_char(v_m.work_date, 'YYYY-MM-DD'));
  return hrms.ok(jsonb_build_object('id', v_m.id));
end;
$$;

-- Half days marked in a window, newest first (HR and Admin).
create or replace function public.list_half_days(p_from date default null, p_to date default null, p_limit integer default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.require_hr_admin();
  v_today date := (now() at time zone v_actor.timezone)::date;
  v_from date := coalesce(p_from, v_today - 31);
  v_to date := coalesce(p_to, v_today + 31);
begin
  return hrms.ok(coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', m.id, 'date', m.work_date, 'half', m.half, 'reason', m.reason,
             'employee', jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name),
             'marked_by', mb.full_name, 'created_at', m.created_at) order by m.work_date desc, m.created_at desc)
    from (
      select * from hrms.half_day_marks
      where org_id = v_actor.org_id and revoked_at is null and work_date between v_from and v_to
      order by work_date desc, created_at desc
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
    ) m
    join hrms.employees e on e.id = m.employee_id
    join hrms.employees mb on mb.id = m.marked_by
  ), '[]'::jsonb));
end;
$$;


-- The person sees their own half day (HR and Admin see it on the list above).
create or replace function public.get_my_half_day(p_date text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_date date := coalesce(nullif(btrim(coalesce(p_date, '')), '')::date, hrms.org_today(v_actor.org_id));
begin
  return hrms.ok((
    select jsonb_build_object('id', m.id, 'date', m.work_date, 'half', m.half, 'reason', m.reason,
                              'marked_by', (select full_name from hrms.employees where id = m.marked_by))
    from hrms.half_day_marks m
    where m.employee_id = v_actor.employee_id and m.work_date = v_date and m.revoked_at is null));
end;
$$;

select hrms.apply_api_grants();
