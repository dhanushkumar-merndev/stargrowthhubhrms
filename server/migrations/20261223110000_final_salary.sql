-- Final salary. The month's pay is worked out from attendance; on salary day HR
-- or an Admin can change a person's amount with a note, then finalise the month.
-- A finalised month keeps its figures: later attendance or salary changes do not
-- move it. It can still be corrected, one person at a time, with a reason.

create table hrms.pay_finals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references hrms.organizations(id) on delete restrict,
  employee_id uuid not null,
  salary_month date not null check (extract(day from salary_month) = 1),
  -- What the attendance gave when the amount was last set or finalised.
  calculated_amount numeric(12, 2),
  -- Null while the calculated amount is used.
  final_amount numeric(12, 2) check (final_amount between 0 and 100000000),
  edited boolean not null default false,
  note text check (char_length(note) <= 300),
  -- The month's figures as they were when it was finalised.
  summary jsonb,
  finalised_at timestamptz,
  finalised_by uuid references hrms.employees(id),
  updated_by uuid not null references hrms.employees(id),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  unique (employee_id, salary_month),
  check ((finalised_at is null) = (summary is null)),
  check (finalised_at is null or final_amount is not null),
  foreign key (org_id, employee_id) references hrms.employees(org_id, id) on delete restrict
);
create index pay_finals_month on hrms.pay_finals (org_id, salary_month);
alter table hrms.pay_finals enable row level security;
create trigger pay_finals_touch before update on hrms.pay_finals
  for each row execute function hrms.touch_updated_at();

create or replace function hrms.pay_is_final(p_employee uuid, p_month date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from hrms.pay_finals f where f.employee_id = p_employee
                 and f.salary_month = date_trunc('month', p_month)::date and f.finalised_at is not null);
$$;

-- The month with its final salary. A person sees only a finalised amount; those
-- who run payroll also see an amount that is still being prepared.
create or replace function hrms.with_final(p_summary jsonb, p_employee uuid, p_month date, p_manager boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when f.finalised_at is null and not p_manager then p_summary else
      coalesce(f.summary, p_summary) || jsonb_build_object(
        'final_amount', f.final_amount, 'final_edited', f.edited, 'final_note', f.note, 'finalised_at', f.finalised_at,
        'calculated_amount', case when f.finalised_at is null then p_summary -> 'estimated_pay' else to_jsonb(f.calculated_amount) end)
      || case when p_manager then jsonb_build_object(
        'final_version', f.version,
        'final_by', (select e.full_name from hrms.employees e where e.id = f.updated_by),
        -- Differs from calculated_amount when attendance changed after the month was finalised.
        'calculated_now', p_summary -> 'estimated_pay') else '{}'::jsonb end end
    from hrms.pay_finals f where f.employee_id = p_employee and f.salary_month = p_month), p_summary);
$$;

-- A payslip of a finalised month always carries the final amount.
create or replace function hrms.payslip_final_amount() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.published_at is not null then
    new.net_amount := coalesce((select f.final_amount from hrms.pay_finals f where f.employee_id = new.employee_id
      and f.salary_month = new.salary_month and f.finalised_at is not null), new.net_amount);
  end if;
  return new;
end;
$$;
create trigger payslips_final_amount before insert or update on hrms.payslips
  for each row execute function hrms.payslip_final_amount();

