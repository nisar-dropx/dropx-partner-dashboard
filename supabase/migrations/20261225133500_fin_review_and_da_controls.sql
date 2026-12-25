-- Service-only controls. Keep payment evidence and the existing lifecycle ledger intact.
create or replace function public.fin_reviewer(co uuid, actor uuid, station uuid, assigned uuid[] default null)
returns boolean language sql stable set search_path = public as $$
 select exists (
  select 1 from company_product_memberships m
  join user_roles r on r.id=m.role_id and r.company_id=m.company_id
  join profiles u on u.id=m.user_id and u.company_id=m.company_id
  where m.company_id=co and m.user_id=actor and u.is_active and m.is_active and r.is_active
  and m.product_code='finance' and r.product_code='finance' and r.code in ('FINANCE_ACE','FINANCE_FINMGR')
  and (assigned is null or m.role_id=any(assigned))
  and (m.has_all_location_access or r.location_access_mode='all_locations' or station=any(m.location_scope_ids)));
$$;

-- Only an exact DropX code or an effective, station/provider-specific link can establish delivery.
create or replace function public.fin_da_evidence(co uuid, wid uuid, site uuid, day_of_work date)
returns jsonb language sql stable set search_path = public as $$
 with person as (
   select w.*,d.code from workforce w join designations d on d.company_id=w.company_id and d.id=w.designation_id
   where w.company_id=co and w.id=wid
 ), days as (
   select f.work_date, sum(f.total_delivery) deliveries
   from person w join stations st on st.company_id=co and st.id=site
   join cps_shipment_daily f on f.company_id=co and f.station_code=st.station_code
   where f.work_date between day_of_work-15 and day_of_work-1 and f.total_delivery>0
   and (f.dropx_emp_code=w.dropx_id or (nullif(trim(f.dropx_emp_code),'') is null and exists (
     select from field_executive_provider_mappings m join providers pr on pr.company_id=co and pr.id=m.provider_id
     where m.company_id=co and m.station_id=site and m.status in ('active','closed')
      and (m.workforce_id=w.id or (m.workforce_id is null and (m.field_executive_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id)))
      and m.provider_member_id=f.provider_employee_id and nullif(trim(m.provider_member_id),'') is not null
      and lower(f.client) in (lower(pr.code),lower(pr.name))
      and f.work_date between m.effective_from and coalesce(m.effective_to,f.work_date)
   ))) group by f.work_date
 )
 select jsonb_build_object('code',w.dropx_id,'name',w.full_name,'role',w.code,'workDay',day_of_work,
  'active',w.is_active and w.deleted_at is null and w.onboarding_status='active'
   and coalesce(w.lifecycle_status,'') not in ('inactive','offboarded','terminated','exited','resigned','settled')
   and (w.last_working_date is null or w.last_working_date>=day_of_work),
  'lastDay',(select max(work_date) from days),'deliveries',coalesce((select sum(deliveries) from days),0),
  'days',(select jsonb_agg(jsonb_build_object('day',work_date,'count',deliveries) order by work_date desc) from days))
 from person w;
$$;


create or replace function public.adhoc_driver_request_context(p_company uuid,p_station uuid,p_day date)
returns jsonb language sql stable set search_path = '' as $$

 select jsonb_build_object(
 'reasons',coalesce((select jsonb_agg(to_jsonb(r) order by r.sort_order) from public.payment_adhoc_driver_rules r where r.company_id=p_company and r.is_active),'[]'::jsonb),
 'people',coalesce((select jsonb_agg(x order by x.full_name) from (
 select distinct w.id,w.full_name,w.dropx_id,d.code designation_code from public.workforce w join public.designations d on d.company_id=w.company_id and d.id=w.designation_id
 where w.company_id=p_company and w.deleted_at is null and w.is_active and coalesce(w.date_of_join,p_day)<=p_day and (w.last_working_date is null or w.last_working_date>=p_day)
 and (d.code='DR' or public.fin_da_evidence(p_company,w.id,p_station,p_day) @> '{"active":true}'
   and (public.fin_da_evidence(p_company,w.id,p_station,p_day)->>'lastDay')::date >= greatest(p_day,(now() at time zone 'Asia/Kolkata')::date)-7)
 and d.code in ('DA','DCD','DR') and (w.location_id=p_station
 or exists(select 1 from public.workforce_payment_allocations a where a.company_id=p_company and a.workforce_id=w.id and a.station_id=p_station and a.status in ('active','closed') and a.effective_from<=p_day and (a.effective_to is null or a.effective_to>=p_day))
 or exists(select 1 from public.field_executive_provider_mappings m where m.company_id=p_company and (m.workforce_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id or m.field_executive_id=w.id) and m.station_id=p_station and m.status in ('active','closed') and upper(btrim(coalesce(m.pay_type,''))) not in ('','NIL','NILL','NONE') and m.effective_from<=p_day and (m.effective_to is null or m.effective_to>=p_day)))) x),'[]'::jsonb),
 'vehicles',public.payment_vehicle_service_options(p_company,p_station,p_day));

$$;

-- Incomplete data can never count as an idle day. Include home, allocation and mapping stations.
create or replace function public.fin_da_due(co uuid,a jsonb)
returns integer language plpgsql stable set search_path = public as $$
declare
 today date:=(now() at time zone 'Asia/Kolkata')::date;
 w workforce%rowtype; n int; since_day date;
