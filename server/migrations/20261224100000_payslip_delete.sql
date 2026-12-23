-- Deleting a payslip.
--  * It leaves the list also when an earlier upload for the month had failed,
--    and a failed or unfinished upload can be cleared.
--  * The queue of removed files is now emptied by the server ("files.purge" in
--    server/src/jobs.rs); until now nothing read it, so the files stayed in storage.
--  * The yearly archive no longer expects a deleted payslip.

create or replace function public.remove_payslip(p_payslip_id uuid, p_reason text, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor hrms.actor := hrms.current_actor();
  v_slip hrms.payslips;
  v_reason text := hrms.clean_text(p_reason, 300);
  v_bytes bigint;
  v_reserved bigint;
begin
  if not hrms.can_manage_payroll(v_actor) then perform hrms.raise_error('ACCESS_DENIED'); end if;
  select * into v_slip from hrms.payslips where id = p_payslip_id and org_id = v_actor.org_id for update;
  if not found then perform hrms.raise_error('NOT_FOUND', 'This payslip no longer exists.'); end if;
  if v_slip.employee_id = v_actor.employee_id and not hrms.is_admin(v_actor) then
    perform hrms.raise_error('ACCESS_DENIED', 'Your own payslip is changed by an Admin.');
  end if;
  if v_slip.version is distinct from p_expected_version then
    perform hrms.raise_error('STALE_VERSION', 'This payslip changed. Reload and try again.', null, true);
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    perform hrms.raise_error('VALIDATION_FAILED', 'Say why it is deleted.', '{"reason":"Required"}'::jsonb);
  end if;
  perform 1 from hrms.file_versions where file_record_id = v_slip.file_record_id for update;
  if exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id
             and state in ('requested', 'quarantined') and upload_expires_at > now()) then
    perform hrms.raise_error('VALIDATION_FAILED', 'A file is still uploading. Try again in a few minutes.', null, true);
  end if;
  if exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id and state = 'deletion_pending') then
    perform hrms.raise_error('PERIOD_BUSY', 'Files for this period are being cleaned up. Try again later.', null, true);
  end if;
  if exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id and state = 'archived') then
    perform hrms.raise_error('CONFLICT', 'This payslip is in a closed yearly archive and cannot be deleted.');
  end if;
  if not exists (select 1 from hrms.file_versions where file_record_id = v_slip.file_record_id
                 and state <> 'deleted') then
    perform hrms.raise_error('CONFLICT', 'This payslip is already deleted.');
  end if;

  -- Failed and unfinished uploads go too: one of those used to keep the payslip
  -- in the list, without a way to delete it.
  insert into hrms.file_purge_queue (org_id, file_version_id, object_key)
  select v.org_id, v.id, v.object_key from hrms.file_versions v
  where v.file_record_id = v_slip.file_record_id and v.state <> 'deleted' and v.object_key is not null;
  select coalesce(sum(size_bytes) filter (where state in ('validated', 'published', 'superseded')), 0),
         coalesce(sum(reserved_bytes), 0)
    into v_bytes, v_reserved
  from hrms.file_versions where file_record_id = v_slip.file_record_id and state <> 'deleted';
  update hrms.file_versions v
     set state = 'deleted', deleted_at = now(), deleted_by = v_actor.employee_id, reserved_bytes = 0,
         tombstone = jsonb_build_object('sha256', v.sha256, 'size_bytes', v.size_bytes, 'removed', true,
                                        'deleted_at', now())
   where v.file_record_id = v_slip.file_record_id and v.state <> 'deleted';
  update hrms.storage_ledger
     set used_bytes = greatest(0, used_bytes - v_bytes), reserved_bytes = greatest(0, reserved_bytes - v_reserved),
         updated_at = now()
  where org_id = v_actor.org_id;
  update hrms.file_records set current_version_id = null where id = v_slip.file_record_id;
  update hrms.payslips
     set current_file_version_id = null, published_at = null, published_by = null, net_amount = null, version = version + 1
   where id = v_slip.id returning * into v_slip;
  perform hrms.mark_exports_stale(v_actor.org_id, v_slip.salary_month, v_slip.salary_month, 'Files changed after the export');
  update hrms.sheet_sync set sync_requested_at = now() where org_id = v_actor.org_id and enabled;
  perform hrms.audit(v_actor.org_id, v_actor.employee_id, 'payslip.removed', 'payslip', v_slip.id,
    jsonb_build_object('salary_month', v_slip.salary_month, 'reason', v_reason, 'bytes', v_bytes), 'business', v_slip.employee_id);
  return hrms.ok(jsonb_build_object('payslip_id', v_slip.id, 'salary_month', v_slip.salary_month), v_slip.version);
end;
$$;

-- Payslips that were deleted before but stayed in the list: only the failed
-- uploads from before the deletion are left of them.
update hrms.file_versions v
   set state = 'deleted', deleted_at = now(), tombstone = jsonb_build_object('removed', true, 'deleted_at', now())
  from hrms.payslips p
 where p.file_record_id = v.file_record_id and p.current_file_version_id is null and v.state = 'rejected'
   and exists (select 1 from hrms.file_versions d where d.file_record_id = v.file_record_id and d.state = 'deleted'
               and (d.tombstone ->> 'removed')::boolean and d.deleted_at > v.created_at);

-- Only files that are really deleted are handed out. Those that failed often
-- come last, and are given up after 500 tries (about five days) instead of 10.
create or replace function public.internal_file_purge_claim() returns jsonb
language sql
security definer
set search_path = ''
as $$
  with c as (
    update hrms.file_purge_queue q set attempts = q.attempts + 1
    where q.id in (select x.id from hrms.file_purge_queue x join hrms.file_versions v on v.id = x.file_version_id
                   where x.attempts < 500 and v.state = 'deleted' order by x.attempts, x.id limit 200
                   for update of x skip locked)
    returning q.id, q.object_key
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'key', object_key)), '[]'::jsonb) from c;
$$;

-- A removed file never was in the local archive. (A payslip keeps its record,
-- because the month can be uploaded again, so removed_at is not set on it.)
create or replace function hrms.export_items_skip_removed() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.file_version_id is not null and exists (
       select 1 from hrms.file_versions v
       where v.id = new.file_version_id and v.state = 'deleted'
         and coalesce((v.tombstone ->> 'removed')::boolean, false)) then
    return null;
  end if;
  return new;
end;
$$;

select hrms.apply_api_grants();
