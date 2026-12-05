begin;

-- Attendance corrections are live inputs, never edits to an existing bank file.
-- Keep the existing company/worker locks and every other source/payment guard.
do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.guard_workforce_payout_source_during_bank_processing()'::regprocedure);
 if position('-- attendance-edit-during-processing' in body)=0 then
  anchor:='  perform public.workforce_assert_payout_not_processing(';
  if position(anchor in body)=0 then raise exception 'Attendance processing guard anchor missing.';end if;
  body:=overlay(body placing $allow$
  -- attendance-edit-during-processing
  if tg_table_name in ('workforce_payout_attendance_values','workforce_payout_attendance_overrides') then
    if tg_op='DELETE' then return old;end if;
    return new;
  end if;
$allow$ from position(anchor in body) for 0);
  execute body;
 end if;
end $patch$;

-- A new upload/edit can supersede an excluded input; untouched historical
-- batches remain excluded. Batch provenance, not an incidental row timestamp,
-- decides whether the user has supplied a new value.
alter table public.workforce_manual_attendance_exclusions add column if not exists new_edits_from timestamptz;
update public.workforce_manual_attendance_exclusions
 set new_edits_from=clock_timestamp()
 where company_id='43866344-b550-4e8a-9a2d-9d23f3d8a997'
 and period_start='2026-11-01' and period_end='2026-11-30' and new_edits_from is null;

create or replace function public.workforce_manual_attendance_allowed(p_company uuid,p_date date)
returns boolean language sql stable set search_path='' as $$
 select not exists(select 1 from public.workforce_manual_attendance_exclusions e
 where e.company_id=p_company and p_date between e.period_start and e.period_end and e.new_edits_from is null)
$$;

create or replace function public.workforce_manual_attendance_row_allowed(p_company uuid,p_date date,p_batch uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select not exists(select 1 from public.workforce_manual_attendance_exclusions e
 where e.company_id=p_company and p_date between e.period_start and e.period_end
 and (e.new_edits_from is null or not exists(select 1 from public.workforce_payout_import_batches b
  where b.company_id=p_company and b.id=p_batch and b.created_at>=e.new_edits_from)))
$$;
revoke all on function public.workforce_manual_attendance_row_allowed(uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.workforce_manual_attendance_row_allowed(uuid,date,uuid) to service_role;

do $reads$
declare body text; replacement text; fn record; view_name text; date_column text;
begin
 foreach view_name in array array['workforce_reviewed_attendance_values','workforce_reviewed_attendance_overrides'] loop
  date_column:=case when view_name='workforce_reviewed_attendance_values' then 'effective_from' else 'work_date' end;
  body:=pg_get_viewdef(('public.'||view_name)::regclass,true);
  if position('workforce_manual_attendance_row_allowed' in body)>0 then continue;end if;
  replacement:=regexp_replace(body,'(public\.)?workforce_manual_attendance_allowed\((a\.)?company_id,\s*(a\.)?'||date_column||'\)',
   'public.workforce_manual_attendance_row_allowed(a.company_id,a.'||date_column||',a.source_batch_id)','g');
  if replacement=body then raise exception 'Attendance exclusion view anchor missing: %',view_name;end if;
  execute 'create or replace view public.'||view_name||' with(security_invoker=true) as '||replacement;
 end loop;
 for fn in select oid,proname from pg_proc where pronamespace='public'::regnamespace
  and proname in ('worked_id_attendance_adjustments','worked_id_validate_absent_owner','assign_worked_id_performer') loop
  body:=pg_get_functiondef(fn.oid);
  if position('workforce_manual_attendance_row_allowed' in body)>0 then continue;end if;
  if fn.proname='worked_id_attendance_adjustments' then
   replacement:=replace(body,
    'from public.workforce_payout_attendance_values where company_id=p_company and workforce_id=p_worker and public.workforce_manual_attendance_allowed(p_company,p_date)',
    'from public.workforce_payout_attendance_values as attendance_source where company_id=p_company and workforce_id=p_worker and public.workforce_manual_attendance_row_allowed(p_company,p_date,attendance_source.source_batch_id)');
  else
   replacement:=replace(body,'public.workforce_manual_attendance_allowed(p_company,p_date)',
    'public.workforce_manual_attendance_row_allowed(p_company,p_date,a.source_batch_id)');
  end if;
  if replacement=body then raise exception 'Attendance exclusion function anchor missing: %',fn.proname;end if;
  execute replacement;
 end loop;
end $reads$;
notify pgrst,'reload schema';
commit;
