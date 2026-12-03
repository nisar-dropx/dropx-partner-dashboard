-- Reuse a supplier for additional vans without duplicating its identity/profile.
create or replace function public.vendor_attach_fleet_profile(p_company uuid,p_vehicle uuid,p_vendor uuid,p_actor uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare v public.fleet_vehicles; supplier public.vendors;
begin
 select * into supplier from public.vendors where company_id=p_company and id=p_vendor and deleted_at is null and is_active for update;
 if not found then raise exception 'Select an active registered vendor'; end if;
 select * into v from public.fleet_vehicles where company_id=p_company and id=p_vehicle for update;
 if not found or not exists(select 1 from public.fleet_vehicle_sources f join public.designations d on d.id=f.designation_id where f.id=v.source_id and d.code='VNV') then raise exception 'Select a van vendor vehicle from Fleet'; end if;
 if v.vendor_id is not null and v.vendor_id<>supplier.id then raise exception 'This van is already linked to another supplier. Review its contracts before changing ownership.'; end if;
 update public.fleet_vehicles set vendor_id=supplier.id,vendor_name=supplier.full_name,vendor_contact_number=supplier.mobile where id=v.id;
 insert into public.vendor_lifecycle_events(company_id,vendor_id,event_type,actor_user_id,details) values(p_company,supplier.id,'existing_vendor_linked_to_fleet',p_actor,jsonb_build_object('vehicle_id',v.id,'station',v.station_code));
end $$;
revoke all on function public.vendor_attach_fleet_profile(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.vendor_attach_fleet_profile(uuid,uuid,uuid,uuid) to service_role;
