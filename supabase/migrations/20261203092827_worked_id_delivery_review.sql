-- Reviewed attendance is a payroll fact, never a fabricated biometric punch.
alter table public.workforce_worked_id_reviews add column if not exists attendance_confirmed boolean not null default false;
alter table public.workforce_worked_id_reviews add column if not exists payroll_station_id uuid references public.stations(id);
alter table public.workforce_worked_id_reviews drop constraint if exists workforce_worked_id_reviews_decision_check;
alter table public.workforce_worked_id_reviews add constraint workforce_worked_id_reviews_decision_check
 check (decision in ('worked','not_worked','other_work','reopened','confirmed_work'));

create or replace function public.worked_id_has_own_delivery(p_company uuid,p_worker uuid,p_date date) returns boolean
language sql stable set search_path='' as $$
 select exists(select 1 from public.cps_shipment_daily s
 join public.field_executive_provider_mappings m on m.company_id=s.company_id
  and upper(btrim(m.provider_member_id))=upper(btrim(s.provider_employee_id))
 join public.providers p on p.id=m.provider_id and p.company_id=m.company_id
 join public.workforce w on w.id=p_worker and w.company_id=m.company_id
 where s.company_id=p_company and s.work_date=p_date and coalesce(s.total_delivery,0)>0
 and coalesce(m.workforce_id,m.contractor_id,m.employee_id,m.field_executive_id) in(w.id,w.source_profile_id)
 and m.status in('active','closed') and p_date between m.effective_from and coalesce(m.effective_to,p_date)
 and upper(p.code||' '||p.name) like '%'||upper(s.client)||'%');
