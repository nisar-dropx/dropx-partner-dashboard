-- Fleet-linked vendor statements. No historical invoices or payments are changed.
alter table public.vendor_service_contracts drop constraint if exists vendor_service_contracts_rate_type_check;
alter table public.vendor_service_contracts add constraint vendor_service_contracts_rate_type_check check(rate_type in ('fixed_cycle','daily_attendance','hourly','per_visit'));
alter table public.vendor_service_contracts drop constraint if exists vendor_service_contracts_attendance_source_check;
alter table public.vendor_service_contracts add constraint vendor_service_contracts_attendance_source_check check(attendance_source in ('none','biometric','fleet','manual'));
alter table public.vendor_billing_cycles add column if not exists reviewed_by uuid references public.profiles(id);
alter table public.vendor_billing_cycles add column if not exists reviewed_at timestamptz;
alter table public.vendor_billing_cycles add column if not exists invoice_total numeric(14,2);
alter table public.vendor_billing_cycles add column if not exists tax_amount numeric(14,2) not null default 0;
alter table public.vendor_billing_cycles add column if not exists withholding_amount numeric(14,2) not null default 0;

create table public.vendor_adhoc_reviews (
  company_id uuid not null references public.companies(id),
  contract_id uuid not null references public.vendor_service_contracts(id),
  request_id uuid not null references public.payment_requests(id),
  source_fingerprint text not null,
  decision text not null check(decision in ('deduct','exclude','mismatch')),
  note text not null check(length(trim(note)) >= 5),
  reviewed_by uuid not null references public.profiles(id),
  reviewed_at timestamptz not null default now(),
  primary key(contract_id,request_id)
);
create table public.vendor_service_units (
  company_id uuid not null references public.companies(id),
  contract_id uuid not null references public.vendor_service_contracts(id),
  work_date date not null,
  service_code text not null check(service_code in ('primary','housekeeping')),
  units numeric(10,2) not null check(units between 0 and 10000),
  note text not null check(length(trim(note)) >= 5),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key(contract_id,work_date,service_code)
);
create table public.vendor_invoice_claims (
  company_id uuid not null references public.companies(id),
  vendor_id uuid not null references public.vendors(id),
  financial_year integer not null,
  invoice_number text not null,
  file_sha256 text not null,
  cycle_id uuid not null unique references public.vendor_billing_cycles(id),
  primary key(company_id,vendor_id,financial_year,invoice_number),
  unique(company_id,vendor_id,file_sha256)
);
create index vendor_adhoc_reviews_company on public.vendor_adhoc_reviews(company_id,contract_id);
create index vendor_service_units_company on public.vendor_service_units(company_id,contract_id,work_date);
alter table public.vendor_adhoc_reviews enable row level security;
alter table public.vendor_service_units enable row level security;
alter table public.vendor_invoice_claims enable row level security;
revoke all on public.vendor_adhoc_reviews,public.vendor_service_units,public.vendor_invoice_claims from public,anon,authenticated;
grant select,insert,update on public.vendor_adhoc_reviews,public.vendor_service_units,public.vendor_invoice_claims to service_role;
create policy vendor_adhoc_reviews_service on public.vendor_adhoc_reviews for all to service_role using(true) with check(true);
create policy vendor_service_units_service on public.vendor_service_units for all to service_role using(true) with check(true);
create policy vendor_invoice_claims_service on public.vendor_invoice_claims for all to service_role using(true) with check(true);