begin
 if a is null or coalesce((a->>'duplicate_mobile')::boolean,true) or (a->>'open_exit')::boolean
  or (a->>'payment_review_required')::boolean or (a->>'recent_draft')::boolean
  or (a->>'station_closed')::boolean or (a->>'approved_leave')::boolean
  or a->>'queue' in ('offboarded','exit_pending','payment_review') then return null; end if;
 select wf.* into w from workforce wf join designations d on d.id=wf.designation_id and d.company_id=co
 where wf.company_id=co and wf.id=(a->>'id')::uuid and d.code in ('DA','PTDA','DCD','ODCD')
  and wf.deleted_at is null and wf.last_working_date is null and wf.location_id is not null;
 if not found then return null; end if;
 if w.is_active and a->>'queue'<>'inactive' then n:=15;
 elsif not w.is_active and a->>'control_status'='inactive' and a->>'queue'='inactive' then n:=60;
 else return null; end if;
 since_day:=today-n;
 if greatest(w.date_of_join,(w.created_at at time zone 'Asia/Kolkata')::date,
    ((a->>'action_due_since')::timestamptz at time zone 'Asia/Kolkata')::date,
    (w.onboarding_activated_at at time zone 'Asia/Kolkata')::date,
    (a->>'last_activity_anywhere')::date,(a->>'last_delivery_anywhere')::date,
    (a->>'last_activity')::date,(a->>'last_delivery')::date,(a->>'last_punch')::date)>=since_day then return null; end if;
 if exists (select from hr_leave_requests l where l.company_id=co and l.status='approved'
   and (l.requested_profile_id in (w.id,w.source_profile_id) or l.contractor_id=w.source_profile_id)
   and l.end_date>=since_day and l.start_date<=today)
 or exists(select from attendance_daily t where t.company_id=co and t.punch_date>=since_day
    and (t.workforce_id=w.id or t.field_executive_id in(w.id,w.source_profile_id)
     or t.employee_id=w.source_profile_id or t.contractor_id=w.source_profile_id or t.enrolment_id in (w.dropx_id,nullif(w.biometric_id,'')))
    and (t.punch_count>0 or t.in_time is not null or t.out_time is not null or t.work_minutes>0))
 or exists(select from workforce_payout_attendance_overrides v where v.company_id=co and v.workforce_id=w.id and v.work_date>=since_day and v.work_day_units>0)
 or exists(select from workforce_payout_attendance_values v where v.company_id=co and v.workforce_id=w.id and v.effective_to>=since_day and v.quantity>0)
 or exists(select from payment_requests p where p.company_id=co and lower(p.status) not in ('rejected','cancelled','processed','paid')
   and (p.adhoc_workforce_id=w.id or p.delivery_performer_workforce_id=w.id or p.details->'adhoc_driver'->>'workforce_id'=w.id::text
    or p.details->'adhoc_driver'->>'dropx_id'=w.dropx_id or p.source_id::text=w.id::text))
 or exists(select from workforce_payout_payment_items i where i.company_id=co and i.workforce_id=w.id
   and lower(i.status) not in ('paid','processed','cancelled','settled'))
 then return null; end if;
 if exists (
  with links as (
   select m.* from field_executive_provider_mappings m where m.company_id=co
    and (m.workforce_id=w.id or m.field_executive_id=w.id or coalesce(m.contractor_id,m.employee_id,m.field_executive_id)=w.source_profile_id)
    and m.status in ('active','closed')
  ), sites as (
    select w.location_id as id union select station_id from links where effective_to is null or effective_to>=since_day
    union select station_id from workforce_payment_allocations where company_id=co and workforce_id=w.id
     and status in ('active','closed') and (effective_to is null or effective_to>=since_day)
  )
  select from sites s left join stations st on st.id=s.id and st.company_id=co
  where (select count(distinct f.work_date) from cps_shipment_daily f where f.company_id=co
    and f.station_code=st.station_code and f.work_date>=since_day and f.work_date<today and f.source_batch_id is not null)<n
  union all
  select from cps_shipment_daily f where f.company_id=co and f.work_date>=since_day
   and (f.total_activity>0 or f.total_delivery>0)
   and (f.dropx_emp_code=w.dropx_id or f.provider_employee_id in (select provider_member_id from links)
    or f.provider_employee_id=nullif(w.provider_employee_id,'') or lower(trim(f.provider_employee_name))=lower(trim(w.full_name)))
 ) then return null; end if;
 return n;
end $$;

create or replace function public.workforce_lifecycle_transition(p_company uuid, p_workforce uuid, p_action text, p_actor uuid, p_reason text, p_expected_updated_at timestamp with time zone, p_expected_version integer, p_automatic boolean DEFAULT false)
returns jsonb language plpgsql security definer set search_path = '' as $$

declare w public.workforce%rowtype; k public.workforce_status_controls%rowtype;
 a jsonb; old_status text; next_status text; next_registration text; event_id uuid;