create or replace function hrms.pay_final_to_payslips(p_org uuid, p_month date, p_employees uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update hrms.payslips p set net_amount = f.final_amount, version = p.version + 1
  from hrms.pay_finals f
  where p.employee_id = any (p_employees) and p.salary_month = p_month and p.published_at is not null
    and f.employee_id = p.employee_id and f.salary_month = p_month and f.finalised_at is not null
    and p.net_amount is distinct from f.final_amount;
  if found then
    update hrms.sheet_sync set sync_requested_at = now() where org_id = p_org and enabled;
  end if;
end;
$$;

-- Sets one person's final salary; no amount goes back to the calculated one.
create or replace function public.save_final_salary(
  p_employee_id uuid, p_month date, p_amount numeric default null, p_note text default null, p_expected_version integer default 0
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', p_month)::date;
  v_note text := hrms.clean_text(p_note, 300);
  v_errors jsonb := '{}'::jsonb;
  v_row hrms.pay_finals;
  v_summary jsonb;
  v_calc numeric;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own salary is changed by an Admin.');
  end if;
  if not exists (select 1 from hrms.employees where id = p_employee_id and org_id = v_actor.org_id) then
    perform hrms.raise_error('NOT_FOUND', 'That employee was not found.');
  end if;
  if v_month is null or v_month > date_trunc('month', hrms.org_today(v_actor.org_id))::date then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose this month or an earlier one.', '{"month":"Choose this month or an earlier one"}');
  end if;
  perform hrms.ensure_schedule_instances(v_actor.org_id, array[p_employee_id], v_month,
    least((v_month + interval '1 month - 1 day')::date, hrms.org_today(v_actor.org_id)));
  select d.summary into v_summary from hrms.month_deductions(v_actor.org_id, array[p_employee_id], v_month, clock_timestamp()) d;
  v_calc := (v_summary ->> 'estimated_pay')::numeric;
  if v_calc is null then
    perform hrms.raise_error('VALIDATION_FAILED', 'Set the monthly salary first.', '{"amount":"Set the monthly salary first"}');
  end if;
  -- One edit at a time, also for the first one.
  perform pg_advisory_xact_lock(hashtextextended('pay_final:' || p_employee_id || v_month, 0));
  select * into v_row from hrms.pay_finals where employee_id = p_employee_id and salary_month = v_month for update;
  if coalesce(v_row.version, 0) <> coalesce(p_expected_version, 0) then perform hrms.raise_error('STALE_VERSION'); end if;

  if p_amount is not null and (p_amount < 0 or p_amount > 100000000 or p_amount <> round(p_amount, 2)) then
    v_errors := v_errors || '{"amount":"Enter an amount like 25000"}';
  end if;
  if coalesce(char_length(v_note), 0) < 3 and (v_row.finalised_at is not null or p_amount is not null) then
    v_errors := v_errors || '{"note":"Say why, in a few words"}';
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the highlighted fields.', v_errors);
  end if;

  insert into hrms.pay_finals as f (org_id, employee_id, salary_month, calculated_amount, final_amount, edited, note, updated_by)
  values (v_actor.org_id, p_employee_id, v_month, v_calc, p_amount, p_amount is not null, v_note, v_actor.employee_id)
  on conflict (employee_id, salary_month) do update set
    calculated_amount = excluded.calculated_amount,
    final_amount = case when f.finalised_at is null then p_amount else coalesce(p_amount, v_calc) end,
    edited = excluded.edited, note = excluded.note, updated_by = excluded.updated_by, version = f.version + 1,
    -- Corrected after it was finalised: the figures behind it are today's.
    summary = case when f.finalised_at is null then null else v_summary end;
  perform hrms.pay_final_to_payslips(v_actor.org_id, v_month, array[p_employee_id]);
  perform hrms.audit(v_actor.org_id, v_actor.employee_id,
    case when v_row.finalised_at is null then 'salary.final_set' else 'salary.final_corrected' end, 'employee', p_employee_id,
    jsonb_build_object('month', v_month, 'before', v_row.final_amount, 'after', coalesce(p_amount, v_calc), 'calculated', v_calc, 'reason', v_note),
    'business', p_employee_id);
  return hrms.ok(hrms.with_final(v_summary, p_employee_id, v_month, true));
end;
$$;

-- Fixes the month for everyone whose salary is set and not final yet.
create or replace function public.finalise_pay_month(p_month date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', p_month)::date;
  v_ids uuid[];
  v_done uuid[];
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if v_month is null or v_month > date_trunc('month', hrms.org_today(v_actor.org_id))::date then
    perform hrms.raise_error('VALIDATION_FAILED', 'Choose this month or an earlier one.', '{"month":"Choose this month or an earlier one"}');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pay_month:' || v_actor.org_id || v_month, 0));
  select array_agg(e.id) into v_ids from hrms.employees e join hrms.salary_profiles sp on sp.employee_id = e.id and sp.monthly_salary is not null
  where e.org_id = v_actor.org_id and e.status <> 'pending' and e.join_date <= (v_month + interval '1 month - 1 day')::date
    and (e.end_date is null or e.end_date >= v_month) and not hrms.pay_is_final(e.id, v_month);
  if v_ids is not null then
    perform hrms.ensure_schedule_instances(v_actor.org_id, v_ids, v_month,
      least((v_month + interval '1 month - 1 day')::date, hrms.org_today(v_actor.org_id)));
    with put as (
      insert into hrms.pay_finals as f (org_id, employee_id, salary_month, calculated_amount, final_amount, summary, finalised_at, finalised_by, updated_by)
      select v_actor.org_id, d.employee_id, v_month, (d.summary ->> 'estimated_pay')::numeric, (d.summary ->> 'estimated_pay')::numeric,
             d.summary, now(), v_actor.employee_id, v_actor.employee_id
      from hrms.month_deductions(v_actor.org_id, v_ids, v_month, clock_timestamp()) d
      where d.summary ->> 'estimated_pay' is not null
      on conflict (employee_id, salary_month) do update set
        calculated_amount = excluded.calculated_amount, final_amount = coalesce(f.final_amount, excluded.final_amount),
        summary = excluded.summary, finalised_at = excluded.finalised_at, finalised_by = excluded.finalised_by, version = f.version + 1
      where f.finalised_at is null
      returning f.employee_id)
    select array_agg(employee_id) into v_done from put;
  end if;
  if v_done is null then perform hrms.raise_error('CONFLICT', 'This month is already final for everyone with a salary.'); end if;
  perform hrms.pay_final_to_payslips(v_actor.org_id, v_month, v_done);
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.month_finalised', 'organization', v_actor.org_id,
    jsonb_build_object('month', v_month, 'employees', cardinality(v_done)), 'business');
  return hrms.ok(jsonb_build_object('month', v_month, 'finalised', cardinality(v_done)));
end;
$$;

-- An Admin opens a month that was finalised too early. Amounts set by hand stay.
create or replace function public.reopen_pay_month(p_month date, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', p_month)::date;
  v_reason text := hrms.clean_text(p_reason, 300);
  v_n integer;
begin
  if not hrms.is_admin(v_actor) then perform hrms.raise_error('ACCESS_DENIED', 'Only an Admin can open a final month again.'); end if;
  if coalesce(char_length(v_reason), 0) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Say why.', '{"reason":"Say why, in a few words"}');
  end if;
  update hrms.pay_finals set finalised_at = null, finalised_by = null, summary = null,
    final_amount = case when edited then final_amount end, version = version + 1
  where org_id = v_actor.org_id and salary_month = v_month and finalised_at is not null;
  get diagnostics v_n = row_count;
  if v_n = 0 then perform hrms.raise_error('CONFLICT', 'This month is not final.'); end if;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.month_reopened', 'organization', v_actor.org_id,
    jsonb_build_object('month', v_month, 'employees', v_n, 'reason', v_reason), 'business');
  return hrms.ok(jsonb_build_object('month', v_month, 'reopened', v_n));
end;
$$;

-- ----------------------------------------- existing functions, with the final amount

-- from 20261222150000_leave_and_pay_rules.sql
create or replace function public.save_pay_adjustment(p_employee_id uuid, p_month date, p_label text, p_amount numeric)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_month date := date_trunc('month', p_month)::date;
  v_label text := hrms.clean_text(p_label, 120);
  v_errors jsonb := '{}'::jsonb;
  v_id uuid;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own salary is changed by an Admin.');
  end if;
  if not exists (select 1 from hrms.employees where id = p_employee_id and org_id = v_actor.org_id) then
    perform hrms.raise_error('NOT_FOUND', 'That employee was not found.');
  end if;
  if hrms.pay_is_final(p_employee_id, v_month) then
    perform hrms.raise_error('CONFLICT', 'This month is final. Change the final salary instead.');
  end if;
  if v_month is null or v_month > date_trunc('month', hrms.org_today(v_actor.org_id))::date then
    v_errors := v_errors || '{"month":"Choose this month or an earlier one"}';
  end if;
  if v_label is null or char_length(v_label) < 2 then v_errors := v_errors || '{"label":"Say what it is for"}'; end if;
  if p_amount is null or p_amount = 0 or abs(p_amount) > 10000000 or p_amount <> round(p_amount, 2) then
    v_errors := v_errors || '{"amount":"Enter an amount like 1500"}';
  end if;
  if v_errors <> '{}'::jsonb then
    perform hrms.raise_error('VALIDATION_FAILED', 'Please check the highlighted fields.', v_errors);
  end if;
  insert into hrms.pay_adjustments (org_id, employee_id, salary_month, label, amount, created_by)
  values (v_actor.org_id, p_employee_id, v_month, v_label, p_amount, v_actor.employee_id) returning id into v_id;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.adjustment_added', 'employee', p_employee_id,
    jsonb_build_object('month', v_month, 'label', v_label, 'amount', p_amount), 'business', p_employee_id);
  return hrms.ok(jsonb_build_object('id', v_id));
end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
create or replace function public.remove_pay_adjustment(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_row hrms.pay_adjustments;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_row from hrms.pay_adjustments
  where id = p_id and org_id = v_actor.org_id and removed_at is null for update;
  if not found then perform hrms.raise_error('NOT_FOUND', 'This was already removed.'); end if;
  if v_row.employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own salary is changed by an Admin.');
  end if;
  if hrms.pay_is_final(v_row.employee_id, v_row.salary_month) then
    perform hrms.raise_error('CONFLICT', 'This month is final. Change the final salary instead.');
  end if;
  update hrms.pay_adjustments set removed_at = now(), removed_by = v_actor.employee_id where id = v_row.id;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'salary.adjustment_removed', 'employee', v_row.employee_id,
    jsonb_build_object('month', v_row.salary_month, 'label', v_row.label, 'amount', v_row.amount), 'business', v_row.employee_id);
  return hrms.ok(jsonb_build_object('id', v_row.id));
end;
$$;

-- from 20261001200000_salary_sheets.sql
create or replace function public.set_payslip_amount(p_employee_id uuid, p_salary_month date, p_net_amount numeric)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_slip hrms.payslips;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  if p_employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own salary is changed by an Admin.');
  end if;
  if p_net_amount is not null and (p_net_amount < 0 or p_net_amount > 100000000) then
    perform hrms.raise_error('VALIDATION_FAILED', 'Enter a valid amount.', '{"net_amount":"Between 0 and 10,00,00,000"}');
  end if;
  select * into v_slip from hrms.payslips
  where employee_id = p_employee_id and salary_month = date_trunc('month', p_salary_month)::date
    and org_id = v_actor.org_id
  for update;
  if not found then
    perform hrms.raise_error('NOT_FOUND', 'Upload the payslip for this month first.');
  end if;
  if v_slip.net_amount is distinct from round(p_net_amount, 2) and hrms.pay_is_final(p_employee_id, v_slip.salary_month) then
    perform hrms.raise_error('CONFLICT', 'The salary for this month is final. Change it in Payroll, under Salary.');
  end if;
  update hrms.payslips set net_amount = round(p_net_amount, 2), version = version + 1
  where id = v_slip.id returning * into v_slip;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'payslip.amount_set', 'payslip', v_slip.id,
    jsonb_build_object('salary_month', v_slip.salary_month), 'business', p_employee_id);
  update hrms.sheet_sync set sync_requested_at = now() where org_id = v_actor.org_id and enabled;
  return hrms.ok(jsonb_build_object('payslip_id', v_slip.id, 'salary_month', v_slip.salary_month,
                                    'net_amount', v_slip.net_amount), v_slip.version);
