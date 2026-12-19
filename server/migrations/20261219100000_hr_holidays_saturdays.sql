-- Saturdays and holidays, fixed for good:
--  * Saturdays follow ONLY the company setting, for every date. The old
--    rollout cut-off (saturday_policy_from) kept every earlier Saturday as a
--    "weekly off" because the default shift is Mon–Fri; it is cleared.
--  * Past Saturdays that were stored as weekly off but where the person
--    actually worked (punch, session or outside work) and the company works
--    that Saturday become workdays, so the day shows Present, not Weekly off.
--    Past Saturdays without attendance are left alone (no surprise absences).
--  * HR (policy.draft), not only Admin, may publish holidays and choose which
--    Saturdays are off.

update hrms.organizations set saturday_policy_from = null where saturday_policy_from is not null;

create or replace function hrms.require_holiday_manager(p_actor hrms.actor) returns void
language plpgsql set search_path = ''
as $$
begin
  if not (hrms.is_admin(p_actor) or hrms.can_draft_policy(p_actor)) then
    perform hrms.raise_error('ACCESS_DENIED', 'Only HR or Admin can change holidays and Saturdays off.');
  end if;
end;
$$;

-- The guard also lets this migration (and only it, through its own setting)
-- correct past Saturdays that have recorded attendance.
create or replace function hrms.wsi_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if current_setting('hrms.saturday_schedule_update', true) = 'on'
       and extract(isodow from old.shift_date) = 6
       and old.shift_date >= (now() at time zone old.timezone)::date
       and old.kind in ('workday', 'weekly_off')
       and new.kind in ('workday', 'weekly_off')
       and new.is_required = (new.kind = 'workday')
       and (to_jsonb(new) - array['kind', 'is_required']) = (to_jsonb(old) - array['kind', 'is_required']) then
      return new;
    end if;
    if current_setting('hrms.saturday_history_fix', true) = 'on'
       and extract(isodow from old.shift_date) = 6
       and old.kind = 'weekly_off' and new.kind = 'workday' and new.is_required
       and (to_jsonb(new) - array['kind', 'is_required']) = (to_jsonb(old) - array['kind', 'is_required']) then
      return new;
    end if;
    raise exception 'HRMS: schedule instances are immutable' using errcode = '42501';
  end if;
  if coalesce(current_setting('hrms.schedule_refresh', true), '') <> 'on'
     or old.shift_date <= (now() at time zone old.timezone)::date then
    raise exception 'HRMS: only future schedule instances can be refreshed' using errcode = '42501';
  end if;
  return old;
end;
$$;

-- Past worked Saturdays: weekly off -> workday when the company works that Saturday.
select set_config('hrms.saturday_history_fix', 'on', true);
update hrms.work_schedule_instances w
set kind = 'workday', is_required = true
from hrms.organizations o
where o.id = w.org_id
  and extract(isodow from w.shift_date) = 6
  and w.kind = 'weekly_off'
  and w.shift_date < (now() at time zone w.timezone)::date
  and not hrms.is_saturday_off(w.shift_date, o.saturday_off_weeks)
  and (exists (select 1 from hrms.attendance_sessions s where s.schedule_instance_id = w.id)
       or exists (select 1 from hrms.device_attendance_days d
                  where d.org_id = w.org_id and d.employee_id = w.employee_id and d.local_date = w.shift_date
                    and coalesce(d.corrected_in_at, d.first_in_at) is not null)
       or exists (select 1 from hrms.outside_work ow
                  where ow.employee_id = w.employee_id and ow.work_date = w.shift_date and ow.revoked_at is null));
select set_config('hrms.saturday_history_fix', 'off', true);

-- Today and future Saturdays: apply the company setting again (idempotent).
select hrms.apply_saturday_schedule(o.id, o.saturday_off_weeks, null) from hrms.organizations o;

create or replace function public.publish_holidays(p_ids uuid[]) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_today date := hrms.org_today(v_actor.org_id);
  v_dates date[];
  v_ids uuid[];
  v_slot record;
  v_day date;
  v_reconciled integer := 0;