begin
 if length(btrim(coalesce(p_reason,'')))<5 then raise exception 'Enter a reason of at least five characters.'; end if;
 if p_action not in('inactivate','offboard','reactivate','rejoin') then raise exception 'Unknown lifecycle action.'; end if;
 if not p_automatic and not exists(select 1 from public.profiles where id=p_actor and company_id=p_company and is_active) then raise exception 'An active company actor is required.'; end if;
 select * into w from public.workforce where id=p_workforce and company_id=p_company for update;
 if not found or w.deleted_at is not null then raise exception 'Workforce profile not available.'; end if;
 if w.updated_at is distinct from p_expected_updated_at then raise exception 'Profile changed. Refresh and retry.'; end if;
 select * into k from public.workforce_status_controls where company_id=p_company and workforce_id=w.id for update;
 if coalesce(k.version,0)<>p_expected_version then raise exception 'Lifecycle changed. Refresh and retry.'; end if;
 select x into a from public.workforce_lifecycle_audit(p_company) x where x->>'id'=w.id::text;
 if a is null then raise exception 'Profile is outside the Workforce lifecycle.'; end if;
 if p_action in('offboard','inactivate') and coalesce((a->>'payment_review_required')::boolean,false) then raise exception 'Protected work period: review payment clearance before exit or inactivation.'; end if;
 old_status:=coalesce(k.status,w.lifecycle_status,'onboarding');
 if p_action in ('reactivate','rejoin') and not public.fin_reviewer(p_company,p_actor,w.location_id)
 then raise exception 'Only assigned Finance reviewers can restore an ID in FIN.'; end if;
 if p_automatic and (p_action not in ('inactivate','offboard') or public.fin_da_due(p_company,a)
   is distinct from case when p_action='inactivate' then 15 else 60 end)
 then raise exception 'Automatic eligibility changed. No change made.'; end if;
 if (a->>'open_exit')::boolean then raise exception 'Resolve the existing exit case before changing this profile.'; end if;
 if p_action in('inactivate','offboard') and a->>'queue'='offboarded' then raise exception 'Already offboarded. Use Rejoin.'; end if;
 if p_action='inactivate' and a->>'queue'='inactive' then raise exception 'Already inactive.'; end if;
 if p_action='reactivate' and a->>'queue'<>'inactive' then raise exception 'Only inactive associates can reactivate.'; end if;
 if p_action='rejoin' and a->>'queue' not in('inactive','offboarded') then raise exception 'Rejoin requires an inactive or offboarded profile.'; end if;
 if p_action='reactivate' and w.onboarding_status<>'active' then raise exception 'Registration is incomplete. Use Rejoin to resume registration.'; end if;
 next_status:=case p_action when 'inactivate' then 'inactive' when 'offboard' then 'offboarded' when 'reactivate' then 'active' else 'onboarding' end;
 next_registration:=case when p_action='rejoin' then 'pending' when p_action='offboard' and w.onboarding_status in('pending','returned') then 'cancelled' else w.onboarding_status end;
 insert into public.workforce_status_controls(company_id,workforce_id,status,version,reason,changed_by,rejoined_at)
 values(p_company,w.id,next_status,coalesce(k.version,0)+1,p_reason,p_actor,case when p_action in('rejoin','reactivate') then now() else k.rejoined_at end)
 on conflict(company_id,workforce_id) do update set status=excluded.status,version=excluded.version,reason=excluded.reason,
 changed_by=excluded.changed_by,changed_at=now(),rejoined_at=excluded.rejoined_at;
 -- The existing direct-pay trigger can restore an employment cutoff. A return is
 -- a new tenure, so do not restore a pay period across the inactive interval.
 if p_action in('rejoin','reactivate') then
  update public.workforce_payment_allocations set transition_restore_state=null
  where company_id=p_company and workforce_id=w.id and transition_restore_state->>'kind'='employment_cutoff';
 end if;
 update public.workforce set lifecycle_status=next_status,onboarding_status=next_registration,
 is_active=next_status in('active','onboarding'),
 deactivated_at=case when next_status in('inactive','offboarded') then now() else null end,
 deactivated_by=case when next_status in('inactive','offboarded') then p_actor else null end,
 last_working_date=case when p_action='offboard' then (now() at time zone 'Asia/Kolkata')::date
   when p_action in('reactivate','rejoin') then null else last_working_date end,
 onboarding_submitted_at=case when p_action='rejoin' then null else onboarding_submitted_at end,
 onboarding_reviewed_at=case when p_action='rejoin' then null else onboarding_reviewed_at end,
 onboarding_approved_at=case when p_action='rejoin' then null else onboarding_approved_at end,
 onboarding_activated_at=case when p_action='rejoin' then null else onboarding_activated_at end,
 updated_at=now() where id=w.id and company_id=p_company;
 -- Date-bounded pay history remains payable; rejoin never silently resumes old rates.
 if p_action in('offboard','inactivate') then
  update public.field_executive_provider_mappings set status='cancelled',updated_at=now()
  where company_id=p_company and workforce_id=w.id and status='active' and effective_from>(now() at time zone 'Asia/Kolkata')::date;
  update public.field_executive_provider_mappings set effective_to=(now() at time zone 'Asia/Kolkata')::date,
  status='closed',updated_at=now() where company_id=p_company and workforce_id=w.id and status='active'
  and effective_from<=(now() at time zone 'Asia/Kolkata')::date and (effective_to is null or effective_to>(now() at time zone 'Asia/Kolkata')::date);
 end if;
 insert into public.workforce_status_events(company_id,workforce_id,action,from_status,to_status,reason,actor_id,evidence)
 values(p_company,w.id,p_action,old_status,next_status,p_reason,p_actor,
 a||jsonb_build_object('automatic',p_automatic,'registration_before',w.onboarding_status,
 'provider_status',case when nullif(a->>'provider_ids','') is null then 'no_linked_provider_id' else 'separate_provider_action_required' end)) returning id into event_id;
 return jsonb_build_object('id',w.id,'dropx_id',w.dropx_id,'status',next_status,'event_id',event_id,
 'provider_action_required',nullif(a->>'provider_ids','') is not null);