create or replace function public.vendor_statement_sources(p_company uuid,p_contract uuid,p_start date,p_end date)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare c public.vendor_service_contracts; result jsonb;
begin
 select * into c from public.vendor_service_contracts where company_id=p_company and id=p_contract;
 if not found or p_end<p_start or p_end-p_start>366 then raise exception 'Invalid vendor statement scope'; end if;
 select jsonb_build_object(
 'contract',jsonb_build_object('id',c.id,'vendor_id',c.vendor_id,'location_id',c.location_id,'fleet_vehicle_id',c.fleet_vehicle_id,'payout_frequency_months',c.payout_frequency_months,'rate_type',c.rate_type,'rate_amount',c.rate_amount,'attendance_source',c.attendance_source,'terms',c.terms),
 'adhoc',coalesce((select jsonb_agg(f.fact || jsonb_build_object('fingerprint',md5(f.fact::text)) order by f.id) from (
   select r.id,jsonb_build_object('id',r.id,'request_no',r.request_no,'work_date',r.adhoc_deployment_date,'vehicle_id',r.adhoc_vehicle_id,
     'station_code',coalesce(r.station_code,r.location_code,s.station_code),'location_id',r.location_id,'reason',r.adhoc_reason_key,'amount',coalesce(r.amount,r.amount_requested,0)) fact
   from public.payment_requests r join public.stations s on s.id=c.location_id and s.company_id=p_company
   where r.company_id=p_company and c.fleet_vehicle_id is not null and r.adhoc_deployment_date between p_start and p_end
   and (r.adhoc_vehicle_id=c.fleet_vehicle_id or (r.adhoc_vehicle_id is null and r.adhoc_reason_key='vendor_absent' and (r.location_id=c.location_id or upper(coalesce(r.station_code,r.location_code))=s.station_code)))
   and lower(coalesce(r.status,'')) not in ('draft','cancelled','rejected') and upper(coalesce(r.approval_status,'')) not in ('CANCELLED','REJECTED')
 ) f),'[]'::jsonb),
 'reviews',coalesce((select jsonb_agg(to_jsonb(v) order by v.request_id) from public.vendor_adhoc_reviews v where v.company_id=p_company and v.contract_id=c.id and exists(select 1 from public.payment_requests pr where pr.id=v.request_id and pr.adhoc_deployment_date between p_start and p_end)),'[]'::jsonb),
 'units',coalesce((select jsonb_agg(to_jsonb(u) order by u.work_date,u.service_code) from public.vendor_service_units u where u.company_id=p_company and u.contract_id=c.id and u.work_date between p_start and p_end),'[]'::jsonb),
 'attendance',case when c.attendance_source='biometric' then coalesce((select jsonb_agg(jsonb_build_object('punch_date',a.punch_date,'status',a.status,'punch_count',a.punch_count,'work_minutes',a.work_minutes,'location_id',a.location_id) order by a.punch_date,a.id)
 from public.attendance_daily a where a.company_id=p_company and a.punch_date between p_start and p_end
 and exists(select 1 from public.biometric_enrolments b where b.company_id=p_company and b.profile_type='vendor' and b.account_id=c.vendor_id and b.status='Active' and b.enrolment_id=a.enrolment_id)),'[]'::jsonb) else '[]'::jsonb end,
 'fleet',case when c.attendance_source='fleet' then coalesce((select jsonb_agg(jsonb_build_object('work_date',d.work_date,'day_status',d.day_status) order by d.work_date,d.id) from public.fleet_vehicle_day_confirmations d where d.company_id=p_company and d.vehicle_id=c.fleet_vehicle_id and d.work_date between p_start and p_end),'[]'::jsonb) else '[]'::jsonb end
 ) into result;
 return result || jsonb_build_object('hash',md5(result::text));
end $$;

