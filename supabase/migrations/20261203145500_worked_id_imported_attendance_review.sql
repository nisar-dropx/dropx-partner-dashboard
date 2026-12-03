-- Reviewed attendance overlays the import; source uploads and punches remain intact.
alter table public.workforce_worked_id_reviews add column if not exists attendance_adjustments jsonb not null default '[]';

create or replace function public.worked_id_attendance_adjustments(p_company uuid,p_worker uuid,p_date date,p_decision text)
returns jsonb language plpgsql set search_path='' as $$
declare a record; requested jsonb; entry jsonb; result jsonb:='[]'; delta numeric; total numeric; count_inputs integer:=0;
begin
 if p_decision not in ('not_worked','confirmed_work') then return result;end if;
 requested:=coalesce(nullif(current_setting('app.worked_id_attendance_entry',true),'')::jsonb,'{}');
 if exists(select 1 from public.workforce_payout_attendance_overrides where company_id=p_company and workforce_id=p_worker and work_date=p_date)
 and (requested->>'workerId' is distinct from p_worker::text or requested->>'date' is distinct from p_date::text or jsonb_typeof(requested->'attendanceAdjustments') is distinct from 'array')
 then raise exception 'Open this date in Worked ID review to confirm the imported attendance correction.';end if;
 for a in select * from public.workforce_payout_attendance_values where company_id=p_company and workforce_id=p_worker
   and p_date between effective_from and effective_to for update loop
  count_inputs:=count_inputs+1;
  if a.attendance_basis<>'days' then raise exception 'This date has a bulk hours upload. Split it into dated attendance before reviewing this day.';end if;
  if requested->>'workerId' is distinct from p_worker::text or requested->>'date' is distinct from p_date::text
    or jsonb_typeof(requested->'attendanceAdjustments') is distinct from 'array'
  then raise exception 'Choose whether this day is already included in the uploaded attendance total.';end if;
  select value into entry from jsonb_array_elements(requested->'attendanceAdjustments') where value->>'id'=a.id::text;
  if entry is null or (entry->>'quantity')::numeric is distinct from a.quantity
   or (entry->>'updatedAt')::timestamptz is distinct from a.updated_at
  then raise exception 'Uploaded attendance changed. Refresh this day before saving.';end if;
  delta:=(entry->>'delta')::numeric;
  if delta is null or (p_decision='not_worked' and delta not in(-1,0)) or (p_decision='confirmed_work' and delta not in(0,1))
  then raise exception 'Choose the attendance-total adjustment for this date.';end if;
  select a.quantity+delta+coalesce(sum((x->>'delta')::numeric),0) into total
   from public.workforce_worked_id_reviews r cross join lateral jsonb_array_elements(r.attendance_adjustments) x
   where r.company_id=p_company and r.workforce_id=p_worker and r.work_date<>p_date
    and r.decision in('not_worked','confirmed_work') and x->>'id'=a.id::text;
  if total<0 or total>(a.effective_to-a.effective_from+1)-(case when p_decision='not_worked' then 1 else 0 end)
   -(select count(*) from public.workforce_worked_id_reviews r where r.company_id=p_company and r.workforce_id=p_worker and r.decision='not_worked' and r.work_date<>p_date and r.work_date between a.effective_from and a.effective_to)
  then raise exception 'The reviewed attendance total exceeds the eligible days or would become negative. Check the uploaded total and earlier reviews.';end if;
  result:=result||jsonb_build_array(jsonb_build_object('id',a.id,'quantity',a.quantity,'updatedAt',a.updated_at,'delta',delta));
 end loop;
 if count_inputs>1 then raise exception 'Overlapping attendance uploads cover this date. Reconcile those ranges before review.';end if;
 return result;
end $$;
revoke all on function public.worked_id_attendance_adjustments(uuid,uuid,date,text) from public,anon,authenticated;
grant execute on function public.worked_id_attendance_adjustments(uuid,uuid,date,text) to service_role;

