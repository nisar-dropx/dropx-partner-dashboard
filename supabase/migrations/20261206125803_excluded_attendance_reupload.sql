begin;
-- Compact indexed lookup: no personal data or full imported workbook is fetched
-- merely to decide whether an excluded file may be intentionally submitted again.
create or replace function public.workforce_payout_import_replay_state(
 p_company uuid,p_from date,p_to date,p_fingerprint text
) returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('id',b.id,'revoked',v.batch_id is not null,
  'excludedAttendanceOnly',b.status='committed' and exists(select 1 from public.workforce_payout_import_rows r where r.batch_id=b.id)
   and not exists(select 1 from public.workforce_payout_import_rows r where r.batch_id=b.id
    and (r.input_type<>'ATTENDANCE'
     or public.workforce_manual_attendance_row_allowed(r.company_id,r.effective_from,r.batch_id)
     or public.workforce_manual_attendance_row_allowed(r.company_id,r.effective_to,r.batch_id))))
 from public.workforce_payout_import_batches b
 left join public.workforce_payout_import_revocations v on v.batch_id=b.id and v.company_id=p_company
 where b.company_id=p_company and b.effective_from=p_from and b.effective_to=p_to and b.file_sha256=p_fingerprint;
$$;
revoke all on function public.workforce_payout_import_replay_state(uuid,date,date,text) from public,anon,authenticated;
grant execute on function public.workforce_payout_import_replay_state(uuid,date,date,text) to service_role;
notify pgrst,'reload schema';
commit;
