begin;

-- Payment of the fine and recovery from staff are independent ledgers.
alter table public.fleet_challans
 add column if not exists incident_station_code text,
 add column if not exists incident_location_source text not null default 'unavailable',
 add column if not exists recovery_station_codes text[] not null default '{}',
 add column if not exists payment_status text not null default 'unpaid'
   check(payment_status in ('unpaid','company_paid','external_paid')),
 add column if not exists payment_details jsonb not null default '{}';

create or replace function public.fleet_challan_incident_context_v1()
returns trigger language plpgsql set search_path=public as $$
declare hist text; origin text;
begin
 -- History uses exclusive effective_to, so a transfer day belongs to the new station.
 select p.station_code,'placement_history' into hist,origin
 from fleet_vehicle_cost_placements p
 where p.company_id=new.company_id and p.vehicle_id=new.vehicle_id
   and p.effective_from<=new.offense_date and (p.effective_to is null or p.effective_to>new.offense_date)
 order by p.effective_from desc,p.recorded_at desc limit 1;
 if hist is null then
  select p.station_code,'mapping_history' into hist,origin from fleet_da_mapping_periods p
  where p.company_id=new.company_id and p.vehicle_id=new.vehicle_id
    and p.effective_from<=new.offense_date and (p.effective_to is null or p.effective_to>new.offense_date)
  order by p.effective_from desc limit 1;
 end if;
 if hist is null then
  select a.station_code,'day_assignment' into hist,origin from fleet_day_assignments a
  where a.company_id=new.company_id and a.vehicle_id=new.vehicle_id and a.work_date=new.offense_date and a.is_active
  order by a.updated_at desc limit 1;
 end if;
 new.incident_station_code:=hist;
 new.incident_location_source:=coalesce(origin,'unavailable');
 if hist is not null then new.station_code:=hist;
 elsif tg_op='UPDATE' and new.vehicle_id=old.vehicle_id and new.offense_date is not distinct from old.offense_date then
  -- A later portal refresh must not move an old fine with today's vehicle master.
  new.station_code:=old.station_code;
 end if;
 if cardinality(new.recovery_station_codes)=0 then new.recovery_station_codes:=array[new.station_code]; end if;
 return new;
end $$;
drop trigger if exists fleet_challan_incident_context on public.fleet_challans;
create trigger fleet_challan_incident_context before insert or update of vehicle_id,offense_date,station_code
on public.fleet_challans for each row execute function public.fleet_challan_incident_context_v1();

-- Populate context only. Do not infer paid from disposed, or alter any deduction.
update public.fleet_challans set station_code=station_code where cardinality(recovery_station_codes)=0;
create index if not exists fleet_challan_recovery_stations_gin on public.fleet_challans using gin(recovery_station_codes);