do $migration$
declare body text; start_at integer; end_at integer;
begin
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('attendance_adjustments=excluded.attendance_adjustments' in body)=0 then
  start_at:=position('if p_decision in (''not_worked'',''confirmed_work'') and (exists' in body);
  end_at:=position('if p_decision=''worked'' and jsonb_array_length(p_shares)=0' in body);
  -- Remove only the obsolete imported-input rejection, preserving own-work checks.
  if start_at=0 then raise exception 'Imported attendance guard changed';end if;
  end_at:=position('end if;' in substring(body from start_at))+start_at+length('end if;')-1;
  body:=substring(body from 1 for start_at-1)||substring(body from end_at);
  body:=replace(body,'work_date,decision,reason,updated_by,payroll_station_id)', 'work_date,decision,reason,updated_by,attendance_adjustments,payroll_station_id)');
  body:=replace(body,'p_date,p_decision,btrim(p_reason),p_actor,case', 'p_date,p_decision,btrim(p_reason),p_actor,public.worked_id_attendance_adjustments(p_company,p_worker,p_date,p_decision),case');
  body:=replace(body,'set station_id=excluded.station_id,','set attendance_adjustments=excluded.attendance_adjustments,station_id=excluded.station_id,');
  execute body;
 end if;
 body:=pg_get_functiondef('public.save_workforce_worked_id_batch(uuid,uuid,jsonb)'::regprocedure);
 if position('app.worked_id_attendance_entry' in body)=0 then
  body:=replace(body,'worker:=(e->>''workerId'')::uuid;', 'perform set_config(''app.worked_id_attendance_entry'',e::text,true); worker:=(e->>''workerId'')::uuid;');
  body:=replace(body,'results:=results||jsonb_build_array(result);','perform set_config(''app.worked_id_attendance_entry'','''',true); results:=results||jsonb_build_array(result);');
  execute body;
 end if;
 body:=pg_get_functiondef('public.worked_id_validate_absent_owner(uuid,uuid,date)'::regprocedure);
 if position('Review the ID owner''s uploaded attendance' in body)=0 then
  body:=replace(body,'if exists(select 1 from public.workforce_payout_attendance_values a',
   'if not exists(select 1 from public.workforce_worked_id_reviews r where r.company_id=p_company and r.workforce_id=p_worker and r.work_date=p_date and r.decision=''not_worked'') and (exists(select 1 from public.workforce_payout_attendance_values a');
  body:=replace(body,'then raise exception ''The ID owner has imported attendance. Resolve that input before marking absent.'';',
   ') then raise exception ''Review the ID owner''''s uploaded attendance for this date first, then reassign the work.'';');
  execute body;
 end if;
end $migration$;

-- Same columns as the source tables: trusted payout readers switch to these views.
do $views$
declare columns text;
begin
 select string_agg(case when attname='quantity' then
  'a.quantity+coalesce((select sum((x->>''delta'')::numeric) from public.workforce_worked_id_reviews r cross join lateral jsonb_array_elements(r.attendance_adjustments) x where r.company_id=a.company_id and r.workforce_id=a.workforce_id and r.decision in(''not_worked'',''confirmed_work'') and x->>''id''=a.id::text),0) as quantity'
  else 'a.'||quote_ident(attname) end,',' order by attnum) into columns from pg_attribute
  where attrelid='public.workforce_payout_attendance_values'::regclass and attnum>0 and not attisdropped;
 execute 'create or replace view public.workforce_reviewed_attendance_values with(security_invoker=true) as select '||columns||',a.quantity as original_quantity from public.workforce_payout_attendance_values a';
 select string_agg(case when attname='attendance_status' then 'case when r.decision=''not_worked'' then ''A'' when r.decision=''confirmed_work'' then ''P'' else a.attendance_status end as attendance_status'
  when attname in('work_minutes','work_day_units') then 'case when r.decision=''not_worked'' then 0 else a.'||quote_ident(attname)||' end as '||quote_ident(attname)
  else 'a.'||quote_ident(attname) end,',' order by attnum) into columns from pg_attribute
  where attrelid='public.workforce_payout_attendance_overrides'::regclass and attnum>0 and not attisdropped;
 execute 'create or replace view public.workforce_reviewed_attendance_overrides with(security_invoker=true) as select '||columns||' from public.workforce_payout_attendance_overrides a left join public.workforce_worked_id_reviews r on r.company_id=a.company_id and r.workforce_id=a.workforce_id and r.work_date=a.work_date';
end $views$;
revoke all on public.workforce_reviewed_attendance_values,public.workforce_reviewed_attendance_overrides from public,anon,authenticated;
grant select on public.workforce_reviewed_attendance_values,public.workforce_reviewed_attendance_overrides to service_role;

create or replace function public.guard_reviewed_attendance_total() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and (to_jsonb(new)-'updated_at')=(to_jsonb(old)-'updated_at') then return new;end if;
 perform public.lock_workforce_payment_allocation_company(old.company_id);
 if exists(select 1 from public.workforce_worked_id_reviews r cross join lateral jsonb_array_elements(r.attendance_adjustments) x
  where r.company_id=old.company_id and r.decision in('not_worked','confirmed_work') and x->>'id'=old.id::text)
 then raise exception 'This attendance total has reviewed day adjustments. Reopen those days before replacing or deleting the upload.';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
revoke all on function public.guard_reviewed_attendance_total() from public,anon,authenticated;
drop trigger if exists zz_reviewed_attendance_total_guard on public.workforce_payout_attendance_values;
create trigger zz_reviewed_attendance_total_guard before update or delete on public.workforce_payout_attendance_values for each row execute function public.guard_reviewed_attendance_total();
notify pgrst,'reload schema';
