-- PSD-001..: a payslip can always be deleted, also after a failed upload, and
-- its file really leaves storage.
begin;
select test.standard_org();
select test.as_admin_db();
create or replace function pg_temp.m() returns date language sql as $$
  select (date_trunc('month', current_date) - interval '2 months')::date $$;
-- A payslip whose versions are in the given states, oldest first.
create or replace function pg_temp.slip(p_code text, p_states text[], p_expires interval default '-1 hour') returns uuid
language plpgsql security definer as $$
declare v_org uuid := test.org('TEST_ORG'); v_rec uuid; v_ver uuid; v_id uuid; v_cur uuid; s text; n integer := 0;
begin
  insert into hrms.file_records (org_id, owner_employee_id, class, period_start, period_end)
  values (v_org, test.emp(p_code), 'payslip', pg_temp.m(), (pg_temp.m() + interval '1 month - 1 day')::date) returning id into v_rec;
  foreach s in array p_states loop
    n := n + 1;
    insert into hrms.file_versions (org_id, file_record_id, version_no, state, object_key, size_bytes, sha256, detected_mime,
      published_at, upload_expires_at, reserved_bytes)
    values (v_org, v_rec, n, s,
      case when s in ('published', 'superseded', 'validated') then v_org || '/' || gen_random_uuid() end,
      case when s in ('published', 'superseded', 'validated') then 1000 end,
      case when s in ('published', 'superseded', 'validated') then repeat('a', 64) end, 'application/pdf',
      case when s = 'published' then now() end, now() + p_expires, case when s = 'requested' then 500 else 0 end) returning id into v_ver;
    if s = 'published' then v_cur := v_ver; end if;
  end loop;
  update hrms.file_records set current_version_id = v_cur where id = v_rec;
  insert into hrms.payslips (org_id, employee_id, salary_month, file_record_id, current_file_version_id, published_at, net_amount)
  values (v_org, test.emp(p_code), pg_temp.m(), v_rec, v_cur, case when v_cur is not null then now() end,
    case when v_cur is not null then 25000 end) returning id into v_id;
  return v_id;
end $$;
insert into hrms.storage_ledger (org_id, used_bytes, reserved_bytes) values (test.org('TEST_ORG'), 5000, 1500)
on conflict (org_id) do update set used_bytes = 5000, reserved_bytes = 1500;
create temporary table s as select
  pg_temp.slip('EMP01', array['rejected', 'published']) as mixed,
  pg_temp.slip('EMP02', array['rejected']) as failed,
  pg_temp.slip('EMP03', array['requested']) as stuck;
grant select on s to authenticated;
create or replace function pg_temp.listed(p_code text) returns integer language sql as $$
  select (public.list_payslip_uploads(test.emp(p_code), null) -> 'data' ->> 'total')::integer $$;

select test.login('HR01');
select test.eq(pg_temp.listed('EMP01'), 1, 'PSD-001 a published payslip is listed');
select test.ok(public.remove_payslip((select mixed from s), 'Wrong file', 1) is not null, 'PSD-002 it is deleted');
select test.eq(pg_temp.listed('EMP01'), 0, 'PSD-003 it leaves the list although an earlier upload had failed');
select test.ok(public.remove_payslip((select failed from s), 'Wrong file', 1) is not null, 'PSD-004 a failed upload can be cleared');
select test.eq(pg_temp.listed('EMP02'), 0, 'PSD-005 and leaves the list');
select test.ok(public.remove_payslip((select stuck from s), 'Wrong file', 1) is not null, 'PSD-006 an upload that never finished can be cleared');
select test.eq(pg_temp.listed('EMP03'), 0, 'PSD-007 and leaves the list');
select test.throws(format('select public.remove_payslip(%L, %L, 2)', (select failed from s), 'Wrong file'), 'CONFLICT', 'PSD-008 only once');
select test.as_admin_db();
select test.eq((select used_bytes || '/' || reserved_bytes from hrms.storage_ledger where org_id = test.org('TEST_ORG')), '4000/1000',
  'PSD-009 the space is given back');
create temporary table busy as select pg_temp.slip('HR01', array['requested'], '10 minutes') as id;
grant select on busy to authenticated;
select test.login('ADMIN01');
select test.throws(format('select public.remove_payslip(%L, %L, 1)', (select id from busy), 'Wrong file'), 'VALIDATION_FAILED',
  'PSD-010 not while a file is uploading');

-- The removal queue.
select test.as_admin_db();
select test.eq((select count(*)::integer from hrms.file_purge_queue), 1, 'PSD-011 only the stored file is queued');
update hrms.file_purge_queue set attempts = 40;
select test.as_service();
create temporary table c as select public.internal_file_purge_claim() as j;
select test.eq((select jsonb_array_length(j) from c), 1, 'PSD-012 a long storage outage does not leave a file behind');
select test.as_admin_db();
delete from hrms.file_purge_queue;
create temporary table kept as select pg_temp.slip('MGR01', array['published']) as id;
insert into hrms.file_purge_queue (org_id, file_version_id, object_key)
select v.org_id, v.id, v.object_key from hrms.file_versions v join hrms.payslips p on p.current_file_version_id = v.id
where p.id = (select id from kept);
select test.as_service();
select test.eq(jsonb_array_length(public.internal_file_purge_claim()), 0, 'PSD-013 a file that is in use is never removed');
select test.as_admin_db();

-- The yearly archive.
create temporary table fake_items (file_version_id uuid);
create trigger t before insert on pg_temp.fake_items for each row execute function hrms.export_items_skip_removed();
insert into pg_temp.fake_items (file_version_id) select current_file_version_id from hrms.payslips where current_file_version_id is not null
union all select id from hrms.file_versions where state = 'deleted';
select test.eq((select count(*)::integer from pg_temp.fake_items), 1, 'PSD-014 the yearly archive has the kept payslip, not the deleted ones');
rollback;
