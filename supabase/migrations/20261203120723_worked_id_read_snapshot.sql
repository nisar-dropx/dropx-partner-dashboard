-- A single fresh read replaces hundreds of paginated HTTP requests. Private to
-- the server; the API still authorizes locations and redacts unrelated evidence.
create or replace function public.worked_id_read_snapshot(p_company uuid,p_from date,p_to date,p_stations uuid[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb; item jsonb;
begin
 if p_company is null or p_from is null or p_to is null or p_from>p_to or coalesce(cardinality(p_stations),0) not between 1 and 200 then raise exception 'Invalid review period.';end if;
 select jsonb_build_object(
 'mappings',coalesce((select jsonb_agg(to_jsonb(t)) from (
  select m.id,m.workforce_id,m.employee_id,m.contractor_id,m.field_executive_id,m.provider_member_id,m.station_id,m.effective_from,m.effective_to,m.payment_values,m.production_threshold_config,
   (select jsonb_build_object('code',p.code,'name',p.name) from public.providers p where p.id=m.provider_id) providers,
   (select jsonb_build_object('name',pm.name,'payment_method_components',coalesce((select jsonb_agg(jsonb_build_object('component_code',c.component_code,'label',c.label,'component_type',c.component_type,'pay_schedule',c.pay_schedule,'is_active',c.is_active)) from public.payment_method_components c where c.payment_method_id=pm.id),'[]'::jsonb)) from public.payment_methods pm where pm.id=m.payment_method_id) payment_methods
  from public.field_executive_provider_mappings m where m.company_id=p_company and m.status in('active','closed') and m.effective_from<=p_to and (m.effective_to is null or m.effective_to>=p_from) order by m.id limit 100001
 )t),'[]'::jsonb),
 'punches',coalesce((select jsonb_agg(to_jsonb(t)) from (
  select id,account_id,employee_id,contractor_id,field_executive_id,punch_date,punch_time,location_id from public.attendance_punches where company_id=p_company and location_id=any(p_stations) and source='biometric' and punch_date between p_from and p_to order by id limit 100001
 )t),'[]'::jsonb),
 'shipments',coalesce((select jsonb_agg(to_jsonb(t)) from (
  select id,work_date,station_code,client,provider_employee_id,provider_employee_name,amazon_delivery,swa_delivery,total_delivery,c_return,mfn,mfn_return,assigned_count,delivery_assigned_count,pickup_assigned_count from public.cps_shipment_daily where company_id=p_company and station_code in(select station_code from public.stations where company_id=p_company and id=any(p_stations)) and work_date between p_from and p_to order by id limit 100001
 )t),'[]'::jsonb)
 ) into result;
 for item in select value from jsonb_each(result) loop
  if jsonb_array_length(item)>100000 then raise exception 'The result exceeds 100,000 records. Narrow the period before continuing.';end if;
 end loop;
 return result;
end $$;
revoke all on function public.worked_id_read_snapshot(uuid,date,date,uuid[]) from public,anon,authenticated;
grant execute on function public.worked_id_read_snapshot(uuid,date,date,uuid[]) to service_role;

create or replace function public.worked_id_outside_evidence(p_company uuid,p_from date,p_to date,p_stations uuid[],p_members text[],p_identities uuid[])
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb; item jsonb;
begin
 if p_company is null or p_from is null or p_to is null or p_from>p_to or coalesce(cardinality(p_stations),0) not between 1 and 200 then raise exception 'Invalid review period.';end if;
 select jsonb_build_object(
 'punches',coalesce((select jsonb_agg(to_jsonb(t)) from (
  select id,account_id,employee_id,contractor_id,field_executive_id,punch_date,punch_time,location_id from public.attendance_punches
  where company_id=p_company and source='biometric' and punch_date between p_from and p_to and (location_id is null or not(location_id=any(p_stations)))
  and (account_id=any(p_identities) or employee_id=any(p_identities) or contractor_id=any(p_identities) or field_executive_id=any(p_identities)) order by id limit 100001
 )t),'[]'::jsonb),
 'shipments',coalesce((select jsonb_agg(to_jsonb(t)) from (
  select provider_employee_id,provider_employee_name,work_date,client,station_code,total_delivery from public.cps_shipment_daily
  where company_id=p_company and work_date between p_from and p_to and provider_employee_id=any(p_members)
  and (station_code is null or station_code not in(select station_code from public.stations where company_id=p_company and id=any(p_stations))) order by id limit 100001
 )t),'[]'::jsonb)) into result;
 for item in select value from jsonb_each(result) loop
  if jsonb_array_length(item)>100000 then raise exception 'The result exceeds 100,000 records. Narrow the selection before continuing.';end if;
 end loop;
 return result;
end $$;
revoke all on function public.worked_id_outside_evidence(uuid,date,date,uuid[],text[],uuid[]) from public,anon,authenticated;
grant execute on function public.worked_id_outside_evidence(uuid,date,date,uuid[],text[],uuid[]) to service_role;
