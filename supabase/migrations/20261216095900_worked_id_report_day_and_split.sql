-- The station on a dated import is the work location. Never transfer the
-- permanent provider mapping to correct a single report.
do $migration$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.save_workforce_worked_id_review(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('app.worked_id_split_owner' in body)=0 then
  anchor:=$a$p_decision='confirmed_work' and public.worked_id_review_pay_station$a$;
  if position(anchor in body)=0 then raise exception 'Review eligibility changed';end if;
  body:=replace(body,anchor,$a$p_decision in ('confirmed_work','not_worked') and public.worked_id_review_pay_station$a$);
  anchor:='perform public.worked_id_validate_absent_owner(p_company,x,p_date);';
  if position(anchor in body)=0 then raise exception 'Owner validation changed';end if;
  -- Only defer the first half of an atomic two-recipient allocation.
  body:=replace(body,anchor,$a$if current_setting('app.worked_id_split_owner',true) is distinct from x::text then
    perform public.worked_id_validate_absent_owner(p_company,x,p_date);
  end if;$a$);
  execute body;
 end if;
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('app.worked_id_split_first' in body)=0 then
  anchor:=$a$case when p_decision='confirmed_work' then public.worked_id_review_pay_station(p_company,p_worker,p_station,p_date) else p_station end$a$;
  if position(anchor in body)=0 then raise exception 'Pay station projection changed';end if;
  body:=replace(body,anchor,$a$case when p_decision in ('confirmed_work','not_worked') then coalesce(public.worked_id_review_pay_station(p_company,p_worker,p_station,p_date),p_station) else p_station end$a$);
  anchor:=$a$if not (item->>'owner_worked')::boolean and n+consumed<>$a$;
  if position(anchor in body)=0 then raise exception 'Share validation changed';end if;
  body:=replace(body,anchor,$a$if not (item->>'owner_worked')::boolean and current_setting('app.worked_id_split_first',true) is distinct from s.id::text and n+consumed<>$a$);
  -- The day can be absent only if no delivery ID for this worker was
  -- simultaneously mapped to somebody else, even across two stations.
  anchor:='if p_decision=''not_worked'' and exists(';
  if position(anchor in body)=0 then raise exception 'Absence validation changed';end if;
  body:=replace(body,anchor,$a$if p_decision='not_worked' and exists(
   select 1 from public.cps_shipment_daily d
   join public.field_executive_provider_mappings pm on pm.company_id=d.company_id and upper(btrim(pm.provider_member_id))=upper(btrim(d.provider_employee_id))
   join public.providers pr on pr.id=pm.provider_id and pr.company_id=pm.company_id
   join public.workforce o on o.company_id=pm.company_id and coalesce(pm.workforce_id,pm.contractor_id,pm.employee_id,pm.field_executive_id) in(o.id,o.source_profile_id)
   where d.company_id=p_company and d.work_date=p_date and d.total_delivery>0
    and pm.status in('active','closed') and p_date between pm.effective_from and coalesce(pm.effective_to,p_date)
    and upper(pr.code||' '||pr.name) like '%'||upper(d.client)||'%'
   group by d.id having bool_or(o.id=p_worker) and count(distinct o.id)>1
  ) then raise exception 'Resolve the conflicting ID owners for this date before marking absent.';end if;
  $a$||anchor);
  anchor:='perform public.worked_id_check_open(p_company,owners[1],p_date);';
  if position(anchor in body)=0 then raise exception 'Source owner guard changed';end if;
  body:=replace(body,anchor,$a$if (item ? 'expected_owner' and (item->>'expected_owner')::uuid is distinct from owners[1])
    or (item ? 'expected_provider' and item->>'expected_provider' is distinct from s.provider_employee_id)
    or (item ? 'expected_client' and item->>'expected_client' is distinct from s.client)
    or (item ? 'expected_report_station' and not exists(select 1 from public.stations rs where rs.company_id=p_company and rs.station_code=s.station_code and rs.id=(item->>'expected_report_station')::uuid))
    then raise exception 'The ID, owner or report station changed. Refresh before allocating.';end if;
   $a$||anchor);
  -- A payment can be attached to the report station even when the recipient
  -- has terms elsewhere. Check the source as well as recipient station.
  anchor:='and p.location_id=p_station)';
  if position(anchor in body)=0 then raise exception 'Ad hoc payment guard changed';end if;
  body:=replace(body,anchor,'and (p.location_id=p_station or exists(select 1 from public.stations rs where rs.company_id=p_company and rs.id=p.location_id and rs.station_code=s.station_code)))');
  execute body;
 end if;
 body:=pg_get_functiondef('public.assign_worked_id_performer(uuid,uuid,uuid,uuid,date,integer,text,jsonb)'::regprocedure);
 if position('app.worked_id_split_first' in body)=0 then
  anchor:=$a$if (qty->>'total_delivery')::numeric<=0$a$;
  if position(anchor in body)=0 then raise exception 'Performer capacity guard changed';end if;
  body:=replace(body,anchor,$a$if item ? 'expectedOwner' and (item->>'expectedOwner')::uuid is distinct from owner_ids[1] then
   raise exception 'ID ownership changed. Refresh this report.';
  end if;
  if item ? 'available' and item->'available' is distinct from qty then
   raise exception 'Another allocation changed the available counts. Refresh this report.';
  end if;
  if current_setting('app.worked_id_split_first',true)=s.id::text then
   if jsonb_typeof(item->'quantities') is distinct from 'object' or (item->'quantities'->>'total_delivery')::numeric >= (qty->>'total_delivery')::numeric then
    raise exception 'Both workers need at least one delivery.';
   end if;
   qty:=public.worked_id_counts(item->'quantities');
  end if;
  $a$||anchor);
  execute body;
 end if;
end $migration$;

-- First DA is always a recipient. The second DA either retains the residual
-- as owner or receives it as a separate share. Every step runs under the
-- company allocation lock. Any failure rolls back reviews, events and jobs.
create or replace function public.split_worked_id_report(
 p_company uuid,p_actor uuid,p_date date,p_station uuid,p_owner uuid,p_version integer,
 p_source jsonb,p_workers jsonb,p_reason text,p_owner_worked boolean
) returns jsonb language plpgsql set search_path='' as $$
declare
 first_da jsonb:=p_workers->0; second_da jsonb:=p_workers->1;
 sid uuid:=(p_source->>'id')::uuid; owner_review public.workforce_worked_id_reviews;
 is_owner boolean:=(second_da->>'workerId')::uuid=p_owner;
 first_result jsonb; second_result jsonb; source_item jsonb; current_report public.cps_shipment_daily;
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 if p_owner is null or p_station is null or p_date is null or p_owner_worked is null
  or jsonb_typeof(p_workers) is distinct from 'array' or jsonb_array_length(p_workers)<>2
  or (first_da->>'workerId')::uuid=p_owner or (first_da->>'workerId')::uuid=(second_da->>'workerId')::uuid
  or (second_da->>'workerId') is null or (second_da->>'stationId') is null
  or jsonb_typeof(p_source->'available') is distinct from 'object'
  or (is_owner and (not p_owner_worked or (second_da->>'stationId')::uuid<>p_station or (second_da->>'version')::integer is distinct from p_version))
 then raise exception 'Choose two different workers and confirm the ID owner status.';end if;
 select s.* into current_report from public.cps_shipment_daily s
 join public.stations st on st.company_id=s.company_id and st.station_code=s.station_code
 where s.id=sid and s.company_id=p_company and s.work_date=p_date and st.id=p_station and s.total_delivery>0 for update of s;
 if current_report.id is null or current_report.provider_employee_id is distinct from p_source->>'providerId'
   or current_report.client is distinct from p_source->>'client' then raise exception 'The report ID, date or station changed. Refresh before splitting.';end if;
 if public.worked_id_review_pay_station(p_company,p_owner,p_station,p_date) is null then
   raise exception 'Check the dated payment mapping for this report.';end if;
 select * into owner_review from public.workforce_worked_id_reviews where company_id=p_company and workforce_id=p_owner and work_date=p_date for update;
 if coalesce(owner_review.version,0) is distinct from p_version or owner_review.station_id<>p_station then
   raise exception 'The owner review changed or belongs to another station. Refresh this day.';end if;
 if exists(select 1 from public.workforce_buddy_training_requests where company_id=p_company and workforce_id=p_owner and work_date=p_date and status in('pending','approved')) then
   raise exception 'Resolve the owner training request before splitting.';end if;
 if not p_owner_worked and exists(
   select 1 from public.workforce_worked_id_reviews r join public.workforce_worked_id_shares sh on sh.review_id=r.id
   where r.company_id=p_company and r.work_date=p_date and r.decision='worked' and
    (sh.source_shipment_id=sid or r.workforce_id in ((first_da->>'workerId')::uuid,(second_da->>'workerId')::uuid))) then
   raise exception 'This split would overlap another allocation. Review existing shares in Final updates first.';end if;
 if p_owner_worked and owner_review.decision='not_worked' then raise exception 'Reopen the owner absence before confirming work.';end if;
 if not is_owner and p_owner_worked and not (coalesce(owner_review.decision in('worked','confirmed_work'),false) or exists(
   select 1 from public.attendance_punches a join public.workforce w on w.company_id=a.company_id and w.id=p_owner
   where a.company_id=p_company and a.punch_date=p_date and a.source='biometric'
   and coalesce(a.account_id,a.field_executive_id,a.contractor_id,a.employee_id) in(w.id,w.source_profile_id))) then
   raise exception 'Confirm the owner’s other work separately before splitting these deliveries.';end if;
 source_item:=jsonb_build_object('id',sid,'counts',p_source->'counts','expectedOwner',p_owner,'ownerWorked',p_owner_worked);
 perform set_config('app.worked_id_split_first',sid::text,true);
 if not p_owner_worked then perform set_config('app.worked_id_split_owner',p_owner::text,true);end if;
 first_result:=public.assign_worked_id_performer(p_company,p_actor,(first_da->>'workerId')::uuid,(first_da->>'stationId')::uuid,p_date,
  (first_da->>'version')::integer,p_reason,jsonb_build_array(source_item||jsonb_build_object('available',p_source->'available','quantities',p_source->'quantities')));
 perform set_config('app.worked_id_split_first','',true);
 perform set_config('app.worked_id_split_owner','',true);
 if is_owner then
  -- Do not overwrite the owner's other work or erase other assigned IDs.
  if owner_review.id is null or owner_review.decision='reopened' then
   second_result:=public.save_workforce_worked_id_batch(p_company,p_actor,jsonb_build_array(jsonb_build_object(
    'workerId',p_owner,'stationId',p_station,'date',p_date,'version',p_version,'decision','confirmed_work','reason',p_reason)));
  end if;
 else
  second_result:=public.assign_worked_id_performer(p_company,p_actor,(second_da->>'workerId')::uuid,(second_da->>'stationId')::uuid,p_date,
    (second_da->>'version')::integer,p_reason,jsonb_build_array(source_item));
 end if;
 if exists(select 1 from public.workforce_worked_id_shares sh where sh.source_shipment_id=sid and sh.recipient_mapping_id is null)
 then raise exception 'Both recipients need a dated provider mapping for these shipment counts.';end if;
 perform public.worked_id_validate_absent_owner(p_company,p_owner,p_date);
 return jsonb_build_object('affected_workforce_ids',(select jsonb_agg(distinct x.value)
   from jsonb_array_elements((first_result->'affected_workforce_ids')||coalesce(second_result->'affected_workforce_ids','[]'::jsonb)) x));
end $$;
revoke all on function public.split_worked_id_report(uuid,uuid,date,uuid,uuid,integer,jsonb,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.split_worked_id_report(uuid,uuid,date,uuid,uuid,integer,jsonb,jsonb,text,boolean) to service_role;

-- Keep the original report at its imported location. Only the payroll view
-- may project a confirmed, retained balance onto the owner's exact dated plan.
do $projection$
declare body text; anchor text:='s.station_code,';
begin
 body:=pg_get_viewdef('public.workforce_payout_shipment_facts'::regclass,true);
 if position('balance_station' in body)=0 then
  if position(anchor in body)=0 or position(anchor in body)>210 or position('a.source_shipment_id' in body)=0 then
   raise exception 'Payout view projection changed';end if;
  body:=overlay(body placing $p$case when a.source_shipment_id is null then s.station_code else
   coalesce((select distinct balance_station.station_code
    from public.workforce_worked_id_shares sh
    join public.workforce_worked_id_reviews receiver on receiver.id=sh.review_id and receiver.decision='worked'
    join public.workforce_worked_id_reviews ow on ow.company_id=s.company_id and ow.workforce_id=sh.owner_workforce_id
      and ow.work_date=s.work_date and ow.decision='confirmed_work'
    join public.stations rs on rs.id=ow.station_id and rs.company_id=ow.company_id and rs.station_code=s.station_code
    join public.stations balance_station on balance_station.id=ow.payroll_station_id and balance_station.company_id=ow.company_id
    join public.workforce worker on worker.id=ow.workforce_id and worker.company_id=s.company_id
    join public.field_executive_provider_mappings pm on pm.company_id=s.company_id and pm.station_id=ow.payroll_station_id
      and coalesce(pm.workforce_id,pm.contractor_id,pm.employee_id,pm.field_executive_id) in(worker.id,worker.source_profile_id)
      and upper(btrim(pm.provider_member_id))=upper(btrim(s.provider_employee_id))
      and pm.status in('active','closed') and s.work_date between pm.effective_from and coalesce(pm.effective_to,s.work_date)
    join public.providers pr on pr.id=pm.provider_id and pr.company_id=s.company_id and upper(pr.code||' '||pr.name) like '%'||upper(s.client)||'%'
    where sh.source_shipment_id=s.id and sh.owner_worked and ow.payroll_station_id<>ow.station_id),s.station_code)
   end as station_code,$p$ from position(anchor in body) for length(anchor));
  execute 'create or replace view public.workforce_payout_shipment_facts with (security_invoker=true) as '||body;
 end if;
end $projection$;

-- An absent owner cannot be left with a half-allocated day. Validate the
-- exact pair before clearing either review. A preview rolls back all effects.
create or replace function public.reopen_worked_id_split(
 p_company uuid,p_actor uuid,p_date date,p_station uuid,p_source uuid,p_workers jsonb,p_reason text,p_preview boolean
) returns jsonb language plpgsql set search_path='' as $$
declare owner_id uuid; entry jsonb; affected uuid[]; matched integer;
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 if p_preview is null or jsonb_typeof(p_workers) is distinct from 'array' or jsonb_array_length(p_workers)<>2
    or p_workers->0->>'workerId' is not distinct from p_workers->1->>'workerId' then
  raise exception 'Select both workers on the same split.';end if;
 select count(*),(array_agg(sh.owner_workforce_id))[1] into matched,owner_id
 from public.workforce_worked_id_shares sh join public.workforce_worked_id_reviews r on r.id=sh.review_id
 join public.cps_shipment_daily s on s.id=sh.source_shipment_id and s.company_id=r.company_id and s.work_date=r.work_date
 join public.stations st on st.company_id=s.company_id and st.station_code=s.station_code and st.id=p_station
 join jsonb_array_elements(p_workers) w on (w->>'workerId')::uuid=r.workforce_id and (w->>'stationId')::uuid=r.station_id and (w->>'version')::int=r.version
 where r.company_id=p_company and r.decision='worked' and r.work_date=p_date and sh.source_shipment_id=p_source
 and not sh.owner_worked and sh.owner_absence_confirmed
 and not exists(select 1 from public.workforce_worked_id_shares extra where extra.review_id=r.id and extra.id<>sh.id);
 if matched<>2 or owner_id is null or (select count(*) from public.workforce_worked_id_shares sh where sh.source_shipment_id=p_source and sh.owner_workforce_id=owner_id)<>2
 then raise exception 'The split changed or includes other IDs. Check both reviews in Final updates.';end if;
 affected:=array[owner_id,(p_workers->0->>'workerId')::uuid,(p_workers->1->>'workerId')::uuid];
 begin
  perform set_config('app.worked_id_split_owner',owner_id::text,true);
  for entry in select value from jsonb_array_elements(p_workers) loop
   perform public.save_workforce_worked_id_batch(p_company,p_actor,jsonb_build_array(jsonb_build_object(
     'stationId',entry->>'stationId','workerId',entry->>'workerId','version',entry->>'version','date',p_date,'decision','reopened','reason',p_reason)));
  end loop;
  perform set_config('app.worked_id_split_owner','',true);
  perform public.worked_id_validate_absent_owner(p_company,owner_id,p_date);
  if p_preview then raise exception using errcode='PDA02',message='Split preview rollback';end if;
 exception when sqlstate 'PDA02' then null;
 end;
 return jsonb_build_object('affected_workforce_ids',affected);
end $$;
revoke all on function public.reopen_worked_id_split(uuid,uuid,date,uuid,uuid,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.reopen_worked_id_split(uuid,uuid,date,uuid,uuid,jsonb,text,boolean) to service_role;
notify pgrst,'reload schema';