create or replace function public.fleet_challan_context_v1(p_company uuid,p_ids uuid[] default null)
returns table(challan_id uuid,context jsonb) language sql stable set search_path=public as $$
 select c.id,jsonb_build_object(
  'incidentDate',c.offense_date,'incidentStation',c.incident_station_code,
  'locationSource',c.incident_location_source,'recoveryStations',c.recovery_station_codes,
  'paymentStatus',c.payment_status,'paymentDetails',c.payment_details,
  'mappedAssociates',coalesce(da.people,'[]'::jsonb),
  'recovered',least(c.amount,coalesce(a.recovered,0)+case when k.bank_deposit->>'approval_status'='approved'
    then coalesce(nullif(k.bank_deposit->>'received_amount','')::numeric,0) else 0 end),
  'inPayroll',coalesce(a.in_payroll,0),'assigned',coalesce(a.assigned,0),
  'recoveryStatus',case when k.id is null then 'awaiting_approval'
   when k.status in ('closed','cancelled') then k.status
   when coalesce(a.recovered,0)+case when k.bank_deposit->>'approval_status'='approved' then coalesce(nullif(k.bank_deposit->>'received_amount','')::numeric,0) else 0 end>=c.amount and c.amount>0 then 'recovered'
   when coalesce(a.recovered,0)>0 or k.bank_deposit->>'approval_status'='approved' then 'partial'
   when k.status='bank_pending' then 'bank_pending'
   when coalesce(a.in_payroll,0)>0 then 'recovering'
   when coalesce(a.assigned,0)>0 then 'assigned' else 'open' end)
 from fleet_challans c
 left join fleet_challan_recovery_cases k on k.company_id=c.company_id and k.challan_id=c.id
 left join lateral (
  select jsonb_agg(jsonb_build_object('name',d.name,'providerId',d.provider_employee_id,'station',d.station_code,'source',d.origin)) people
  from (
   select a.name,a.provider_employee_id,a.station_code,'day_assignment'::text origin
   from fleet_day_assignments a where a.company_id=c.company_id and a.vehicle_id=c.vehicle_id and a.work_date=c.offense_date and a.is_active
   union all
   select h.name,h.provider_employee_id,h.station_code,'dated_default' from fleet_da_default_periods h
   where h.company_id=c.company_id and h.vehicle_id=c.vehicle_id and h.effective_from<=c.offense_date
    and (h.effective_to is null or h.effective_to>c.offense_date)
    and not exists(select 1 from fleet_day_assignments d where d.company_id=c.company_id and d.vehicle_id=c.vehicle_id and d.work_date=c.offense_date and d.is_active)
  ) d
 ) da on true
 left join lateral (
  select sum(x.amount) assigned,
   sum(x.amount) filter(where x.final_in is not null or x.status in ('deducted','recovered','settled')) recovered,
   sum(x.amount) filter(where x.final_in is null and x.any_in is not null and x.status not in ('deducted','recovered','settled')) in_payroll
  from (
   select a.amount,a.status,nl_recovery_line_applied(p_company,q.key,null,null,true) final_in,
    nl_recovery_line_applied(p_company,q.key) any_in
   from fleet_challan_recovery_allocations a
   cross join lateral(select nl_recovery_key(k.month,'challan:'||c.challan_number,a.person_ref)||case when a.installment_count>1 then '|'||a.installment_no else '' end key) q
   where a.company_id=c.company_id and a.case_id=k.id and a.status not in ('cancelled','waived')
  ) x
 ) a on true
 where c.company_id=p_company and (p_ids is null or c.id=any(p_ids));
$$;

create or replace view public.fleet_challan_recovery_scope with(security_invoker=true) as
 select k.*,c.recovery_station_codes,c.incident_station_code,c.offense_date,c.drive_file_id,c.drive_mime_type,
 c.payment_status from fleet_challan_recovery_cases k join fleet_challans c on c.company_id=k.company_id and c.id=k.challan_id;
revoke all on public.fleet_challan_recovery_scope from public,anon,authenticated;
grant select on public.fleet_challan_recovery_scope to service_role;

create or replace function public.fleet_challan_record_payment_v1(
 p_company uuid,p_challan uuid,p_user uuid,p_name text,p_status text,p_date date,p_reference text,p_note text,p_expected timestamptz
) returns public.fleet_challans language plpgsql set search_path=public as $$
declare c fleet_challans; saved fleet_challans;
begin
 select * into c from fleet_challans where company_id=p_company and id=p_challan for update;
 if not found then raise exception 'Challan not found.'; end if;
 if c.updated_at is distinct from p_expected then raise exception 'This challan changed. Reload before saving.'; end if;
 if p_status not in ('company_paid','external_paid') then raise exception 'Select who paid the challan.'; end if;
 if c.payment_status<>'unpaid' then raise exception 'Payment is already recorded. Its audit must be retained.'; end if;
 if p_date is null or p_date>(now() at time zone 'Asia/Kolkata')::date or nullif(btrim(p_reference),'') is null or length(p_reference)>200 then
  raise exception 'Enter the payment date and receipt or transaction reference.';
 end if;
 if c.amount<=0 or c.status='cancelled' then raise exception 'A cancelled or zero-value challan cannot be marked paid.'; end if;
 update fleet_challans set payment_status=p_status,payment_details=jsonb_build_object(
  'date',p_date,'reference',btrim(p_reference),'amount',c.amount,'note',left(p_note,2000),'by',p_name,'at',now()),updated_at=now()
 where id=c.id returning * into saved;
 insert into fleet_challan_events(company_id,challan_id,action,actor_id,actor_name,note,metadata)
 values(p_company,c.id,'payment_recorded',p_user,p_name,p_note,jsonb_build_object('before',c.payment_details,'after',saved.payment_details,'payment_status',p_status));
 return saved;
end $$;