begin
  perform hrms.require_holiday_manager(v_actor);
  if exists (select 1 from hrms.holidays where id = any(p_ids) and org_id = v_actor.org_id and state = 'draft'
             and holiday_date <= v_today) then
    perform hrms.raise_error('VALIDATION_FAILED',
      'Holidays on today or past dates need an audited correction and cannot be published here.');
  end if;
  update hrms.holidays set state = 'published', published_at = now(), published_by = v_actor.employee_id,
                           version = version + 1
  where id = any(p_ids) and org_id = v_actor.org_id and state = 'draft';
  select array_agg(distinct holiday_date) into v_dates from hrms.holidays
  where id = any(p_ids) and org_id = v_actor.org_id and state = 'published';
  if v_dates is null then return hrms.ok(jsonb_build_object('published', 0)); end if;

  -- Rebuild only the affected future dates (instances with attendance are
  -- never touched; today/past were rejected above).
  v_ids := hrms.active_employee_ids(v_actor.org_id);
  perform set_config('hrms.schedule_refresh', 'on', true);
  delete from hrms.work_schedule_instances w
  where w.org_id = v_actor.org_id and w.shift_date = any(v_dates) and w.shift_date > v_today
    and not exists (select 1 from hrms.attendance_sessions s where s.schedule_instance_id = w.id);
  perform set_config('hrms.schedule_refresh', 'off', true);
  foreach v_day in array v_dates loop
    perform hrms.ensure_schedule_instances(v_actor.org_id, v_ids, v_day, v_day);
  end loop;

  for v_slot in
    select s.*, r.org_id as req_org
    from hrms.leave_day_slots s
    join hrms.requests r on r.id = s.request_id
    join hrms.work_schedule_instances w on w.employee_id = s.employee_id and w.shift_date = s.day
    where s.day = any(v_dates) and s.state in ('reserved', 'approved') and w.kind = 'holiday'
      and r.org_id = v_actor.org_id
  loop
    if v_slot.state = 'reserved' then
      update hrms.leave_reservations set state = 'released', released_at = now()
      where request_id = v_slot.request_id and day = v_slot.day and state = 'active';
    else
      insert into hrms.leave_ledger (org_id, account_id, allocation_id, entry_kind, units, source_operation_id,
                                     request_id, created_by)
      select v_slot.org_id, lr.account_id, lr.allocation_id, 'credit_back', sum(lr.units)::integer,
             md5(v_slot.request_id::text || ':holiday:' || v_slot.day::text)::uuid, v_slot.request_id,
             v_actor.employee_id
      from hrms.leave_reservations lr
      where lr.request_id = v_slot.request_id and lr.day = v_slot.day and lr.state = 'converted'
      group by lr.account_id, lr.allocation_id
      on conflict (account_id, source_operation_id, entry_kind, allocation_id) do nothing;
      update hrms.leave_reservations set state = 'credited'
      where request_id = v_slot.request_id and day = v_slot.day and state = 'converted';
    end if;
    update hrms.leave_day_slots set state = 'released', released_at = now() where id = v_slot.id;
    update hrms.requests set units = greatest(0, units - case when v_slot.slot = 'FULL' then 2 else 1 end),
                             version = version + 1
    where id = v_slot.request_id;
    insert into hrms.approval_events (org_id, request_id, action, actor_id, reason)
    values (v_slot.org_id, v_slot.request_id, 'holiday_reconciled', v_actor.employee_id,
            format('%s became a company holiday; leave for that day was released.', v_slot.day));
    perform hrms.notify(v_slot.org_id, v_slot.employee_id, 'leave.holiday_reconciled', 'Leave balance adjusted',
      'A new company holiday falls within your leave. Your balance was updated.', '/requests/' || v_slot.request_id,
      null, md5(v_slot.id::text || ':holiday')::uuid);
    v_reconciled := v_reconciled + 1;
  end loop;

  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'holiday.published', 'organization', v_actor.org_id,
    jsonb_build_object('holiday_ids', to_jsonb(p_ids), 'leave_days_reconciled', v_reconciled));
  return hrms.ok(jsonb_build_object('published', cardinality(v_dates), 'leave_days_reconciled', v_reconciled));
end;
$$;

create or replace function public.set_saturday_off_weeks(p_weeks integer[]) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_mask integer := 0;
  v_old integer;
  v_week integer;
  v_reconciled integer;
begin
  perform hrms.require_holiday_manager(v_actor);
  foreach v_week in array coalesce(p_weeks, '{}'::integer[]) loop
    if v_week is null or v_week not between 1 and 5 then
      perform hrms.raise_error('VALIDATION_FAILED', 'Pick Saturdays 1 to 5.', '{"weeks":"Pick Saturdays 1 to 5"}'::jsonb);
    end if;
    v_mask := v_mask | (1 << (v_week - 1));
  end loop;

  perform pg_advisory_xact_lock(hashtextextended('hrms.saturday_policy:' || v_actor.org_id::text, 0));
  select saturday_off_weeks into v_old from hrms.organizations where id = v_actor.org_id for update;
  if v_old = v_mask then
    return hrms.ok(jsonb_build_object('saturday_off_weeks', v_mask, 'leave_days_reconciled', 0));
  end if;
  update hrms.organizations set saturday_off_weeks = v_mask, version = version + 1 where id = v_actor.org_id;

  v_reconciled := hrms.apply_saturday_schedule(v_actor.org_id, v_mask, v_actor.employee_id);

  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'org.saturday_off_changed', 'organization', v_actor.org_id,
    jsonb_build_object('from', v_old, 'to', v_mask, 'leave_days_reconciled', v_reconciled));
  return hrms.ok(jsonb_build_object('saturday_off_weeks', v_mask, 'leave_days_reconciled', v_reconciled));
end;
$$;

create or replace function public.list_holidays(p_year integer, p_office_id uuid default null) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_manage boolean := hrms.is_admin(v_actor) or hrms.can_draft_policy(v_actor);
  v_year integer := coalesce(p_year, extract(year from hrms.org_today(v_actor.org_id))::integer);
  v_org hrms.organizations;
begin
  select * into v_org from hrms.organizations where id = v_actor.org_id;
  return hrms.ok(jsonb_build_object(
    'year', v_year, 'target', v_org.holiday_target, 'can_manage', v_manage,
    'saturday_off_weeks', v_org.saturday_off_weeks, 'can_set_weekly_off', v_manage,
    'published_count', (select count(*) from hrms.holidays h where h.org_id = v_org.id and h.state = 'published'
                          and extract(year from h.holiday_date) = v_year),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object(
                    'id', h.id, 'date', h.holiday_date, 'name', h.name, 'state', h.state, 'version', h.version,
                    'office_id', h.office_id, 'office_name', o.name, 'source', h.source)
                    order by h.holiday_date), '[]'::jsonb)
                 from hrms.holidays h left join hrms.offices o on o.id = h.office_id
                 where h.org_id = v_org.id and extract(year from h.holiday_date) = v_year
                   and (h.state = 'published' or (v_manage and h.state = 'draft'))
                   and (p_office_id is null or h.office_id is null or h.office_id = p_office_id))));
end;
$$;

select hrms.apply_api_grants();