$$;
revoke all on function public.worked_id_has_own_delivery(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.worked_id_has_own_delivery(uuid,uuid,date) to service_role;

create or replace function public.worked_id_review_pay_station(p_company uuid,p_worker uuid,p_station uuid,p_date date) returns uuid
language plpgsql stable set search_path='' as $$
declare eligible uuid[];
begin
 if public.worked_id_fixed_delivery_day(p_company,p_worker,p_station,p_date) then return p_station;end if;
 -- A report at Y may use an ID mapped at X. Only a unique dated pay station
 -- can be used; ambiguous concurrent payment setups must be resolved first.
 select array_agg(distinct st.id) into eligible from public.stations st
 where st.company_id=p_company and public.worked_id_fixed_delivery_day(p_company,p_worker,st.id,p_date)
 and exists(select 1 from public.cps_shipment_daily s
  join public.field_executive_provider_mappings m on m.company_id=s.company_id and upper(btrim(m.provider_member_id))=upper(btrim(s.provider_employee_id))
  join public.workforce w on w.id=p_worker and w.company_id=m.company_id
  join public.providers pr on pr.id=m.provider_id and pr.company_id=m.company_id
  join public.stations report on report.company_id=s.company_id and report.station_code=s.station_code and report.id=p_station
  where s.company_id=p_company and s.work_date=p_date and s.total_delivery>0 and m.station_id=st.id
  and coalesce(m.workforce_id,m.employee_id,m.contractor_id,m.field_executive_id) in(w.id,w.source_profile_id)
  and m.status in('active','closed') and p_date between m.effective_from and coalesce(m.effective_to,p_date)
  and upper(pr.code||' '||pr.name) like '%'||upper(s.client)||'%');
 if cardinality(eligible)=1 then return eligible[1];end if;
 return null;
end $$;
revoke all on function public.worked_id_review_pay_station(uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.worked_id_review_pay_station(uuid,uuid,uuid,date) to service_role;

do $migration$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('payroll_station_id' in body)=0 then
  body:=replace(body,'work_date,decision,reason,updated_by)','work_date,decision,reason,updated_by,payroll_station_id)');
  body:=replace(body,'p_date,p_decision,btrim(p_reason),p_actor)','p_date,p_decision,btrim(p_reason),p_actor,case when p_decision=''confirmed_work'' then public.worked_id_review_pay_station(p_company,p_worker,p_station,p_date) else p_station end)');
  body:=replace(body,'set station_id=excluded.station_id,decision=excluded.decision','set station_id=excluded.station_id,payroll_station_id=excluded.payroll_station_id,decision=excluded.decision');
 end if;
 if position('-- Verified own delivery work' in body)=0 then
  body:=replace(body,$a$p_decision not in ('worked','not_worked','other_work','reopened')$a$,$b$p_decision not in ('worked','not_worked','other_work','reopened','confirmed_work')$b$);
  anchor:='if p_decision<>''reopened'' and not (p_decision=''worked''';
  if position(anchor in body)=0 then raise exception 'Biometric review guard changed';end if;
  body:=replace(body,anchor,'if p_decision not in (''reopened'',''confirmed_work'') and not (p_decision in (''not_worked'',''other_work'') and public.worked_id_has_own_delivery(p_company,p_worker,p_date)) and not (p_decision=''worked''');
  anchor:='if p_decision=''not_worked'' and (exists';
  if position(anchor in body)=0 then raise exception 'Imported attendance guard changed';end if;
  body:=replace(body,anchor,'if p_decision in (''not_worked'',''confirmed_work'') and (exists');
  anchor:='if p_decision=''worked'' and jsonb_array_length(p_shares)=0';
  body:=replace(body,anchor,$guard$
 -- Verified own delivery work: a reviewer must establish work, not infer it from a count.
 if p_decision='confirmed_work' then
  if public.worked_id_review_pay_station(p_company,p_worker,p_station,p_date) is null
   or not public.worked_id_has_own_delivery(p_company,p_worker,p_date) then
   raise exception 'Confirm work only for an associate with mapped deliveries and their own fixed payment terms on this date.';end if;
  if exists(select 1 from public.workforce_worked_id_shares sh join public.workforce_worked_id_reviews rr on rr.id=sh.review_id
    where rr.company_id=p_company and rr.work_date=p_date and rr.decision='worked' and sh.owner_workforce_id=p_worker and not sh.owner_worked)
  then raise exception 'This ID work is already assigned to another person with the owner absent. Reopen that allocation first.';end if;
 end if;
 if p_decision='worked' and jsonb_array_length(p_shares)=0$guard$);
  execute body;
 end if;
 -- Ordinary edits/reopen must clear any earlier performer attendance confirmation.
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 if position('attendance_confirmed=false' in body)=0 then
  body:=replace(body,'version=workforce_worked_id_reviews.version+1,updated_by=p_actor','attendance_confirmed=false,version=workforce_worked_id_reviews.version+1,updated_by=p_actor');
 end if;
 execute body;
 body:=pg_get_functiondef('public.save_workforce_worked_id_review(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 body:=replace(body,'if p_decision<>''reopened'' and not (public.worked_id_fixed_delivery_day',
 'if p_decision<>''reopened'' and not (p_decision=''confirmed_work'' and public.worked_id_review_pay_station(p_company,p_worker,p_station,p_date) is not null) and not (public.worked_id_fixed_delivery_day');
 body:=replace(body,'p_decision not in (''worked'',''not_worked'',''reopened'')','p_decision not in (''worked'',''not_worked'',''reopened'',''confirmed_work'')');
 execute body;
 body:=pg_get_functiondef('public.save_workforce_worked_id_batch(uuid,uuid,jsonb)'::regprocedure);
 body:=replace(body,'decision in (''worked'',''not_worked'',''reopened'')','decision in (''worked'',''not_worked'',''reopened'',''confirmed_work'')');
 execute body;
 body:=pg_get_functiondef('public.worked_id_validate_absent_owner(uuid,uuid,date)'::regprocedure);
 body:=replace(body,'r.decision in(''worked'',''other_work'')','r.decision in(''worked'',''other_work'',''confirmed_work'')');
 execute body;
end $migration$;

-- A handful of deliveries may be buddy training, but never auto-approve it.
-- Keep registration-month, two-day limit, buddy evidence and CM/AOM approval.
do $migration$
declare body text; start_at integer; end_at integer;
begin
 body:=pg_get_functiondef('public.worked_id_training_buddy(uuid,uuid,uuid,date,uuid)'::regprocedure);
 start_at:=position('if exists(select 1 from public.cps_shipment_daily s join' in body);
 end_at:=position('if w.id is null' in body);
 if start_at>0 and end_at>start_at then
  body:=substring(body from 1 for start_at-1)||$guard$
 if (select coalesce(sum(s.total_delivery),0) from public.cps_shipment_daily s where s.company_id=p_company and s.work_date=p_date
 and exists(select 1 from public.field_executive_provider_mappings m join public.providers pr on pr.id=m.provider_id
 where m.company_id=s.company_id and upper(btrim(m.provider_member_id))=upper(btrim(s.provider_employee_id))
 and coalesce(m.workforce_id,m.contractor_id,m.employee_id,m.field_executive_id) in(w.id,w.source_profile_id)
 and m.status in('active','closed') and p_date between m.effective_from and coalesce(m.effective_to,p_date)
 and upper(pr.code||' '||pr.name) like '%'||upper(s.client)||'%'))>=15
 then raise exception '15 or more own-ID deliveries are recorded. Review actual work instead of low-delivery training.';end if;
 $guard$||substring(body from end_at);
  execute body;
 end if;
end $migration$;

do $migration$
declare body text; columns text;
begin
 body:=pg_get_viewdef('public.workforce_payout_attendance_facts'::regclass,true);
 if position('Verified work review:' in body)=0 then
  select string_agg('v.'||quote_ident(attname),',' order by attnum) into columns
   from pg_attribute where attrelid='public.workforce_payout_attendance_facts'::regclass and attnum>0 and not attisdropped;
  execute 'create or replace view public.workforce_payout_attendance_facts with(security_invoker=true) as
   select base.* from ('||rtrim(body,';')||') base where not exists (
    select 1 from public.workforce_worked_id_reviews r join public.workforce w on w.id=r.workforce_id and w.company_id=r.company_id
    where r.company_id=base.company_id and r.work_date=base.punch_date and (r.decision=''confirmed_work'' or (r.decision=''worked'' and r.attendance_confirmed))
    and coalesce(base.workforce_id,base.employee_id,base.contractor_id,base.field_executive_id) in(w.id,w.source_profile_id))
   union all select '||columns||' from public.workforce_worked_id_reviews r
   join public.workforce w on w.id=r.workforce_id and w.company_id=r.company_id
   join public.stations st on st.id=coalesce(r.payroll_station_id,r.station_id) and st.company_id=r.company_id
   cross join lateral jsonb_populate_record(null::public.attendance_daily,jsonb_build_object(
    ''id'',r.id,''company_id'',r.company_id,''workforce_id'',r.workforce_id,''location_id'',st.id,
    ''station_code'',st.station_code,''punch_date'',r.work_date,''worker_name'',w.full_name,
    ''status'',''P'',''punch_count'',0,''work_minutes'',0,''updated_at'',r.updated_at,
    ''remark'',''Verified work review: ''||r.reason)) v where r.decision=''confirmed_work'' or (r.decision=''worked'' and r.attendance_confirmed)
    or (r.decision=''other_work'' and exists(select 1 from public.workforce_buddy_training_requests t where t.company_id=r.company_id and t.workforce_id=r.workforce_id and t.work_date=r.work_date and t.status=''approved'')
     and not exists(select 1 from public.attendance_daily a where a.company_id=r.company_id and a.punch_date=r.work_date and coalesce(a.workforce_id,a.employee_id,a.contractor_id,a.field_executive_id) in(w.id,w.source_profile_id)))';
 end if;
end $migration$;
notify pgrst,'reload schema';