create or replace function public.fleet_challan_recovery_locations_v1(
 p_company uuid,p_challan uuid,p_user uuid,p_name text,p_stations text[],p_note text,p_expected timestamptz
) returns public.fleet_challans language plpgsql set search_path=public as $$
declare c fleet_challans; saved fleet_challans; codes text[];
begin
 perform public.lock_workforce_payment_allocation_company(p_company);
 select * into c from fleet_challans where company_id=p_company and id=p_challan for update;
 if not found then raise exception 'Challan not found.'; end if;
 if c.updated_at is distinct from p_expected then raise exception 'This challan changed. Reload before saving.'; end if;
 select array_agg(distinct upper(btrim(x))) into codes from unnest(p_stations)x where nullif(btrim(x),'') is not null;
 if coalesce(cardinality(codes),0)=0 or cardinality(codes)>20 then raise exception 'Choose between one and twenty recovery locations.'; end if;
 if exists(select 1 from unnest(codes)x where not exists(select 1 from stations s where s.company_id=p_company and upper(s.station_code)=x)) then
  raise exception 'A recovery location is outside this company.';
 end if;
 if nullif(btrim(p_note),'') is null then raise exception 'Enter a reason for changing recovery locations.'; end if;
 update fleet_challans set recovery_station_codes=codes,updated_at=now() where id=c.id returning * into saved;
 insert into fleet_challan_events(company_id,challan_id,action,actor_id,actor_name,note,metadata)
 values(p_company,c.id,'recovery_locations',p_user,p_name,left(p_note,2000),jsonb_build_object('before',c.recovery_station_codes,'after',codes,'incident_station',c.incident_station_code));
 return saved;
end $$;