end
$$;

create or replace function public.workforce_lifecycle_sweep()
returns jsonb language plpgsql security definer set search_path = '' as $$

declare co uuid; r jsonb; results jsonb:='[]'::jsonb; changed jsonb;
begin
 if not pg_try_advisory_xact_lock(hashtext('workforce-lifecycle-sweep')) then return jsonb_build_object('already_running',true); end if;
 for co in select company_id from public.workforce_lifecycle_automation_settings where enabled loop
  for r in with candidates as materialized (select a,public.fin_da_due(co,a) n from public.workforce_lifecycle_audit(co) a)
   select x||jsonb_build_object('idle_days',n) from candidates c(x,n)
   left join public.workforce_lifecycle_failures f on f.company_id=co and f.workforce_id=(x->>'id')::uuid
   where n in (15,60)
   and (f.attempted_at is null or f.attempted_at<now()-interval '1 hour')
   order by f.attempted_at nulls first,x->>'id' limit 30 loop
   exit when not exists(select 1 from public.workforce_lifecycle_automation_settings where company_id=co and enabled);
   begin
    changed:=public.workforce_lifecycle_transition(co,(r->>'id')::uuid,
     case when r->>'idle_days'='15' then 'inactivate' else 'offboard' end,
     null,'Verified inactivity for '||(r->>'idle_days')||' days. History retained.',(r->>'updated_at')::timestamptz,(r->>'version')::integer,true);
    delete from public.workforce_lifecycle_failures where company_id=co and workforce_id=(r->>'id')::uuid;
    results:=results||jsonb_build_array(changed);
   exception when others then
    insert into public.workforce_lifecycle_failures(company_id,workforce_id,error)
    values(co,(r->>'id')::uuid,sqlerrm)
    on conflict(company_id,workforce_id) do update set error=excluded.error,attempted_at=now(),
     attempts=public.workforce_lifecycle_failures.attempts+1;
    results:=results||jsonb_build_array(jsonb_build_object('id',r->>'id','error',sqlerrm));
   end;
  end loop;
 end loop;
 return results;
end
$$;

create or replace function public.fin_restore_options(co uuid,actor uuid)
returns setof jsonb language sql stable set search_path = public as $$
 select jsonb_build_object('id',w.id,'location_id',w.location_id,'dropx_id',w.dropx_id,'full_name',w.full_name,
  'station_code',a->>'station_code','queue',a->>'queue','onboarding_status',w.onboarding_status,
  'updated_at',w.updated_at,'version',(a->>'version')::integer)
 from workforce_lifecycle_audit(co) a join workforce w on w.company_id=co and w.id=(a->>'id')::uuid
 join designations d on d.id=w.designation_id and d.company_id=co
 where d.code in ('DA','PTDA','DCD','ODCD') and a->>'queue' in ('inactive','offboarded')
 and not (a->>'payment_review_required')::boolean and not (a->>'open_exit')::boolean
 and fin_reviewer(co,actor,w.location_id) order by w.dropx_id;