end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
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
  if v_own or hrms.can_manage_payroll(v_actor) then
    v_summary := hrms.with_final(v_summary, v_emp, v_month, hrms.can_manage_payroll(v_actor));
  else
    v_summary := v_summary - 'monthly_salary' - 'per_day_amount' - 'estimated_deduction' - 'estimated_pay'
                           - 'earned_so_far' - 'additions' - 'other_cuts' - 'adjustments';
  end if;
  return hrms.ok(v_summary || jsonb_build_object('employee', (
    select jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.full_name,
                              'position_label', e.position_label, 'designation', e.designation)
    from hrms.employees e where e.id = v_emp)));
end;
$$;

-- from 20261222150000_leave_and_pay_rules.sql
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
  select d.employee_id, hrms.with_final(d.summary, d.employee_id, v_month, true)
  from hrms.month_deductions(v_actor.org_id, v_ids, v_month, clock_timestamp()) d;

  select jsonb_build_object(
    'employees', count(*),
    'late_penalty_days', coalesce(sum((summary ->> 'late_penalty_days')::numeric), 0),
    'unpaid_with_permission_days', coalesce(sum((summary ->> 'unpaid_with_permission_days')::numeric), 0),
    'unpaid_without_permission_days', coalesce(sum((summary ->> 'unpaid_without_permission_days')::numeric), 0),
    'permission_days', coalesce(sum((summary ->> 'permission_days')::numeric), 0),
    'additions', coalesce(sum((summary ->> 'additions')::numeric), 0),
    'other_cuts', coalesce(sum((summary ->> 'other_cuts')::numeric), 0),
    'cut_days', coalesce(sum((summary ->> 'cut_days')::numeric), 0),
    'estimated_deduction', coalesce(sum((summary ->> 'estimated_deduction')::numeric), 0),
    'earned_so_far', coalesce(sum((summary ->> 'earned_so_far')::numeric), 0),
    'estimated_pay', coalesce(sum((summary ->> 'estimated_pay')::numeric), 0),
    -- The final amount where one is set, else the pay so far.
    'to_pay', coalesce(sum(coalesce((summary ->> 'final_amount')::numeric, (summary ->> 'earned_so_far')::numeric)), 0),
    'finalised', count(*) filter (where summary ->> 'finalised_at' is not null),
    'not_final', count(*) filter (where summary ->> 'finalised_at' is null and summary ->> 'monthly_salary' is not null),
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

select hrms.apply_api_grants();
