-- Delivery reviews may confirm an actual worker who missed both punches and
-- may combine own-ID work with borrowed-ID work. Daily ID usage itself still
-- only reallocates production and never fabricates attendance.
create or replace function public.save_worked_delivery_review_batch(p_company uuid,p_actor uuid,p_entries jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare e jsonb; result jsonb; prior text; r public.workforce_worked_id_reviews; before_json jsonb;
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) not between 1 and 31 then raise exception 'Select 1–31 review days.';end if;
 for e in select value from jsonb_array_elements(p_entries) loop
  if e->>'decision'='worked' and not public.worked_id_fixed_delivery_day(p_company,(e->>'workerId')::uuid,(e->>'stationId')::uuid,(e->>'date')::date)
  then raise exception 'Configure the actual worker’s own fixed payment terms for this date first.';end if;
  if e->>'decision'='worked' and (exists(select 1 from public.workforce_payout_attendance_values a where a.company_id=p_company and a.workforce_id=(e->>'workerId')::uuid and (e->>'date')::date between a.effective_from and a.effective_to)
   or exists(select 1 from public.workforce_payout_attendance_overrides a where a.company_id=p_company and a.workforce_id=(e->>'workerId')::uuid and a.work_date=(e->>'date')::date))
  then raise exception 'Imported attendance already covers this day. Reconcile that input before confirming attendance here.';end if;
 end loop;
 prior:=current_setting('app.daily_id_usage',true);perform set_config('app.daily_id_usage','on',true);
 result:=public.save_workforce_worked_id_batch(p_company,p_actor,p_entries);
 for e in select value from jsonb_array_elements(p_entries) where value->>'decision'='worked' loop
  select * into r from public.workforce_worked_id_reviews where company_id=p_company and workforce_id=(e->>'workerId')::uuid and work_date=(e->>'date')::date;
  before_json:=to_jsonb(r);
  update public.workforce_worked_id_reviews set attendance_confirmed=true where id=r.id returning * into r;
  insert into public.workforce_worked_id_events(company_id,review_id,actor_id,before_state,after_state) values(p_company,r.id,p_actor,before_json,to_jsonb(r)||jsonb_build_object('attendance_confirmation',true));
  perform public.refresh_worked_id_month(p_company,r.workforce_id,r.work_date,p_actor);
 end loop;
 perform set_config('app.daily_id_usage',coalesce(prior,''),true);
 return result;
end $$;
revoke all on function public.save_worked_delivery_review_batch(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_worked_delivery_review_batch(uuid,uuid,jsonb) to service_role;

create or replace function public.guard_confirmed_work_mapping() returns trigger language plpgsql security definer set search_path='' as $$
declare v jsonb; before_json jsonb; w uuid; company uuid;
begin
 v:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 before_json:=case when tg_op='INSERT' then v else to_jsonb(old) end;
 if tg_op='UPDATE' and (v-'updated_at'-'payment_values'-'production_threshold_config')=(before_json-'updated_at'-'payment_values'-'production_threshold_config') then return new;end if;
 company:=(v->>'company_id')::uuid;perform public.lock_workforce_payment_allocation_company(company);
 if exists(select 1 from public.workforce_worked_id_reviews r join public.workforce worker on worker.id=r.workforce_id and worker.company_id=r.company_id
  where r.company_id=company and r.decision='confirmed_work'
  and (coalesce((v->>'workforce_id')::uuid,(v->>'employee_id')::uuid,(v->>'contractor_id')::uuid,(v->>'field_executive_id')::uuid) in(worker.id,worker.source_profile_id)
    or coalesce((before_json->>'workforce_id')::uuid,(before_json->>'employee_id')::uuid,(before_json->>'contractor_id')::uuid,(before_json->>'field_executive_id')::uuid) in(worker.id,worker.source_profile_id))
  and (r.work_date between (v->>'effective_from')::date and coalesce((v->>'effective_to')::date,'infinity'::date)
    or r.work_date between (before_json->>'effective_from')::date and coalesce((before_json->>'effective_to')::date,'infinity'::date)))
 then raise exception 'Reopen the confirmed work date before changing its dated ID ownership or payment station.';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
revoke all on function public.guard_confirmed_work_mapping() from public,anon,authenticated;
drop trigger if exists confirmed_work_mapping_guard on public.field_executive_provider_mappings;
create trigger confirmed_work_mapping_guard before insert or update or delete on public.field_executive_provider_mappings for each row execute function public.guard_confirmed_work_mapping();
notify pgrst,'reload schema';
