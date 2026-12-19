-- HALF-DAY-001..005: only HR and Admin mark a half day, with a clear half and
-- reason, never for themselves, and never twice for the same day.
begin;
select test.standard_org();
select test.as_admin_db();

select test.login('EMP01');
select test.throws(format($q$select public.mark_half_day(%L, current_date, 'first', 'Doctor visit')$q$, test.emp('EMP01')),
  'ACCESS_DENIED', 'HALF-DAY-001 an employee cannot mark a half day');
select test.throws($$select public.list_half_days()$$, 'ACCESS_DENIED',
  'HALF-DAY-001 an employee cannot list half days');

select test.login('HR01');
select test.throws(format($q$select public.mark_half_day(%L, current_date, 'morning', 'Doctor visit')$q$, test.emp('EMP01')),
  'VALIDATION_FAILED', 'HALF-DAY-002 only first or second half is accepted');
select test.throws(format($q$select public.mark_half_day(%L, current_date, 'first', 'no')$q$, test.emp('EMP01')),
  'VALIDATION_FAILED', 'HALF-DAY-003 a reason is required');
select test.throws(format($q$select public.mark_half_day(%L, current_date, 'first', 'Doing my own')$q$, test.emp('HR01')),
  'ACCESS_DENIED', 'HALF-DAY-004 HR cannot mark their own half day');
select test.throws(format($q$select public.mark_half_day(%L, current_date + 400, 'first', 'Too far away')$q$, test.emp('EMP01')),
  'VALIDATION_FAILED', 'HALF-DAY-005 a day far outside the window is refused');
select test.eq(jsonb_array_length(public.list_half_days() -> 'data'), 0, 'HALF-DAY-005 nothing is marked yet');

-- OUTDOOR-ASK-001..002: a past day needs the time started; a future day is refused.
select test.login('EMP01');
select test.throws($$select public.outdoor_punch_in('Client visit at site', null, null, null, (current_date - 2)::text, null)$$,
  'VALIDATION_FAILED', 'OUTDOOR-ASK-001 a past day needs the time started');
select test.throws($$select public.outdoor_punch_in('Client visit at site', null, null, null, (current_date + 2)::text, '10:00')$$,
  'VALIDATION_FAILED', 'OUTDOOR-ASK-002 a future day is refused');
select test.throws($$select public.outdoor_punch_in('Client visit at site', null, null, null, (current_date - 30)::text, '10:00')$$,
  'VALIDATION_FAILED', 'OUTDOOR-ASK-002 more than 7 days back is refused');

rollback;
