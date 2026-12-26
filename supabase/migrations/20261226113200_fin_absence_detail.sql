-- Read the worker from this request and dated Fleet records only. Never take a worker ID from the browser.
create or replace function public.fin_absence_detail(co uuid, req uuid)
returns jsonb language plpgsql stable set search_path=public as $$
declare p payment_requests%rowtype; wid uuid; workday date; today date:=(now() at time zone 'Asia/Kolkata')::date;
 ids uuid[]; vno text; info jsonb; recent jsonb; pay jsonb; rates jsonb; used jsonb; covered date; basis text;
begin
 select * into p from payment_requests where company_id=co and id=req;
 if not found then return null; end if;
 if p.adhoc_reason_key='odcd_absent' then
   workday:=p.adhoc_deployment_date;
   select vehicle_no into vno from fleet_vehicles where company_id=co and id=p.adhoc_vehicle_id;
   wid:=p.fin_absent_worker_id; basis:='Recorded on request';
   if wid is null then
    select array_agg(distinct m.workforce_id) into ids
    from field_executive_provider_mappings m join workforce w on w.id=m.workforce_id and w.company_id=co
    left join fleet_da_default_periods h on h.company_id=co and h.vehicle_id=p.adhoc_vehicle_id and h.station_code=p.location_code
      and h.effective_from<=workday and (h.effective_to is null or h.effective_to>workday)
    where m.company_id=co and m.station_id=p.location_id and m.status in ('active','closed')
      and workday between m.effective_from and coalesce(m.effective_to,workday)
      and case when h.vehicle_id is not null then nullif(trim(h.provider_employee_id),'')=trim(m.provider_member_id)
        else m.pay_type='PER_PACKET_VAN_RENT_PER_DAY' and vno !~* '^PENDING'
         and nullif(regexp_replace(upper(vno),'[^A-Z0-9]','','g'),'')=regexp_replace(upper(w.vehicle_reg_no),'[^A-Z0-9]','','g') end;
    if cardinality(ids)=1 then wid:=ids[1]; basis:='Matched from Fleet for the work date'; end if;
   end if;
 elsif p.details->'adhoc_driver'->>'workforce_id' is not null then
   wid:=(p.details->'adhoc_driver'->>'workforce_id')::uuid;
   workday:=(p.details->'adhoc_driver'->>'work_date')::date; basis:='Recorded on request';
 else return null; end if;
 if wid is null or workday is null then return jsonb_build_object('van',vno,'workday',workday,'unresolved',true); end if;
 info:=fin_da_evidence(co,wid,p.location_id,workday);
 recent:=fin_da_evidence(co,wid,p.location_id,today+1);
 if info is null then return null; end if;
 select max(work_date) into covered from cps_shipment_daily where company_id=co and station_code=p.location_code and work_date<=today;
 select jsonb_agg(distinct jsonb_build_object('id',m.provider_member_id,'client',pr.code,'method',m.pay_type,
   'rent',m.payment_values->>'VAN_RENT_PER_DAY','rate',m.payment_values->>'DELIVERY')) into rates
 from field_executive_provider_mappings m left join providers pr on pr.company_id=co and pr.id=m.provider_id
 where m.company_id=co and m.workforce_id=wid and m.station_id=p.location_id and m.status in ('active','closed')
   and workday between m.effective_from and coalesce(m.effective_to,workday);
 select jsonb_agg(to_jsonb(x)) into used from (
   select f.client,f.provider_employee_id as id,sum(f.total_delivery) deliveries,max(f.work_date) as last_day
   from cps_shipment_daily f where f.company_id=co and f.station_code=p.location_code and f.total_delivery>0
   and f.work_date between workday-15 and workday-1
   and (f.dropx_emp_code=info->>'code' or (nullif(trim(f.dropx_emp_code),'') is null and exists (
    select from field_executive_provider_mappings m join providers pr on pr.id=m.provider_id and pr.company_id=co
    where m.company_id=co and m.station_id=p.location_id and m.workforce_id=wid and m.status in ('active','closed')
    and m.provider_member_id=f.provider_employee_id and lower(f.client) in(lower(pr.code),lower(pr.name))
    and f.work_date between m.effective_from and coalesce(m.effective_to,f.work_date))))
   group by f.client,f.provider_employee_id) x;
 select jsonb_build_object('from',period_start,'to',period_end,'paid',sum(settled_amount-coalesce(reversed_amount,0))) into pay
 from workforce_payout_payment_items where company_id=co and workforce_id=wid and location_id_snapshot=p.location_id
 and status='paid' and settled_amount>coalesce(reversed_amount,0) and reversed_at is null
 group by period_start,period_end order by period_end desc,period_start desc limit 1;
 return jsonb_build_object('van',vno,'workday',workday,'basis',basis,'info',info,'recent',recent,
 'covered',covered,'rates',rates,'used',used,'pay',pay);
end $$;
revoke all on function public.fin_absence_detail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fin_absence_detail(uuid,uuid) to service_role;