revoke all on function public.vendor_statement_sources(uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.vendor_statement_sources(uuid,uuid,date,date) to service_role;

-- Save/review a calculation while holding the contract lock. This also advances the
-- next cycle cursor atomically, so failed writes cannot skip a service period.
create or replace function public.vendor_save_statement(p_company uuid,p_contract uuid,p_actor uuid,p_start date,p_end date,p_next date,p_snapshot jsonb,p_confirm boolean default false,p_version text default null)
returns uuid language plpgsql security invoker set search_path='' as $$
declare c public.vendor_service_contracts; b public.vendor_billing_cycles; sid uuid; current_source jsonb;
begin
 select * into c from public.vendor_service_contracts where company_id=p_company and id=p_contract for update;
 if not found or c.status<>'active' or p_start<c.start_date or p_end>coalesce(c.end_date,p_end) or p_end>=(now() at time zone 'Asia/Kolkata')::date then raise exception 'Only closed service periods in an active contract can be billed'; end if;
 current_source:=public.vendor_statement_sources(p_company,p_contract,p_start,p_end);
 if current_source->>'hash' is distinct from p_snapshot->>'hash' then raise exception 'Source data changed. Refresh the statement.'; end if;
 select * into b from public.vendor_billing_cycles where company_id=p_company and contract_id=p_contract and period_start=p_start and period_end=p_end for update;
 if found then
   if b.payment_request_id is not null or b.status<>'ready' then raise exception 'Submitted statements are locked'; end if;
   if p_version::timestamptz is distinct from b.updated_at then raise exception 'Statement changed. Reload before continuing.'; end if;
 elsif p_start<>c.next_period_start then raise exception 'Generate the next service period first';
 end if;
 if p_confirm and (jsonb_array_length(coalesce(p_snapshot->'blockers','[]'::jsonb))>0 or b.attendance_snapshot->>'hash' is distinct from p_snapshot->>'hash') then raise exception 'Refresh and resolve all exceptions before confirming the statement'; end if;
 insert into public.vendor_billing_cycles(company_id,contract_id,period_start,period_end,due_date,expected_units,present_units,absent_units,gross_amount,deduction_amount,payable_amount,attendance_snapshot,created_by,updated_by,reviewed_by,reviewed_at)
 values(p_company,c.id,p_start,p_end,p_end,(p_snapshot->>'expectedUnits')::numeric,(p_snapshot->>'presentUnits')::numeric,(p_snapshot->>'absentUnits')::numeric,(p_snapshot->>'grossAmount')::numeric,(p_snapshot->>'deductionAmount')::numeric,(p_snapshot->>'payableAmount')::numeric,p_snapshot,p_actor,p_actor,case when p_confirm then p_actor end,case when p_confirm then now() end)
 on conflict(contract_id,period_start,period_end) do update set expected_units=excluded.expected_units,present_units=excluded.present_units,absent_units=excluded.absent_units,gross_amount=excluded.gross_amount,deduction_amount=excluded.deduction_amount,payable_amount=excluded.payable_amount,attendance_snapshot=excluded.attendance_snapshot,updated_by=p_actor,reviewed_by=excluded.reviewed_by,reviewed_at=excluded.reviewed_at
 returning id into sid;
 if b.id is null then update public.vendor_service_contracts set next_period_start=p_next,updated_by=p_actor where id=c.id; end if;
 insert into public.vendor_lifecycle_events(company_id,contract_id,billing_cycle_id,event_type,actor_user_id,details) values(p_company,c.id,sid,case when p_confirm then 'statement_confirmed' else 'statement_calculated' end,p_actor,p_snapshot);
 return sid;
end $$;
revoke all on function public.vendor_save_statement(uuid,uuid,uuid,date,date,date,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.vendor_save_statement(uuid,uuid,uuid,date,date,date,jsonb,boolean,text) to service_role;

-- Shared lock prevents service changes racing invoice submission. Changes to a
-- submitted period require a finance correction, never a silent recalculation.
create or replace function public.vendor_guard_service_edit() returns trigger language plpgsql security invoker set search_path='' as $$
declare c public.vendor_service_contracts; service_day date;
begin
 select * into c from public.vendor_service_contracts where id=new.contract_id and company_id=new.company_id for update;
 if not found then raise exception 'Invalid contract company'; end if;
 if tg_table_name='vendor_adhoc_reviews' then
   select adhoc_deployment_date into service_day from public.payment_requests where id=new.request_id and company_id=new.company_id;
 else service_day:=new.work_date; end if;
 if service_day is null or service_day<c.start_date or service_day>coalesce(c.end_date,service_day) then raise exception 'Service date is outside the contract'; end if;
 if exists(select 1 from public.vendor_billing_cycles where contract_id=c.id and service_day between period_start and period_end and payment_request_id is not null) then raise exception 'This period is already with Finance. Resolve the payment before changing service evidence.'; end if;
 insert into public.vendor_lifecycle_events(company_id,contract_id,event_type,actor_user_id,details) values(new.company_id,c.id,tg_table_name||'_saved',case when tg_table_name='vendor_adhoc_reviews' then (to_jsonb(new)->>'reviewed_by')::uuid else (to_jsonb(new)->>'updated_by')::uuid end,jsonb_build_object('before',case when tg_op='UPDATE' then to_jsonb(old) else null end,'after',to_jsonb(new)));
 return new;
end $$;
create trigger vendor_adhoc_review_guard before insert or update on public.vendor_adhoc_reviews for each row execute function public.vendor_guard_service_edit();
create trigger vendor_service_units_guard before insert or update on public.vendor_service_units for each row execute function public.vendor_guard_service_edit();
revoke all on function public.vendor_guard_service_edit() from public,anon,authenticated;

-- Invoice insertion and cycle linkage happen in the SAME transaction as the
-- payment request. Replays and cross-period duplicate invoices fail atomically.
create or replace function public.vendor_payment_statement_guard() returns trigger language plpgsql security invoker set search_path='' as $$
declare b public.vendor_billing_cycles; c public.vendor_service_contracts; src jsonb; total numeric; tax numeric; withheld numeric;
begin
 if new.source_system is distinct from 'vendor_lifecycle' then return new; end if;
 select vc.* into c from public.vendor_service_contracts vc join public.vendor_billing_cycles bc on bc.contract_id=vc.id where bc.id=new.source_id and bc.company_id=new.company_id and vc.company_id=new.company_id for update of vc;
 select * into b from public.vendor_billing_cycles where id=new.source_id and company_id=new.company_id for update;
 if b.id is null or c.id is null then raise exception 'Vendor statement not found'; end if;
 if tg_op='UPDATE' and new.amount is distinct from old.amount then raise exception 'Correct the vendor invoice through its service statement; direct payment amount edits are not allowed'; end if;
 if tg_op='INSERT' or (tg_op='UPDATE' and new.processing_started_at is distinct from old.processing_started_at and new.processing_started_at is not null) then
   src:=public.vendor_statement_sources(new.company_id,c.id,b.period_start,b.period_end);
   if b.reviewed_at is null or b.attendance_snapshot->>'hash' is distinct from src->>'hash' or jsonb_array_length(coalesce(b.attendance_snapshot->'blockers','[]'::jsonb))>0 then raise exception 'Vendor statement needs current service and ad hoc clearance'; end if;
   if not exists(select 1 from public.payment_contacts pc where pc.company_id=new.company_id and pc.id=c.payment_contact_id and pc.verified_at is not null and pc.bank_account_no=coalesce(nullif(new.beneficiary_account_number,''),nullif(new.beneficiary_account_no,''),new.bank_account_no) and pc.ifsc=coalesce(nullif(new.beneficiary_ifsc,''),new.ifsc)) then raise exception 'Vendor beneficiary changed or is no longer verified'; end if;
 end if;
 if tg_op='INSERT' then
   if b.status<>'ready' or b.payment_request_id is not null then raise exception 'Vendor statement already submitted'; end if;
   total:=(new.details->>'invoice_total')::numeric; tax:=(new.details->>'tax_amount')::numeric; withheld:=(new.details->>'withholding_amount')::numeric;
   if total is null or tax is null or withheld is null or tax<0 or withheld<0 or withheld>total or abs(total-b.payable_amount-tax)>0.009 or abs(coalesce(new.amount,0)-(total-withheld))>0.009 or new.amount<=0 then raise exception 'Invoice does not match the reviewed service amount'; end if;
   if nullif(trim(new.details->>'invoice_number'),'') is null or nullif(new.details->>'invoice_sha256','') is null or new.supporting_document_path is null then raise exception 'Invoice number and document are required'; end if;
   if new.location_id is distinct from c.location_id or new.payment_head_id is distinct from c.payment_head_id then raise exception 'Payment does not match the vendor contract'; end if;
   if not exists(select 1 from public.payment_contacts pc where pc.company_id=new.company_id and pc.id=c.payment_contact_id and pc.verified_at is not null and pc.bank_account_no=new.bank_account_no and pc.ifsc=new.ifsc) then raise exception 'Verified contract beneficiary changed'; end if;
   insert into public.vendor_invoice_claims(company_id,vendor_id,financial_year,invoice_number,file_sha256,cycle_id)
   values(new.company_id,c.vendor_id,extract(year from b.period_start)::integer-case when extract(month from b.period_start)<4 then 1 else 0 end,upper(trim(new.details->>'invoice_number')),new.details->>'invoice_sha256',b.id);
 end if;
 return new;
end $$;

create or replace function public.vendor_reopen_cancelled_statement(p_company uuid,p_cycle uuid,p_actor uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare b public.vendor_billing_cycles; r public.payment_requests;
begin
 select * into b from public.vendor_billing_cycles where company_id=p_company and id=p_cycle for update;
 if b.payment_request_id is null then raise exception 'No submitted invoice to reopen'; end if;
 select * into r from public.payment_requests where company_id=p_company and id=b.payment_request_id for update;
 if lower(coalesce(r.status,'')) not in ('cancelled','rejected','returned') and upper(coalesce(r.approval_status,'')) not in ('CANCELLED','REJECTED','RETURNED') then raise exception 'Finance must cancel, reject or return the request before correction'; end if;
 if coalesce(r.bank_paid_amount,0)>0 or r.processing_started_at is not null then raise exception 'Bank processing has started. Finance must reconcile bank exposure before any replacement invoice'; end if;
 update public.payment_requests set source_system='vendor_lifecycle_void',source_id=null,source_record_id=null,details=coalesce(details,'{}'::jsonb)||jsonb_build_object('replaced_vendor_cycle_id',b.id,'voided_for_correction_by',p_actor) where id=r.id;
 delete from public.vendor_invoice_claims where company_id=p_company and cycle_id=b.id;
 update public.vendor_billing_cycles set status='ready',payment_request_id=null,reviewed_at=null,reviewed_by=null,invoice_number=null,invoice_storage_path=null,invoice_total=null,tax_amount=0,withholding_amount=0,updated_by=p_actor where id=b.id;
 insert into public.vendor_lifecycle_events(company_id,contract_id,billing_cycle_id,event_type,actor_user_id,details) values(p_company,b.contract_id,b.id,'cancelled_invoice_reopened',p_actor,jsonb_build_object('old_request_id',r.id));
end $$;
revoke all on function public.vendor_reopen_cancelled_statement(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.vendor_reopen_cancelled_statement(uuid,uuid,uuid) to service_role;
grant delete on public.vendor_invoice_claims to service_role;
create trigger vendor_payment_statement_guard before insert or update on public.payment_requests for each row execute function public.vendor_payment_statement_guard();
revoke all on function public.vendor_payment_statement_guard() from public,anon,authenticated;

create or replace function public.vendor_payment_statement_link() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.source_system is distinct from 'vendor_lifecycle' then return new; end if;
 if tg_op='INSERT' then
   update public.vendor_billing_cycles set payment_request_id=new.id,status='approval_pending',invoice_number=new.details->>'invoice_number',invoice_storage_path=new.supporting_document_path,invoice_total=(new.details->>'invoice_total')::numeric,tax_amount=(new.details->>'tax_amount')::numeric,withholding_amount=(new.details->>'withholding_amount')::numeric,updated_by=new.requested_by where id=new.source_id and company_id=new.company_id;
   insert into public.payment_documents(request_id,document_type,storage_bucket,storage_path,uploaded_by) values(new.id,'vendor_invoice','payment-request-documents',new.supporting_document_path,new.requested_by);
   insert into public.ops_cps_expense_periods(company_id,source,source_id,period_from,period_to,reason,updated_by)
   select new.company_id,'payment',new.id,b.period_start,b.period_end,'Vendor invoice service period',new.requested_by from public.vendor_billing_cycles b where b.id=new.source_id
   on conflict(company_id,source,source_id) do nothing;
 end if;
 update public.vendor_billing_cycles set status=case
   when lower(coalesce(new.status,'')) in ('rejected','cancelled','returned') then lower(new.status)
   when lower(coalesce(new.approval_status,'')) in ('rejected','cancelled','returned') then lower(new.approval_status)
   when coalesce(new.bank_paid_amount,0)>=coalesce(new.amount,0) and coalesce(new.amount,0)>0 then 'paid'
   when lower(coalesce(new.status,'')) in ('processed','paid') then 'paid'
   when new.processing_started_at is not null then 'processing'
   when upper(coalesce(new.approval_status,''))='FINAL_APPROVED' then 'approved'
   else 'approval_pending' end where id=new.source_id and company_id=new.company_id;
 return new;
end $$;
create trigger vendor_payment_statement_link after insert or update on public.payment_requests for each row execute function public.vendor_payment_statement_link();
revoke all on function public.vendor_payment_statement_link() from public,anon,authenticated;

create or replace function public.vendor_link_fleet_profile(p_company uuid,p_vehicle uuid,p_actor uuid,p_name text,p_mobile text,p_email text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v public.fleet_vehicles; sid uuid; vid uuid;
begin
 select * into v from public.fleet_vehicles where company_id=p_company and id=p_vehicle for update;
 if not found or not exists(select 1 from public.fleet_vehicle_sources s join public.designations d on d.id=s.designation_id where s.id=v.source_id and d.code='VNV') then raise exception 'Select a van vendor vehicle from Fleet'; end if;
 select id into sid from public.stations where company_id=p_company and station_code=v.station_code;
 if sid is null or length(trim(p_name))<2 or length(trim(p_mobile))<8 or p_email not like '%@%.%' then raise exception 'Complete the vendor and station details'; end if;
 vid:=v.vendor_id;
 if vid is null then
   insert into public.vendors(company_id,full_name,mobile,email,date_of_join,location_id,created_by,designation)
   values(p_company,trim(p_name),trim(p_mobile),lower(trim(p_email)),coalesce(v.deployment_date,(now() at time zone 'Asia/Kolkata')::date),sid,p_actor,'Van vendor') returning id into vid;
 else
   update public.vendors set full_name=trim(p_name),mobile=trim(p_mobile),email=lower(trim(p_email)),updated_at=now() where id=vid and company_id=p_company and deleted_at is null;
   if not found then raise exception 'Linked vendor is unavailable'; end if;
 end if;
 update public.fleet_vehicles set vendor_id=vid,vendor_name=trim(p_name),vendor_contact_number=trim(p_mobile) where id=v.id;
 insert into public.vendor_lifecycle_events(company_id,vendor_id,event_type,actor_user_id,details) values(p_company,vid,'fleet_vendor_details_saved',p_actor,jsonb_build_object('vehicle_id',v.id,'station',v.station_code));
 return vid;
end $$;
revoke all on function public.vendor_link_fleet_profile(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.vendor_link_fleet_profile(uuid,uuid,uuid,text,text,text) to service_role;

create or replace function public.vendor_contract_scope_guard() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.vendors where id=new.vendor_id and company_id=new.company_id and deleted_at is null for update;
 if not found then raise exception 'Invalid vendor company'; end if;
 if tg_op='UPDATE' and exists(select 1 from public.vendor_billing_cycles where contract_id=old.id)
 and (new.vendor_id,new.location_id,new.fleet_vehicle_id,new.rate_type,new.rate_amount,new.attendance_source,new.terms,new.start_date,new.end_date,new.payment_contact_id,new.payment_head_id,new.payout_frequency_months)
 is distinct from (old.vendor_id,old.location_id,old.fleet_vehicle_id,old.rate_type,old.rate_amount,old.attendance_source,old.terms,old.start_date,old.end_date,old.payment_contact_id,old.payment_head_id,old.payout_frequency_months)
 then raise exception 'A billed contract cannot be rewritten. Use a dated replacement agreement after Finance resolves open periods.'; end if;
 if not exists(select 1 from public.stations where id=new.location_id and company_id=new.company_id)
 or not exists(select 1 from public.vendor_service_categories where id=new.category_id and company_id=new.company_id)
 or not exists(select 1 from public.payment_contacts where id=new.payment_contact_id and company_id=new.company_id and verified_at is not null)
 or not exists(select 1 from public.payment_heads where id=new.payment_head_id and company_id=new.company_id and is_active) then raise exception 'Invalid contract scope or unverified beneficiary'; end if;
 if new.fleet_vehicle_id is not null then
   perform 1 from public.fleet_vehicles v join public.stations s on s.id=new.location_id
   join public.fleet_vehicle_sources f on f.id=v.source_id join public.designations d on d.id=f.designation_id
   where v.id=new.fleet_vehicle_id and v.company_id=new.company_id and v.vendor_id=new.vendor_id and v.station_code=s.station_code and d.code='VNV' for update of v;
   if not found then raise exception 'Van vendor, vehicle and station must match Fleet'; end if;
 end if;
 if new.status='active' and exists(select 1 from public.vendor_service_contracts c where c.company_id=new.company_id and c.id<>new.id and c.status='active'
 and (c.fleet_vehicle_id=new.fleet_vehicle_id or (new.fleet_vehicle_id is null and c.vendor_id=new.vendor_id and c.location_id=new.location_id and c.category_id=new.category_id))
 and daterange(c.start_date,coalesce(c.end_date,'infinity'::date),'[]') && daterange(new.start_date,coalesce(new.end_date,'infinity'::date),'[]')) then raise exception 'An overlapping service contract already exists'; end if;
 return new;
end $$;
create trigger vendor_contract_scope_guard before insert or update on public.vendor_service_contracts for each row execute function public.vendor_contract_scope_guard();
revoke all on function public.vendor_contract_scope_guard() from public,anon,authenticated;

create or replace function public.vendor_approved_service_cycles(p_company uuid)
returns setof public.vendor_billing_cycles language sql stable security invoker set search_path='' as $$
 select b.* from public.vendor_billing_cycles b join public.payment_requests r on r.id=b.payment_request_id and r.company_id=b.company_id
 where b.company_id=p_company and r.source_system='vendor_lifecycle'
 and upper(coalesce(r.status,'')) not in ('REJECTED','RETURNED','CANCELLED') and upper(coalesce(r.approval_status,'')) not in ('REJECTED','RETURNED','CANCELLED')
 and (upper(coalesce(r.status,'')) in ('FINAL_APPROVED','PROCESSING','PROCESSED','PAID','OWNER_APPROVED') or upper(coalesce(r.approval_status,'')) in ('FINAL_APPROVED','PROCESSING','PROCESSED','PAID')
 or (upper(coalesce(r.status,'')) in ('APPROVED','RE_APPROVED') and r.current_approver_user_id is null and r.current_approver_role_id is null and coalesce(cardinality(r.current_approver_role_ids),0)=0))
$$;
revoke all on function public.vendor_approved_service_cycles(uuid) from public,anon,authenticated;
grant execute on function public.vendor_approved_service_cycles(uuid) to service_role;

create or replace function public.vendor_service_cost_daily(p_company uuid,p_from date,p_through date,p_stations text[])
returns table(station_code text,work_date date,head text,sub_head text,source text,amount numeric)
language sql stable security invoker set search_path='' as $$
 with daily as (
 select b.id,s.station_code,(d->>'day')::date work_date,case when c.fleet_vehicle_id is null then 'Other' else 'Van' end head,
 case when line->>'service'='housekeeping' then 'Housekeeping' else cat.name end sub_head,
 line->>'service' service,(line->>'amount')::numeric total,
 case when line->>'service'='housekeeping' then coalesce((d->>'secondaryUnits')::numeric,0) else (d->>'units')::numeric end units
 from public.vendor_approved_service_cycles(p_company) b
 join public.vendor_service_contracts c on c.id=b.contract_id and c.company_id=p_company
 join public.stations s on s.id=c.location_id and s.company_id=p_company
 join public.vendor_service_categories cat on cat.id=c.category_id
 cross join lateral jsonb_array_elements(b.attendance_snapshot->'daily') d
 cross join lateral jsonb_array_elements(b.attendance_snapshot->'lines') line
 where b.period_start<=p_through and b.period_end>=p_from and (p_stations is null or s.station_code=any(p_stations))
 ), weighted as (
 select *,sum(units) over(partition by id,service order by work_date rows unbounded preceding) running_units,sum(units) over(partition by id,service) total_units from daily
 ) select station_code,work_date,head,sub_head,'Vendor service invoices'::text,
 round(total*running_units/nullif(total_units,0),2)-round(total*(running_units-units)/nullif(total_units,0),2)
 from weighted where work_date between p_from and p_through and total_units>0;
$$;
revoke all on function public.vendor_service_cost_daily(uuid,date,date,text[]) from public,anon,authenticated;
grant execute on function public.vendor_service_cost_daily(uuid,date,date,text[]) to service_role;

-- Preserve the current shared CPS implementations; patch only their vendor
-- source boundary. Abort rather than replace an unexpected production shape.
do $$
declare def text; patched text; fn text;
begin
 foreach fn in array array['ops_cps_base_v2','ops_cps_live_snapshot'] loop
   select pg_get_functiondef(oid) into def from pg_proc where proname=fn and pronamespace='public'::regnamespace;
   if def is null then continue; end if; -- isolated migration-test fixture
   if position('Vendor service invoices' in def)>0 then continue; end if;
   if fn='ops_cps_base_v2' then
     patched:=replace(def,'select p.station_code,r.work_date,r.request_no,','select r.source_system,p.station_code,r.work_date,r.request_no,');
     patched:=replace(patched,'from approved_requests where station_code=any(p_stations)','from approved_requests where source_system is distinct from ''vendor_lifecycle'' and station_code=any(p_stations)');
     patched:=replace(patched,'  ), period_expenses as materialized (',E'    union all select station_code,work_date,head,sub_head,source,amount from public.vendor_service_cost_daily(p_company,p_from,p_through,p_stations) -- Vendor service invoices\n  ), period_expenses as materialized (');
   else
     patched:=replace(def,'h.name sub_head,coalesce(r.amount_approved','r.source_system,h.name sub_head,coalesce(r.amount_approved');
     patched:=replace(patched,'from approved_adhoc group by','from approved_adhoc where source_system is distinct from ''vendor_lifecycle'' group by');
     patched:=replace(patched,'    union all select station_code,work_date,head,sub_head,''Approved Adhoc requests''',E'    union all select station_code,work_date,head,sub_head,source,amount from public.vendor_service_cost_daily(p_company,p_from,p_through,p_stations) -- Vendor service invoices\n    union all select station_code,work_date,head,sub_head,''Approved Adhoc requests''');
   end if;
   if position('Vendor service invoices' in patched)=0 or position('source_system is distinct from ''vendor_lifecycle''' in patched)=0 then raise exception 'Unexpected CPS function shape: %',fn; end if;
   execute patched;
 end loop;
 select pg_get_functiondef(oid) into def from pg_proc where proname='ops_cps_period_expenses' and pronamespace='public'::regnamespace;
 if def is not null and position('source_system is distinct from ''vendor_lifecycle''' in def)=0 then
   patched:=replace(def,'select r.id,r.work_date,','select r.source_system,r.id,r.work_date,');
   patched:=replace(patched,'from approved a where a.station_code=any(p_stations)','from approved a where a.source_system is distinct from ''vendor_lifecycle'' and a.station_code=any(p_stations)');
   if position('a.source_system is distinct from ''vendor_lifecycle''' in patched)=0 then raise exception 'Unexpected CPS period expense function shape'; end if;
   execute patched;
 end if;
 select pg_get_functiondef(oid) into def from pg_proc where proname='fleet_vehicle_rent_daily' and pronamespace='public'::regnamespace;
 if def is not null and position('vendor_approved_service_cycles' in def)=0 then
   patched:=replace(def,'where p.company_id=p_company and (p_stations',E'where not exists(select 1 from public.vendor_approved_service_cycles(p_company) vb join public.vendor_service_contracts vc on vc.id=vb.contract_id where vc.fleet_vehicle_id=v.id and d::date between vb.period_start and vb.period_end)\n and p.company_id=p_company and (p_stations');
   if position('vendor_approved_service_cycles' in patched)=0 then raise exception 'Unexpected Fleet rent function shape'; end if;
   execute patched;
 end if;
end $$;

-- Validate shared report query plans inside the migration transaction so an
-- incompatible upstream function causes rollback before any consumer sees it.
do $$
declare cid uuid;
begin
 select id into cid from public.companies limit 1;
 if cid is null then return; end if;
 if to_regprocedure('public.ops_cps_base_v2(uuid,date,date,text[])') is not null then
   perform public.ops_cps_base_v2(cid,'2026-11-01','2026-11-01',array[]::text[]);
   perform public.ops_cps_live_snapshot(cid,'2026-11-01','2026-11-01',array[]::text[]);
   perform public.ops_cps_period_expenses(cid,'2026-11-01','2026-11-01',array[]::text[]);
 end if;
end $$;
