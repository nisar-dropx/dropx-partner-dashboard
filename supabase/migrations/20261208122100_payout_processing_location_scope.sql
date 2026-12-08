begin;
set local lock_timeout='5s';
create or replace function public.workforce_payout_location_is_processing(p_company uuid,p_worker uuid,p_station uuid,p_from date,p_to date)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.workforce_payout_payment_items i
  where i.company_id=p_company and i.workforce_id=p_worker and i.status='processing'
   and i.period_start<=p_to and i.period_end>=p_from
   and (exists(select 1 from public.workforce_payout_payment_allocations a where a.company_id=i.company_id and a.payment_item_id=i.id and a.station_id=p_station and a.instruction_amount_snapshot>0)
    or (i.location_id_snapshot=p_station and not exists(select 1 from public.workforce_payout_payment_allocations a where a.company_id=i.company_id and a.payment_item_id=i.id))))
$$;
revoke all on function public.workforce_payout_location_is_processing(uuid,uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.workforce_payout_location_is_processing(uuid,uuid,uuid,date,date) to service_role;
do $migration$
declare definition text; before_text text; target regprocedure;
begin
 target:='public.workforce_payout_payment_row_candidates(uuid,date,date,jsonb)'::regprocedure;
 definition:=replace(pg_get_functiondef(target),chr(13),'');
 if position('processing-location-scope-v1' in definition)=0 then
  before_text:=E'if exists (\n      select 1\n      from public.workforce_payout_payment_items item\n      where item.company_id = p_company_id\n        and item.workforce_id = v_workforce_id\n        and item.period_start = p_period_start\n        and item.period_end = p_period_end\n        and item.status = ''processing''\n    ) then';
  if position(before_text in definition)=0 then raise exception 'Row processing guard anchor missing';end if;
  definition:=replace(definition,before_text,'if public.workforce_payout_location_is_processing(p_company_id,v_workforce_id,v_station_id,p_period_start,p_period_end) then -- processing-location-scope-v1');
  definition:=replace(definition,'already processing for profile %s and this month.','already processing for profile %s at this payout location.');
  execute definition;
 end if;
 target:=to_regprocedure('public.workforce_set_payout_source_payment_holds(uuid,uuid,uuid,jsonb,date,date,boolean,text)');
 if target is not null then
  definition:=replace(pg_get_functiondef(target),chr(13),'');
  if position('source-processing-location-v1' in definition)=0 then
   before_text:='and item.status = ''processing''';
   if position(before_text in definition)=0 then raise exception 'Source hold processing anchor missing';end if;
   definition:=replace(definition,before_text,before_text||E'\n     and public.workforce_payout_location_is_processing(p_company_id,item.workforce_id,mapping.station_id,p_period_start,p_period_end) -- source-processing-location-v1');
   execute definition;
  end if;
 end if;
 target:=to_regprocedure('public.guard_workforce_payout_payment_item_ledger()');
 if target is not null then
  definition:=replace(pg_get_functiondef(target),chr(13),'');
  if position('ledger-processing-location-v1' in definition)=0 then
   before_text:='and existing.batch_id <> new.batch_id';
   if position(before_text in definition)=0 then raise exception 'Ledger processing anchor missing';end if;
   definition:=replace(definition,before_text,before_text||E'\n          and (existing.location_id_snapshot=new.location_id_snapshot or exists(select 1 from public.workforce_payout_payment_allocations a where a.company_id=existing.company_id and a.payment_item_id=existing.id and a.station_id=new.location_id_snapshot and a.instruction_amount_snapshot>0)) -- ledger-processing-location-v1');
   definition:=replace(definition,'already processing this profile and month.','already processing this profile, location and month.');
   execute definition;
  end if;
 end if;
end $migration$;
notify pgrst,'reload schema';
commit;