revoke all on function public.fleet_challan_context_v1(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.fleet_challan_context_v1(uuid,uuid[]) to service_role;
revoke all on function public.fleet_challan_record_payment_v1(uuid,uuid,uuid,text,text,date,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.fleet_challan_record_payment_v1(uuid,uuid,uuid,text,text,date,text,text,timestamptz) to service_role;
revoke all on function public.fleet_challan_recovery_locations_v1(uuid,uuid,uuid,text,text[],text,timestamptz) from public,anon,authenticated;
grant execute on function public.fleet_challan_recovery_locations_v1(uuid,uuid,uuid,text,text[],text,timestamptz) to service_role;

create or replace function public.fleet_challan_allocation_open_v1(p_company uuid,p_ref text,p_month text,p_key text)
returns void language plpgsql set search_path=public as $$
declare w record;
begin
 if nl_recovery_line_applied(p_company,p_key) is not null then raise exception 'This recovery is already in payroll. Posted deductions cannot be reassigned.'; end if;
 select * into w from loss_recovery_payroll_windows(p_company,array[p_ref]) x where x.employee_ref=p_ref and x.salary_month=p_month limit 1;
 if not found then raise exception 'No eligible payroll is available for % in %.',p_ref,p_month; end if;
 if w.processing or (p_ref like 'workforce:%' and exists(
  select 1 from workforce_payout_payment_items b where b.company_id=p_company and 'workforce:'||b.workforce_id=p_ref and b.status='processing'
  and b.period_start<(to_date(p_month,'YYYY-MM')+interval '1 month')::date and b.period_end>=to_date(p_month,'YYYY-MM'))) then
  raise exception 'Payment is processing for %. Recovery cannot change while this month is locked.',p_month;
 end if;
 if not w.payroll_open then raise exception 'Payroll for % is closed or has no unpaid balance.',p_month; end if;
end $$;
revoke all on function public.fleet_challan_allocation_open_v1(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.fleet_challan_allocation_open_v1(uuid,text,text,text) to service_role;

CREATE OR REPLACE FUNCTION public.fleet_challan_recovery_assign_v1(p_company uuid, p_case uuid, p_user uuid, p_name text, p_split_mode text, p_allocations jsonb, p_remarks text DEFAULT NULL::text)
 RETURNS fleet_challan_recovery_cases
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  k public.fleet_challan_recovery_cases;
  saved public.fleet_challan_recovery_cases;
  v_name text := coalesce(nullif(btrim(p_name),''),'Fleet user');
  v_a jsonb;
  v_total numeric := 0;
  v_count int := 0;
  v_allowed text[];
  v_before jsonb;
  v_mode text := lower(coalesce(nullif(btrim(p_split_mode),''),'custom'));
begin
  perform public.lock_workforce_payment_allocation_company(p_company);
  select * into k from public.fleet_challan_recovery_cases where company_id = p_company and id = p_case for update;
  if not found then raise exception 'Challan recovery case was not found.'; end if;
  if k.status in ('recovered','closed','cancelled','bank_pending') then
    raise exception 'This recovery case is %, so it cannot be reassigned.', k.status;
  end if;
  if v_mode not in ('equal','custom') then raise exception 'Split mode must be equal or custom.'; end if;
  if jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) = 0 then
    raise exception 'Add at least one associate to recover from.';
  end if;

  select array_agg(distinct p.ref) into v_allowed
  from fleet_challans c join stations s on s.company_id=c.company_id and s.station_code=any(c.recovery_station_codes)
  cross join lateral loss_recovery_people_with_locations(p_company,s.id) p
  where c.company_id=p_company and c.id=k.challan_id;
  select coalesce(jsonb_agg(to_jsonb(a)),'[]'::jsonb) into v_before from fleet_challan_recovery_allocations a where a.company_id=p_company and a.case_id=p_case;
  -- Validate every allocation and total.
  for v_a in select value from jsonb_array_elements(p_allocations) loop
    if nullif(btrim(v_a->>'ref'),'') is null then raise exception 'Each allocation needs an associate ref.'; end if;
    if split_part(v_a->>'ref',':',1) not in ('employee','contractor','workforce') then
      raise exception 'Unsupported associate ref %.', v_a->>'ref';
    end if;
    if nullif(btrim(v_a->>'salary_month'),'') is null or (v_a->>'salary_month') !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      raise exception 'Each allocation needs a valid salary month (YYYY-MM).';
    end if;
    if coalesce((v_a->>'amount')::numeric,0) <= 0 then raise exception 'Each allocation amount must be greater than zero.'; end if;
    perform public.fleet_challan_allocation_open_v1(p_company,v_a->>'ref',v_a->>'salary_month',
      nl_recovery_key(k.month,'challan:'||k.challan_number,v_a->>'ref')||case when coalesce((v_a->>'installment_count')::int,1)>1 then '|'||coalesce(v_a->>'installment_no','1') else '' end);
    if not coalesce((v_a->>'ref')=any(v_allowed),false) then raise exception 'Associate is outside the recovery locations.'; end if;
    v_total := v_total + round((v_a->>'amount')::numeric,2);
    v_count := v_count + 1;
  end loop;

  if round(v_total,2) > round(k.amount,2) then
    raise exception 'Split total (%) exceeds the challan amount (%).', v_total, k.amount;
  end if;

  -- Existing instructions must be editable as well as the proposed replacements.
  for v_a in select to_jsonb(a) from fleet_challan_recovery_allocations a where a.company_id=p_company and a.case_id=p_case and a.status not in ('cancelled','waived') loop
    perform public.fleet_challan_allocation_open_v1(p_company,v_a->>'person_ref',v_a->>'salary_month',
      nl_recovery_key(k.month,'challan:'||k.challan_number,v_a->>'person_ref')||case when (v_a->>'installment_count')::int>1 then '|'||(v_a->>'installment_no') else '' end);
  end loop;
  -- Replace only instructions which have not entered payroll or payment.
  delete from public.fleet_challan_recovery_allocations where company_id = p_company and case_id = p_case;
  insert into public.fleet_challan_recovery_allocations(
    company_id, case_id, person_ref, person_name, utr, split_mode, amount, salary_month,
    installment_no, installment_count, status, remarks, updated_by, updated_by_name
  )
  select
    p_company, p_case, ja->>'ref', coalesce(ja->>'name',''), coalesce(ja->>'utr',''), v_mode,
    round((ja->>'amount')::numeric,2), ja->>'salary_month',
    coalesce((ja->>'installment_no')::int,1), coalesce((ja->>'installment_count')::int,1),
    'planned', coalesce(ja->>'remarks',''), p_user, v_name
  from jsonb_array_elements(p_allocations) ja;

  update public.fleet_challan_recovery_cases set
    status = 'assigned',
    updated_at = now()
  where id = p_case
  returning * into saved;

  perform public.nl_recovery_bump_payout_months(p_company,array(select distinct x->>'salary_month' from jsonb_array_elements(p_allocations||v_before)x));

  insert into public.fleet_challan_recovery_events(company_id, case_id, action, before_value, after_value, actor_id, actor_name)
  values (p_company, p_case, 'assign',
    jsonb_build_object('status', k.status,'allocations',v_before),
    jsonb_build_object('split_mode', v_mode, 'count', v_count, 'total', v_total, 'remarks', p_remarks,'allocations',p_allocations),
    p_user, v_name);

  return saved;
end;
$function$;

CREATE OR REPLACE FUNCTION public.fleet_challan_open_recovery_v1(p_company uuid, p_challan uuid, p_user uuid, p_name text, p_note text DEFAULT NULL::text)
 RETURNS fleet_challans
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  c public.fleet_challans;
  saved public.fleet_challans;
  v_month text;
  v_key text;
  v_case_id uuid;
  v_name text := coalesce(nullif(btrim(p_name),''),'Fleet user');
  note text := nullif(btrim(coalesce(p_note,'')),'');
begin
  select * into c from public.fleet_challans where company_id = p_company and id = p_challan for update;
  if not found then raise exception 'Challan was not found.'; end if;
  if c.amount <= 0 then raise exception 'Challan amount must be greater than zero before recovery.'; end if;
  if c.status in ('cancelled','disposed','paid_external','recovered') then
    raise exception 'This challan is %, so recovery cannot be opened.', c.status;
  end if;

  select id into v_case_id from fleet_challan_recovery_cases where company_id=p_company and challan_id=c.id;
  if v_case_id is not null then
    -- Refresh is idempotent: a later import must never rewrite recovery keys or amounts.
    if exists(select 1 from fleet_challan_recovery_cases k where k.id=v_case_id and k.amount<>c.amount) then
      raise exception 'The fine amount has changed. Reconcile the existing recovery before refreshing.';
    end if;
    return c;
  end if;
  v_month := to_char(coalesce(c.offense_date, (timezone('Asia/Kolkata', now()))::date), 'YYYY-MM');
  v_key := 'challan:' || c.challan_number;

  insert into public.fleet_challan_recovery_cases(
    company_id, challan_id, challan_number, vehicle_no, station_code, month, amount,
    status, offense_description, evidence_url, issuing_authority, approved_by, approved_by_name
  ) values (
    p_company, c.id, c.challan_number, c.vehicle_no, c.station_code, v_month, c.amount,
    'open', coalesce(nullif(c.offense_description,''),'Traffic challan'),
    coalesce(c.drive_view_url, c.evidence_url, ''), c.issuing_authority, p_user, v_name
  )
  on conflict (company_id, challan_id) do update
    set amount = excluded.amount,
        month = excluded.month,
        station_code = excluded.station_code,
        offense_description = excluded.offense_description,
        evidence_url = excluded.evidence_url,
        issuing_authority = excluded.issuing_authority,
        updated_at = now()
  returning id into v_case_id;

  update public.fleet_challans set
    status = case when status in ('recovering','recovered') then status else 'approved_for_recovery' end,
    recovery_month = v_month,
    recovery_case_key = v_key,
    reviewed_by = p_user,
    reviewed_at = now(),
    responsible_note = case when note is null then responsible_note else note end,
    updated_at = now()
  where id = c.id
  returning * into saved;

  insert into public.fleet_challan_recovery_events(company_id, case_id, action, after_value, actor_id, actor_name)
  values (p_company, v_case_id, 'open_recovery',
    jsonb_build_object('month', v_month, 'amount', c.amount, 'challan', c.challan_number, 'note', note),
    p_user, v_name);

  insert into public.fleet_challan_events(company_id, challan_id, action, from_status, to_status, actor_id, actor_name, note, metadata)
  values (
    p_company, c.id, 'open_recovery', c.status, saved.status, p_user, v_name, note,
    jsonb_build_object('recovery_month', v_month, 'recovery_case_key', v_key, 'ledger', 'fleet_challan')
  );
  return saved;
end;
$function$;

create or replace function public.fleet_challan_recovery_bank_deposit_v1(
  p_company uuid, p_case uuid, p_user uuid, p_name text, p_details jsonb, p_remarks text default null
) returns public.fleet_challan_recovery_cases
language plpgsql
security invoker
set search_path = public
as $$
declare
  k public.fleet_challan_recovery_cases;
  prior record;
  saved public.fleet_challan_recovery_cases;
  v_name text := coalesce(nullif(btrim(p_name), ''), 'Fleet user');
  attachment jsonb;
  attachment_id text;
  attachment_count int := 0;
begin
  perform public.lock_workforce_payment_allocation_company(p_company);
  select * into k from public.fleet_challan_recovery_cases where company_id = p_company and id = p_case for update;
  if not found then raise exception 'Challan recovery case was not found.'; end if;
  if k.status in ('recovered', 'closed', 'cancelled') then
    raise exception 'This recovery case is %, so a bank deposit cannot be submitted.', k.status;
  end if;
  if coalesce(p_details->>'received_amount', '') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
    raise exception 'Enter the full deposited amount.';
  end if;
  if round((p_details->>'received_amount')::numeric, 2) <> round(k.amount, 2) then
    raise exception 'Full recovery must equal the challan amount. Partial collections remain outstanding.';
  end if;
  if length(trim(coalesce(p_details->>'receipt_reference', ''))) < 5
     or coalesce(p_details->>'received_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Transaction number and received date are required.';
  end if;
  if (p_details->>'received_date')::date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Received date cannot be in the future.';
  end if;
  if jsonb_typeof(coalesce(p_details->'attachments', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_details->'attachments', '[]'::jsonb)) < 1 then
    raise exception 'Attach a screenshot or proof of the bank deposit for SLP verification.';
  end if;
  for attachment in select value from jsonb_array_elements(coalesce(p_details->'attachments', '[]'::jsonb))
  loop
    attachment_id := nullif(btrim(coalesce(attachment->>'id', '')), '');
    if attachment_id is null or attachment_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Attach a screenshot or proof of the bank deposit for SLP verification.';
    end if;
    select count(*) into attachment_count
      from public.fleet_challan_recovery_attachments f
     where f.company_id = p_company and f.case_id = p_case and f.id = attachment_id::uuid;
    if attachment_count < 1 then
      raise exception 'Upload the bank deposit screenshot again before saving.';
    end if;
  end loop;

  for prior in select * from fleet_challan_recovery_allocations where company_id=p_company and case_id=p_case and status not in ('cancelled','waived') loop
    perform public.fleet_challan_allocation_open_v1(p_company,prior.person_ref,prior.salary_month,
      nl_recovery_key(k.month,'challan:'||k.challan_number,prior.person_ref)||case when prior.installment_count>1 then '|'||prior.installment_no else '' end);
  end loop;
  -- Bank deposit replaces only editable planned payroll recovery for this challan.
  update public.fleet_challan_recovery_allocations
     set status = 'cancelled', updated_by = p_user, updated_by_name = v_name, updated_at = now()
   where company_id = p_company and case_id = p_case and status not in ('cancelled', 'waived', 'deducted', 'recovered');

  if exists (
    select 1 from public.fleet_challan_recovery_allocations
     where company_id = p_company and case_id = p_case and status in ('deducted', 'recovered')
  ) then
    raise exception 'Payroll has already deducted part of this challan. Bank deposit cannot replace deducted lines.';
  end if;

  update public.fleet_challan_recovery_cases set
    status = 'bank_pending',
    bank_deposit = jsonb_build_object(
      'received_amount', round((p_details->>'received_amount')::numeric, 2),
      'receipt_reference', btrim(p_details->>'receipt_reference'),
      'received_date', p_details->>'received_date',
      'attachments', coalesce(p_details->'attachments', '[]'::jsonb),
      'remarks', nullif(btrim(coalesce(p_remarks, '')), ''),
      'approval_status', 'proposed',
      'proposed_by', p_user,
      'proposed_by_name', v_name,
      'proposed_at', to_jsonb(now())
    ),
    updated_at = now()
  where id = p_case
  returning * into saved;

  insert into public.fleet_challan_recovery_events(company_id, case_id, action, before_value, after_value, actor_id, actor_name)
  values (
    p_company, p_case, 'bank_deposit_propose',
    jsonb_build_object('status', k.status, 'bank_deposit', k.bank_deposit),
    jsonb_build_object('status', saved.status, 'bank_deposit', saved.bank_deposit),
    p_user, v_name
  );
  return saved;
end;
$$;


commit;