$$;
revoke all on function public.fin_restore_options(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fin_restore_options(uuid,uuid) to service_role;


-- ODCD absence is a Fleet vehicle selection. Bind it to one effective paid DA.
create or replace function public.fin_odcd_people(co uuid, site text, work_day date)
returns table(vehicle_id uuid,worker_id uuid,dropx_id text,full_name text)
language sql stable set search_path = public as $$
 with candidates as (
  select distinct v.id van,w.id worker,w.dropx_id code,w.full_name person
  from fleet_vehicles v
  join fleet_vehicle_sources vs on vs.company_id=co and vs.id=v.source_id and vs.is_active
  join designations d on d.company_id=co and d.id=vs.designation_id and d.code='ODCD'
  join stations st on st.company_id=co and st.station_code=v.station_code
  join field_executive_provider_mappings m on m.company_id=co and m.station_id=st.id
   and m.status='active' and work_day between m.effective_from and coalesce(m.effective_to,work_day)
  join payment_methods pm on pm.company_id=co and pm.id=m.payment_method_id and pm.is_active
   and pm.code='PER_PACKET_VAN_RENT_PER_DAY' and m.pay_type=pm.code
  join workforce w on w.company_id=co and w.id=m.workforce_id and w.deleted_at is null and w.is_active
  left join fleet_da_default_periods h on h.company_id=co and h.vehicle_id=v.id and h.station_code=site
   and h.effective_from<=work_day and (h.effective_to is null or h.effective_to>work_day)
  where v.company_id=co and v.station_code=site and v.deployment_status='deployed' and v.deployment_date<=work_day
   and case when (m.payment_values->>'DELIVERY') ~ '^[0-9]+([.][0-9]+)?$' then (m.payment_values->>'DELIVERY')::numeric>0 else false end
   and case when (m.payment_values->>'VAN_RENT_PER_DAY') ~ '^[0-9]+([.][0-9]+)?$' then (m.payment_values->>'VAN_RENT_PER_DAY')::numeric>0 else false end
   and case when h.vehicle_id is not null then nullif(trim(h.provider_employee_id),'')=trim(m.provider_member_id)
    else v.vehicle_no !~* '^PENDING' and nullif(regexp_replace(upper(v.vehicle_no),'[^A-Z0-9]','','g'),'')=
      regexp_replace(upper(w.vehicle_reg_no),'[^A-Z0-9]','','g') end
   and fin_da_evidence(co,w.id,st.id,work_day) @> '{"active":true}'
   and (fin_da_evidence(co,w.id,st.id,work_day)->>'lastDay')::date>=greatest(work_day,(now() at time zone 'Asia/Kolkata')::date)-15
 )
 select van,worker,code,person from candidates c where not exists(
   select from candidates other where other.van=c.van and other.worker<>c.worker);
$$;
revoke all on function public.fin_odcd_people(uuid,text,date) from public,anon,authenticated;
grant execute on function public.fin_odcd_people(uuid,text,date) to service_role;
alter table public.payment_requests add column if not exists fin_absent_worker_id uuid;
-- The legacy master hard-codes DCD + ODCD. Keep the other two rule constraints unchanged.
alter table public.payment_adhoc_driver_rules drop constraint if exists payment_adhoc_driver_rules_check;
update public.payment_adhoc_driver_rules set designation_codes=array['DCD','DA']::text[]
where reason_key='dcd_leave' and designation_codes is distinct from array['DCD','DA']::text[];
alter table public.payment_adhoc_driver_rules add constraint payment_adhoc_driver_rules_check check (
 (reason_key='dcd_leave' and designation_codes=array['DCD','DA']::text[]) or
 (reason_key='driver_leave' and designation_codes=array['DR']::text[]) or
 (reason_key='vehicle_service' and designation_codes='{}'::text[])
);

alter table public.payment_requests add column if not exists fin_review_version bigint not null default 0;
create table if not exists public.fin_payment_reviews (
 id bigint generated always as identity primary key, company_id uuid not null, request_id uuid not null,
 reviewer uuid not null, reviewed_at timestamptz not null default now(), fingerprint text not null,
 note text, unique(company_id,request_id,fingerprint)
);
alter table public.fin_payment_reviews enable row level security;
revoke all on public.fin_payment_reviews from anon,authenticated,public;
grant select,insert on public.fin_payment_reviews to service_role;

create or replace function public.fin_tl_account(co uuid,acct text)
returns boolean language sql stable set search_path = public as $$
 with staff as (
  select e.bank_account_no num from employees e join designations d on d.id=e.designation_id
   where e.company_id=co and (d.code='TL' or d.name ~* 'team[ -]*lead')
  union all select c.bank_account_no from contractors c where c.company_id=co and c.designation ~* 'team[ -]*lead|^TL$'
  union all select w.bank_account_no from workforce w left join designations d on d.id=w.designation_id
   where w.company_id=co and (d.code='TL' or d.name ~* 'team[ -]*lead' or w.designation ~* 'team[ -]*lead|^TL$')
 )
 select exists(select from staff where nullif(regexp_replace(upper(num),'[^0-9A-Z]','','g'),'')=
   regexp_replace(upper(acct),'[^0-9A-Z]','','g'));
$$;

create or replace function public.fin_tl_upi(co uuid,handle text)
returns boolean language sql stable set search_path=public as $$
 select exists(select from payment_contacts c where c.company_id=co and
  lower(trim(c.upi_id))=nullif(lower(trim(handle)),'') and fin_tl_account(co,c.bank_account_no));
$$;
revoke all on function public.fin_tl_upi(uuid,text) from public,anon,authenticated;
grant execute on function public.fin_tl_upi(uuid,text) to service_role;

create or replace function public.fin_review_state(p payment_requests, actor uuid)
returns jsonb language plpgsql stable set search_path = public as $$
declare
 driver jsonb:=p.details->'adhoc_driver'; evidence jsonb; performer jsonb; snapshot_key text; reason text;
 acct text:=coalesce(nullif(p.beneficiary_account_number,''),nullif(p.beneficiary_account_no,''),p.bank_account_no);
 reviewer_name text; reviewed timestamptz; mismatch boolean; alert text; od_worker uuid;
begin
 if p.adhoc_reason_key='odcd_absent' then
   select o.worker_id into od_worker from fin_odcd_people(p.company_id,p.location_code,p.adhoc_deployment_date) o where o.vehicle_id=p.adhoc_vehicle_id;
   evidence:=fin_da_evidence(p.company_id,coalesce(p.fin_absent_worker_id,od_worker),p.location_id,p.adhoc_deployment_date);
 elsif driver->>'workforce_id' is not null then
   evidence:=fin_da_evidence(p.company_id,(driver->>'workforce_id')::uuid,p.location_id,(driver->>'work_date')::date);
 end if;
 if coalesce(p.delivery_performer_workforce_id,p.adhoc_workforce_id) is not null then
   performer:=fin_da_evidence(p.company_id,coalesce(p.delivery_performer_workforce_id,p.adhoc_workforce_id),
     p.location_id,coalesce(p.delivery_work_date,p.adhoc_work_date,p.work_date));
 end if;
 mismatch:=p.adhoc_reason_key='high_volume' and p.remarks ~* 'o[ .-]?dcd' and p.remarks ~* 'absen|leave|unavail|not available';
 if mismatch then alert:='ODCD absence mentioned under High Volume. Verify excess load independently or return for correction.'; end if;
 if (p.payment_mode='upi_payment' and fin_tl_upi(p.company_id,p.payment_reference)) or fin_tl_account(p.company_id,acct) or fin_tl_account(p.company_id,p.bank_account_no)
    or fin_tl_account(p.company_id,p.beneficiary_account_no) then reason:='Team Lead account match. Return for the actual payee’s details.';
 elsif p.adhoc_reason_key='odcd_absent' and (od_worker is null or
   (p.fin_absent_worker_id is not null and p.fin_absent_worker_id<>od_worker)) then
    reason:='ODCD absence requires the mapped daily van rent and per-packet DA. Check Fleet and return for correction.';
 elsif driver->>'reason_key'='dcd_leave' and ((evidence->>'active')::boolean is not true or evidence->>'role' not in ('DA','DCD') or evidence->>'lastDay' is null
    or (evidence->>'lastDay')::date < (driver->>'work_date')::date-7)
    then reason:='No eligible DA or DCD deliveries in the preceding 7 days. Return for correction.';
 elsif mismatch and p.remarks !~* 'volum|high load|excess|overload|extra load' then reason:='Return for the correct ODCD reason or verified volume details.';
 elsif p.amount is null or p.amount<=0 or (coalesce(p.payment_mode,'account_transfer')='account_transfer'
   and (nullif(trim(acct),'') is null or nullif(trim(coalesce(nullif(p.beneficiary_ifsc,''),p.ifsc)),'') is null
   or nullif(trim(coalesce(nullif(p.beneficiary_account_holder,''),p.account_holder_name)),'') is null))
   or (p.payment_mode='upi_payment' and nullif(trim(p.payment_reference),'') is null)
   or (p.payment_mode='online_payment' and nullif(trim(p.payment_portal),'') is null)
   then reason:='Complete payment details first.';
 end if;
 snapshot_key:=encode(sha256(convert_to(jsonb_build_array(
  p.id,p.company_id,p.location_id,p.fin_review_version,p.request_no,p.requested_by,p.payment_head_id,p.work_date,p.approval_cycle,
  p.amount,p.amount_requested,p.amount_approved,p.bank_paid_amount,p.payment_mode,p.payment_reference,p.payment_portal,
  p.bank_account_no,p.beneficiary_account_number,p.beneficiary_account_no,p.beneficiary_account_holder,p.account_holder_name,
  p.ifsc,p.beneficiary_ifsc,p.remarks,p.details,p.adhoc_reason_key,p.adhoc_vehicle_id,od_worker,p.adhoc_deployment_date,p.adhoc_workforce_id,p.delivery_performer_workforce_id,
  p.delivery_provider_employee_id,p.adhoc_provider_employee_id,p.delivery_shipment_id,p.adhoc_shipment_id,
  p.delivery_performer_name,p.delivery_identity_confirmed,p.delivery_work_date,p.adhoc_work_date,p.requested_for_name,p.contact_no,p.supporting_document_path,p.email,p.payment_process_role_ids,
  (select jsonb_agg(to_jsonb(a) order by a.id) from payment_request_answers a where a.payment_request_id=p.id and a.company_id=p.company_id)
 )::text,'UTF8')),'hex');
 select u.full_name,r.reviewed_at into reviewer_name,reviewed from fin_payment_reviews r
 left join profiles u on u.id=r.reviewer where r.company_id=p.company_id and r.request_id=p.id and r.fingerprint=snapshot_key;
 return jsonb_build_object('id',p.id,'token',snapshot_key,'approved',reviewed is not null and reason is null,
  'reviewer',reviewer_name,'at',reviewed,'block',reason,'alert',alert,'evidence',evidence,'performer',performer,
  'reason',coalesce(driver->>'reason_label',p.adhoc_reason_key),'workDay',coalesce(driver->>'work_date',p.adhoc_work_date::text,p.work_date::text),
  'provider',coalesce(p.delivery_provider_employee_id,p.adhoc_provider_employee_id),'canApprove',
   actor is distinct from p.requested_by and fin_reviewer(p.company_id,actor,p.location_id,coalesce(p.payment_process_role_ids,'{}')));
end $$;

create or replace function public.fin_review_list(co uuid, actor uuid, ids uuid[])
returns setof jsonb language sql stable set search_path = public as $$
 select fin_review_state(p,actor) from payment_requests p where p.company_id=co and p.id=any(ids);
$$;
create or replace function public.fin_approve(co uuid, actor uuid, req uuid, token text, note text)
returns void language plpgsql set search_path = public as $$
declare p payment_requests; state jsonb;
begin
 select * into p from payment_requests where company_id=co and id=req for update;
 if not found or not (p.status in ('approved','processing','owner_approved') or
  (p.status='resubmitted' and p.approval_status='RE_APPROVED')) then raise exception 'Refresh this payment before review.'; end if;
 state:=fin_review_state(p,actor);
 if not coalesce((state->>'canApprove')::boolean,false) then raise exception 'An independent Finance reviewer is required.'; end if;
 if state->>'block' is not null then raise exception '%',state->>'block'; end if;
 if token is distinct from state->>'token' or (state->>'approved')::boolean then raise exception 'Payment changed or already reviewed. Refresh.'; end if;
 if state->>'alert' is not null and length(trim(coalesce(note,'')))<8 then raise exception 'Record how you verified the extra volume.'; end if;
 insert into fin_payment_reviews(company_id,request_id,reviewer,fingerprint,note) values(co,req,actor,token,left(note,500));
end $$;

create or replace function public.fin_require_review(p payment_requests)
returns void language plpgsql set search_path = public as $$
declare state jsonb:=fin_review_state(p,null);
begin
 if (state->>'approved')::boolean is not true then
  raise exception '% · %',p.request_no,coalesce(state->>'block','Finance approval required before release.');
 end if;
end $$;


-- Keep the bank's existing replay and settlement checks. Recheck even repeat exports under the row lock.
CREATE OR REPLACE FUNCTION public.prepare_payment_request_bank_export(p_company_id uuid, p_actor_user_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  entry jsonb; r public.payment_requests%rowtype; total numeric; paid numeric;
  old_flag text:=current_setting('app.payment_request_bank_settlement',true);
  prepared integer:=0; seq integer;
begin
  if p_company_id is null or p_actor_user_id is null or not exists(select 1 from public.profiles where id=p_actor_user_id and is_active) then
    raise exception 'Company and valid payment actor are required.';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then
    raise exception 'Select between 1 and 5000 payment requests for bank export.';
  end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(p_rows))<>jsonb_array_length(p_rows) then
    raise exception 'Bank export contains duplicate or missing payment request IDs.';
  end if;
  perform set_config('app.payment_request_bank_settlement','allowed',true);
  for entry in select value from jsonb_array_elements(p_rows) order by value->>'id' loop
    select * into r from public.payment_requests
      where company_id=p_company_id and id=(entry->>'id')::uuid for update;
    if not found then raise exception 'A selected payment no longer belongs to this company.'; end if;
    if lower(coalesce(r.payment_mode,'account_transfer'))<>'account_transfer'
      or not(lower(coalesce(r.status,'')) in ('approved','processing','owner_approved')
        or (r.status='resubmitted' and r.approval_status='RE_APPROVED')) then
      raise exception 'A selected request is no longer approved for bank processing.';
    end if;
    perform public.fin_require_review(r);
    total:=round(coalesce(r.amount,r.amount_requested,0),2);
    paid:=coalesce(r.bank_paid_amount,0);
    if total<=paid or public.workforce_payout_bank_account_canonical(entry->>'credit_account')=''
      or public.workforce_payout_bank_ifsc_canonical(entry->>'ifsc')=''
      or paid is distinct from (entry->>'paid_amount')::numeric
      or total is distinct from (entry->>'approved_amount')::numeric
      or public.workforce_payout_bank_reference_canonical(r.request_no) is distinct from public.workforce_payout_bank_reference_canonical(entry->>'reference_no')
      or public.workforce_payout_bank_account_canonical(coalesce(nullif(r.beneficiary_account_number,''),nullif(r.beneficiary_account_no,''),r.bank_account_no)) is distinct from public.workforce_payout_bank_account_canonical(entry->>'credit_account')
      or public.workforce_payout_bank_ifsc_canonical(coalesce(nullif(r.beneficiary_ifsc,''),r.ifsc)) is distinct from public.workforce_payout_bank_ifsc_canonical(entry->>'ifsc') then
      raise exception 'Payment balance or beneficiary changed. Refresh the worksheet before downloading the bank file.';
    end if;
    update public.payment_requests set status='processing',approval_status='PROCESSING',
      processing_started_at=clock_timestamp(),updated_at=clock_timestamp(),updated_by=p_actor_user_id
      where company_id=p_company_id and id=r.id;
    select coalesce(max(sequence_no),0)+1 into seq from public.payment_request_approvals
      where company_id=p_company_id and (payment_request_id=r.id or request_id=r.id);
    insert into public.payment_request_approvals(company_id,request_id,payment_request_id,sequence_no,role_code,status,action,comments,approver_user_id,approval_cycle,created_at)
      values(p_company_id,r.id,r.id,seq,'BANK','processing','processing',
        'Bank transfer file generated for unpaid balance ₹'||(total-paid)||'; already paid ₹'||paid||'.',
        p_actor_user_id,coalesce(r.approval_cycle,1),clock_timestamp());
    prepared:=prepared+1;
  end loop;
  perform set_config('app.payment_request_bank_settlement',coalesce(old_flag,''),true);
  return jsonb_build_object('prepared',prepared);
end $function$
;

create or replace function public.fin_gate()
returns trigger language plpgsql set search_path = public as $$
declare changed boolean; releasing boolean; reconciling boolean;
begin
 changed:=tg_op='INSERT' or row(new.bank_account_no,new.beneficiary_account_no,new.beneficiary_account_number)
   is distinct from row(old.bank_account_no,old.beneficiary_account_no,old.beneficiary_account_number);
 if new.payment_mode='upi_payment' and (tg_op='INSERT' or new.payment_reference is distinct from old.payment_reference
    or new.payment_mode is distinct from old.payment_mode) and fin_tl_upi(new.company_id,new.payment_reference)
 then raise exception 'This UPI ID is linked to a Team Lead account. Enter the actual beneficiary.'; end if;
 if changed and (fin_tl_account(new.company_id,new.bank_account_no)
   or fin_tl_account(new.company_id,new.beneficiary_account_no)
   or fin_tl_account(new.company_id,new.beneficiary_account_number)) then
  raise exception 'Team Lead accounts cannot be used. Enter the actual beneficiary account.';
 end if;
 if new.adhoc_reason_key='odcd_absent' and (tg_op='INSERT' or old.status in ('draft','returned','rejected') or
   new.adhoc_vehicle_id is distinct from old.adhoc_vehicle_id or new.adhoc_reason_key is distinct from old.adhoc_reason_key
   or new.adhoc_deployment_date is distinct from old.adhoc_deployment_date or new.location_id is distinct from old.location_id) and new.status not in ('cancelled','rejected','returned') then
   select o.worker_id into new.fin_absent_worker_id from fin_odcd_people(new.company_id,new.location_code,new.adhoc_deployment_date) o
     where o.vehicle_id=new.adhoc_vehicle_id;
   if new.fin_absent_worker_id is null then raise exception 'Select a recently delivering ODCD DA mapped to daily van rent plus per-packet pay at this station.'; end if;
 elsif tg_op='UPDATE' then new.fin_absent_worker_id:=old.fin_absent_worker_id;
 end if;
 if new.adhoc_reason_key='high_volume' and new.remarks ~* 'o[ .-]?dcd' and new.remarks ~* 'absen|leave|unavail|not available'
  and new.remarks !~* 'volum|high load|excess|overload|extra load'
  and (tg_op='INSERT' or new.adhoc_reason_key is distinct from old.adhoc_reason_key or new.remarks is distinct from old.remarks)
 then raise exception 'Use ODCD absent for absence cover. For mixed cases, document the extra volume.'; end if;
 if tg_op='INSERT' and exists(select from payment_heads where id=new.payment_head_id and company_id=new.company_id and code='ADHOC_DRIVER')
  and nullif(new.details->'adhoc_driver'->>'reason_key','') is null then raise exception 'Choose a structured driver reason.'; end if;
 if tg_op='UPDATE' and old.status in ('returned','rejected','cancelled','draft') and new.status is distinct from old.status
   and new.status not in ('returned','rejected','cancelled','draft') and new.details->'adhoc_driver'->>'reason_key'='dcd_leave'
 then perform validate_adhoc_driver_request(new.company_id,new.location_code,new.details->'adhoc_driver',new.id); end if;
 if tg_op='UPDATE' and ((new.status in ('returned','rejected','cancelled','resubmitted') and new.status is distinct from old.status)
  or changed or row(new.amount,new.ifsc,new.beneficiary_ifsc,new.account_holder_name,new.payment_mode,new.payment_reference,new.remarks,new.details)
  is distinct from row(old.amount,old.ifsc,old.beneficiary_ifsc,old.account_holder_name,old.payment_mode,old.payment_reference,old.remarks,old.details))
 then new.fin_review_version:=old.fin_review_version+1; end if;
 releasing:=(lower(new.status) in ('processing','processed','paid') and new.status is distinct from old.status)
    or (upper(new.approval_status) in ('PROCESSING','PROCESSED','PAID') and new.approval_status is distinct from old.approval_status)
    or (new.paid_at is not null and old.paid_at is null) or (coalesce(new.bank_paid_amount,0)>coalesce(old.bank_paid_amount,0));
 -- Existing transfers already at the bank must still reconcile against actual credit evidence.
 reconciling:=tg_op='UPDATE' and old.status='processing'
   and current_setting('app.payment_request_bank_settlement',true)='allowed'
   and coalesce(new.bank_paid_amount,0)>coalesce(old.bank_paid_amount,0) and not changed;
 if releasing and reconciling is not true then
   if tg_op='INSERT' then raise exception 'Create and review the payment before release.'; end if;
   perform fin_require_review(new);
 end if;
 return new;
end $$;
drop trigger if exists zzz_fin_gate on public.payment_requests;
create trigger zzz_fin_gate before insert or update on public.payment_requests for each row execute function public.fin_gate();

-- Older inactive DA rows can predate the lifecycle controls table.
create or replace function public.fin_protect_da_return() returns trigger language plpgsql set search_path=public as $$
begin
 if old.is_active is false and new.is_active and
 (old.lifecycle_status in ('inactive','offboarded') or old.onboarding_status='active')
 and exists(select from designations d where d.id=old.designation_id and d.company_id=old.company_id and d.code in ('DA','PTDA','DCD','ODCD'))
 and not exists(select from workforce_status_controls c where c.company_id=old.company_id and c.workforce_id=old.id
  and c.status in ('active','onboarding') and c.rejoined_at=now() and fin_reviewer(c.company_id,c.changed_by,old.location_id))
 then raise exception 'Restore this DA through the Finance reactivation desk.'; end if;
 return new;
end $$;
revoke all on function public.fin_protect_da_return() from public,anon,authenticated;
drop trigger if exists fin_protect_da_return on public.workforce;
create trigger fin_protect_da_return before update on public.workforce for each row execute function public.fin_protect_da_return();

revoke all on function public.fin_reviewer(uuid,uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.fin_reviewer(uuid,uuid,uuid,uuid[]) to service_role;
revoke all on function public.fin_da_evidence(uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.fin_da_evidence(uuid,uuid,uuid,date) to service_role;
revoke all on function public.fin_da_due(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fin_da_due(uuid,jsonb) to service_role;
revoke all on function public.fin_tl_account(uuid,text) from public,anon,authenticated;
grant execute on function public.fin_tl_account(uuid,text) to service_role;
revoke all on function public.fin_review_state(payment_requests,uuid) from public,anon,authenticated;
grant execute on function public.fin_review_state(payment_requests,uuid) to service_role;
revoke all on function public.fin_review_list(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.fin_review_list(uuid,uuid,uuid[]) to service_role;
revoke all on function public.fin_approve(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.fin_approve(uuid,uuid,uuid,text,text) to service_role;
revoke all on function public.fin_require_review(payment_requests) from public,anon,authenticated;
grant execute on function public.fin_require_review(payment_requests) to service_role;
revoke all on function public.fin_gate() from public,anon,authenticated;
grant execute on function public.fin_gate() to service_role;
