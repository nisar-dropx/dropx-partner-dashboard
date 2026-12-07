-- Partial People salary files. Financial approvals and immutable bank history remain authoritative.
-- Replacing existing functions retains their service-only ACLs; no historical rows are changed.
CREATE OR REPLACE FUNCTION public.people_finance_payment_preview(p_company uuid, p_run uuid, p_station uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare payload jsonb; person jsonb; people jsonb:='[]'; issues jsonb:='[]'; r public.people_finance_requests;
 paid numeric; processing integer; hold numeric; inside boolean; full_hold boolean; balance numeric; payable numeric;
 account text; ifsc text; blocked text; run_approved boolean;
begin
 payload:=public.payment_release_payroll_snapshot(p_company,p_run,p_station);
 select * into r from public.people_finance_requests where company_id=p_company and run_id=p_run and station_id=p_station;
 select exists(select 1 from public.hr_payroll_station_releases where company_id=p_company and run_id=p_run and location_id=p_station)
 or exists(select 1 from public.hr_payroll_runs where company_id=p_company and id=p_run and status in ('approved','locked')
   and not coalesce(station_payments_explicit,false) and not exists(select 1 from public.hr_payroll_station_releases where company_id=p_company and run_id=p_run)) into run_approved;
 for person in select value from jsonb_array_elements(payload) loop
  select coalesce(sum(amount) filter(where status='paid'),0),count(*) filter(where status in ('processing','issued'))
   into paid,processing from public.hr_payroll_bank_lines where company_id=p_company and run_id=p_run
    and worker_type=split_part(person->>'worker',':',1) and worker_id=split_part(person->>'worker',':',2)::uuid;
  select coalesce(sum((i->>'amount')::numeric),0),coalesce(bool_or(i->>'type'='deduction' and (i->>'amount')::numeric>0),false),
   coalesce(bool_or(i#>>'{metadata,full_month}'='true'),false)
   into hold,inside,full_hold from jsonb_array_elements(person->'items') i where upper(i->>'code')='SALARY_HOLD';
  balance:=round(greatest(0,coalesce((person->>'adjusted')::numeric,(person->>'net')::numeric)-case when inside then 0 else hold end-paid),2);
  blocked:=case when person->>'status'='blocked' then 'Blocked in People' when full_hold then 'Salary on hold' when processing>0 then 'Bank processing' when balance<=0 then 'No unpaid balance' else null end;
  account:=regexp_replace(coalesce(person->>'account',''),'[[:space:]]','','g'); ifsc:=upper(trim(coalesce(person->>'ifsc','')));
  if blocked is null and (account !~ '^[0-9]{6,30}$' or ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' or nullif(trim(person->>'name'),'') is null) then
   blocked:='Correct bank details in People'; issues:=issues||jsonb_build_array(jsonb_build_object('name',person->>'name','reason',blocked));
  end if;
  if blocked is null and exists(select 1 from public.hr_payroll_bank_lines b join public.hr_payroll_runs other_run on other_run.id=b.run_id and other_run.company_id=b.company_id
   join public.hr_payroll_runs this_run on this_run.id=p_run and this_run.company_id=p_company
   where b.company_id=p_company and b.run_id<>p_run and b.worker_type=split_part(person->>'worker',':',1) and b.worker_id=split_part(person->>'worker',':',2)::uuid
   and b.status in ('paid','issued','processing') and other_run.period_start<=this_run.period_end and other_run.period_end>=this_run.period_start) then
   blocked:='Payment exists in an overlapping payroll'; issues:=issues||jsonb_build_array(jsonb_build_object('name',person->>'name','reason',blocked));
  end if;
  payable:=case when blocked is null then balance else 0 end;
  people:=people||jsonb_build_array(jsonb_build_object('worker',person->>'worker','name',person->>'name','status',person->>'status',
   'net',coalesce((person->>'adjusted')::numeric,(person->>'net')::numeric),'items',person->'items','bankLast4',right(account,4),
   'paid',paid,'processing',processing,'remaining',balance,'payable',payable,'exclusion',blocked));
 end loop;
 return jsonb_build_object('eligibilityHash',md5(people::text),'hash',md5(payload::text),'peopleCount',jsonb_array_length(payload),'changed',r.id is not null and r.payroll_hash<>md5(payload::text),
  'runApproved',run_approved,'request',case when r.id is null then null else jsonb_build_object('status',r.status,'review_note',r.review_note) end,'people',people,'issues',issues,
  'readyCount',(select count(*) from jsonb_array_elements(people) p where (p->>'payable')::numeric>0),
  'amountPaise',(select coalesce(sum(round((p->>'payable')::numeric*100)),0) from jsonb_array_elements(people) p),
  'excludedCount',(select count(*) from jsonb_array_elements(people) p where p->>'exclusion' is not null));
end $function$;

CREATE OR REPLACE FUNCTION public.people_finance_issue(p_company uuid, p_request uuid, p_actor uuid, p_operation uuid, p_bank uuid, p_value_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.people_finance_requests; v_month text; v_bank public.payment_banks; v_old public.people_finance_bank_batches;
 v_person record; v_paid numeric; v_amount numeric; v_hold numeric; v_inside boolean; v_attempt integer; v_ref text;
 v_account text; v_ifsc text; v_items jsonb:='[]'; v_payload jsonb; v_preview jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
 select * into r from public.people_finance_requests where company_id=p_company and id=p_request for update;
 if r.id is null then raise exception 'Payroll submission was not found.'; end if;
 perform public.payment_release_actor(p_company,p_actor,r.station_id);
 if p_operation is null or p_value_date is null then raise exception 'Bank operation and value date are required.'; end if;
 -- Serialize all stations in this payroll, including workers assigned to two locations.
 perform 1 from public.hr_payroll_runs where company_id=p_company and id=r.run_id for update;
 select to_char(period_start,'YYYY-MM') into v_month from public.hr_payroll_runs where company_id=p_company and id=r.run_id;
 perform public.assert_loss_payment_release(p_company,r.station_id,v_month,'people:'||r.run_id);
 if r.status<>'approved' then raise exception 'Finance must approve the submitted payroll before generating its bank file.'; end if;
 if r.payroll_hash<>md5(public.payment_release_payroll_snapshot(p_company,r.run_id,r.station_id)::text)
 then raise exception 'Payroll or bank details changed. Resubmit payroll for Finance review.'; end if;
 select * into v_old from public.people_finance_bank_batches where id=p_operation;
 if v_old.id is not null then
  if v_old.company_id<>p_company or v_old.request_id<>p_request or v_old.bank_id<>p_bank or v_old.value_date<>p_value_date
  then raise exception 'The bank operation was already used for a different request.'; end if;
  if v_old.payroll_hash<>r.payroll_hash then raise exception 'This file belongs to an earlier payroll revision. Reconcile its instructions before issuing a new file.'; end if;
  if exists(select 1 from jsonb_array_elements(v_old.instructions) i where not exists(
     select 1 from public.hr_payroll_bank_lines b where b.company_id=p_company and b.run_id=r.run_id and b.reference=i->>'referenceNo' and b.status='processing'))
  then raise exception 'This file has settled or cancelled instructions. Refresh the payment status.'; end if;
  insert into public.people_finance_events(request_id,company_id,actor_id,action,reason,snapshot)
  values(r.id,p_company,p_actor,'bank_file_replay','Finance downloaded existing instructions',jsonb_build_object('operation',p_operation));
  return jsonb_build_object('instructions',v_old.instructions,'replayed',true);
 end if;
 select * into v_bank from public.payment_banks where company_id=p_company and id=p_bank and is_active and bank_code='FEDERAL_BANK';
 if v_bank.id is null or regexp_replace(coalesce(v_bank.account_no,''),'[[:space:]]','','g') !~ '^[A-Za-z0-9]{4,30}$' then raise exception 'Choose an active Federal Bank debit account.'; end if;
 v_preview:=public.people_finance_payment_preview(p_company,r.run_id,r.station_id);
 perform set_config('app.people_finance_issue','allowed',true);
 for v_person in select * from public.hr_payroll_run_people where company_id=p_company and run_id=r.run_id and location_id=r.station_id order by worker_id loop
  -- The same per-person eligibility drives preview and issuance.
  if not exists(select 1 from jsonb_array_elements(v_preview->'people') p
    where p->>'worker'=v_person.worker_type||':'||v_person.worker_id::text and (p->>'payable')::numeric>0)
  then continue; end if;
  if v_person.calculation_status='blocked' then continue; end if;
  if exists(select 1 from public.hr_payroll_bank_lines where company_id=p_company and run_id=r.run_id and worker_id=v_person.worker_id and worker_type=v_person.worker_type and status in ('processing','issued'))
  then continue; end if; -- exclude in-flight people from new bank files
  select coalesce(sum(amount),0) into v_paid from public.hr_payroll_bank_lines where company_id=p_company and run_id=r.run_id and worker_id=v_person.worker_id and worker_type=v_person.worker_type and status='paid';
  select coalesce(sum(amount),0),coalesce(bool_or(item_type='deduction' and amount>0),false) into v_hold,v_inside
    from public.hr_payroll_run_items where company_id=p_company and run_person_id=v_person.id and upper(code)='SALARY_HOLD';
  if exists(select 1 from public.hr_payroll_run_items where company_id=p_company and run_person_id=v_person.id and upper(code)='SALARY_HOLD' and metadata->>'full_month'='true') then continue; end if;
  v_amount:=round(greatest(0,coalesce(v_person.adjusted_net_pay,v_person.net_pay)-case when v_inside then 0 else v_hold end)-v_paid,2);
  if v_amount<=0 then continue; end if;
  if exists(select 1 from public.hr_payroll_bank_lines b join public.hr_payroll_runs other_run on other_run.company_id=b.company_id and other_run.id=b.run_id
    join public.hr_payroll_runs this_run on this_run.company_id=p_company and this_run.id=r.run_id
    where b.company_id=p_company and b.run_id<>r.run_id and b.worker_id=v_person.worker_id and b.worker_type=v_person.worker_type
      and b.status in ('issued','processing','paid') and other_run.period_start<=this_run.period_end and other_run.period_end>=this_run.period_start)
  then continue; end if; -- overlapping payroll excludes this person only
  if v_person.worker_type='employee' then
   select bank_account_no,ifsc into v_account,v_ifsc from public.employees where company_id=p_company and id=v_person.worker_id;
  else
   select bank_account_no,ifsc_code into v_account,v_ifsc from public.contractors where company_id=p_company and id=v_person.worker_id;
  end if;
  v_account:=regexp_replace(coalesce(v_account,''),'[[:space:]]','','g'); v_ifsc:=upper(trim(coalesce(v_ifsc,'')));
  if v_account !~ '^[0-9]{6,30}$' or v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' or nullif(trim(v_person.worker_name),'') is null
  then continue; end if; -- bank corrections must not hold other eligible salaries
  select coalesce(max(attempt),0)+1 into v_attempt from public.hr_payroll_bank_lines where company_id=p_company and run_id=r.run_id and worker_id=v_person.worker_id and worker_type=v_person.worker_type;
  v_ref:='HR'||upper(substr(md5(p_operation::text||':'||v_person.worker_type||':'||v_person.worker_id::text),1,24));
  insert into public.hr_payroll_bank_lines(company_id,run_id,worker_type,worker_id,worker_code,worker_name,reference,amount,instruction_amount,attempt,credit_account,ifsc,debit_account_number,value_date,status,created_by)
  values(p_company,r.run_id,v_person.worker_type,v_person.worker_id,v_person.worker_code,v_person.worker_name,v_ref,v_amount,v_amount,v_attempt,v_account,v_ifsc,v_bank.account_no,p_value_date,'processing',p_actor);
  v_items:=v_items||jsonb_build_array(jsonb_build_object('referenceNo',v_ref,'amountPaise',round(v_amount*100)::bigint,
    'beneficiaryAccountNumber',v_account,'beneficiaryIfsc',v_ifsc,'beneficiaryName',v_person.worker_name,
    'creditRemarks','SALARY '||v_month,'debitAccountNumber',v_bank.account_no,'valueDate',p_value_date));
 end loop;
 if v_items='[]'::jsonb then raise exception 'There is no unpaid balance available for this station.'; end if;
 if jsonb_array_length(v_items) is distinct from (v_preview->>'readyCount')::int
  or (select sum((i->>'amountPaise')::bigint) from jsonb_array_elements(v_items) i) is distinct from (v_preview->>'amountPaise')::bigint
 then raise exception 'Payment eligibility changed. Refresh and review the remaining people.'; end if;
 insert into public.people_finance_bank_batches(id,company_id,request_id,actor_id,bank_id,value_date,payroll_hash,instructions)
 values(p_operation,p_company,p_request,p_actor,p_bank,p_value_date,r.payroll_hash,v_items);
 insert into public.people_finance_events(request_id,company_id,actor_id,action,reason,snapshot)
 values(r.id,p_company,p_actor,'bank_file','Finance generated bank instructions',jsonb_build_object('operation',p_operation,'lines',jsonb_array_length(v_items),'payroll_hash',r.payroll_hash));
 return jsonb_build_object('instructions',v_items,'replayed',false);
end $function$;

CREATE OR REPLACE FUNCTION public.people_finance_issue_many(p_company uuid, p_requests uuid[], p_actor uuid, p_operation uuid, p_bank uuid, p_value_date date, p_expected jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ids uuid[]; old_batch public.people_finance_combined_batches; request_row public.people_finance_requests;
 request_id uuid; child uuid; result jsonb; preview jsonb; instructions jsonb:='[]'; station_code text; expected jsonb; error_text text;
begin
 if p_operation is null or p_bank is null or p_value_date is null or coalesce(cardinality(p_requests),0) not between 1 and 100
 or array_position(p_requests,null) is not null then raise exception 'Select 1 to 100 locations, a debit bank and value date.'; end if;
 select array_agg(distinct x order by x) into ids from unnest(p_requests) x;
 if cardinality(ids)<>cardinality(p_requests) then raise exception 'A location submission was selected more than once.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
 select * into old_batch from public.people_finance_combined_batches where id=p_operation;
 if old_batch.id is not null and (old_batch.company_id<>p_company or old_batch.request_ids<>ids or old_batch.bank_id<>p_bank or old_batch.value_date<>p_value_date)
 then raise exception 'This download operation belongs to a different selection or bank.'; end if;
 -- Validate the complete scope and the exact reviewed figures before creating any instructions.
 foreach request_id in array ids loop
  select * into request_row from public.people_finance_requests where id=request_id and company_id=p_company for update;
  if request_row.id is null then raise exception 'A payroll submission is unavailable.'; end if;
  perform public.payment_release_actor(p_company,p_actor,request_row.station_id);
  if old_batch.id is null then
   select s.station_code into station_code from public.stations s where s.id=request_row.station_id and s.company_id=p_company;
   preview:=public.people_finance_payment_preview(p_company,request_row.run_id,request_row.station_id);
   expected:=p_expected->request_id::text;
   if expected is null or (expected->>'version')::int is distinct from request_row.version
     or expected->>'hash' is distinct from preview->>'hash' or expected->>'amountPaise' is distinct from preview->>'amountPaise'
     or expected->>'readyCount' is distinct from preview->>'readyCount'
     or expected->>'eligibilityHash' is distinct from preview->>'eligibilityHash'
   then raise exception '%: figures changed. Refresh and review the selection again.',station_code; end if;
   if request_row.status<>'approved' or (preview->>'changed')::boolean or not (preview->>'runApproved')::boolean
    then raise exception '%: current People and Finance approval is required.',station_code; end if;
   -- Person-level issues stay pending; the eligible remainder may be issued.
   if (preview->>'readyCount')::int=0 then raise exception '%: no unpaid people are ready for a new file.',station_code; end if;
  end if;
 end loop;
 if old_batch.id is null and exists(
  select 1 from public.hr_payroll_run_people p join public.people_finance_requests r on r.company_id=p.company_id and r.run_id=p.run_id and r.station_id=p.location_id
  where r.company_id=p_company and r.id=any(ids) and p.calculation_status<>'blocked'
  group by p.worker_type,p.worker_id having count(distinct r.id)>1
 ) then raise exception 'A person appears in more than one selected payroll. Review the locations separately to avoid duplicate payment.'; end if;
 foreach request_id in array ids loop
  child:=md5(p_operation::text||':'||request_id::text)::uuid;
  begin
   result:=public.people_finance_issue(p_company,request_id,p_actor,child,p_bank,p_value_date);
  exception when others then
   get stacked diagnostics error_text=message_text;
   select s.station_code into station_code from public.people_finance_requests r join public.stations s on s.id=r.station_id and s.company_id=r.company_id where r.company_id=p_company and r.id=request_id;
   raise exception '%: %',station_code,error_text;
  end;
  instructions:=instructions||(result->'instructions');
 end loop;
 if old_batch.id is null then
  insert into public.people_finance_combined_batches(id,company_id,actor_id,request_ids,bank_id,value_date,line_count,amount_paise)
   values(p_operation,p_company,p_actor,ids,p_bank,p_value_date,jsonb_array_length(instructions),
    (select sum((i->>'amountPaise')::bigint) from jsonb_array_elements(instructions) i));
 end if;
 return jsonb_build_object('instructions',instructions,'replayed',old_batch.id is not null,'operationId',p_operation);
end $function$;

CREATE OR REPLACE FUNCTION public.people_finance_approve_and_issue(p_company uuid, p_requests uuid[], p_actor uuid, p_operation uuid, p_bank uuid, p_value_date date, p_expected jsonb, p_override_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare request_id uuid; r public.people_finance_requests; preview jsonb; expected jsonb;
 updated_expected jsonb:=p_expected; station_code text; salary_month text; needs_override boolean;
begin
 if coalesce(cardinality(p_requests),0) not between 1 and 100 or array_position(p_requests,null) is not null
 then raise exception 'Select 1 to 100 payroll locations.'; end if;
 if cardinality(p_requests)<>(select count(distinct x) from unnest(p_requests) x)
 then raise exception 'A location submission was selected more than once.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
 -- A retry retrieves the original instructions; it must not approve or reserve again.
 if exists(select 1 from public.people_finance_combined_batches where id=p_operation) then
  return public.people_finance_issue_many(p_company,p_requests,p_actor,p_operation,p_bank,p_value_date,p_expected);
 end if;
 for request_id in select x from unnest(p_requests) x order by x loop
  select * into r from public.people_finance_requests where company_id=p_company and id=request_id for update;
  if r.id is null then raise exception 'A payroll submission is unavailable.'; end if;
  perform public.payment_release_actor(p_company,p_actor,r.station_id);
  select s.station_code into station_code from public.stations s where s.company_id=p_company and s.id=r.station_id;
  preview:=public.people_finance_payment_preview(p_company,r.run_id,r.station_id);
  expected:=p_expected->request_id::text;
  if expected is null or (expected->>'version')::int is distinct from r.version
    or expected->>'hash' is distinct from preview->>'hash'
    or expected->>'amountPaise' is distinct from preview->>'amountPaise'
    or expected->>'readyCount' is distinct from preview->>'readyCount'
    or expected->>'eligibilityHash' is distinct from preview->>'eligibilityHash'
  then raise exception '%: figures changed. Refresh and review the selection again.',station_code; end if;
  if (preview->>'changed')::boolean or not (preview->>'runApproved')::boolean
  then raise exception '%: People must approve and resubmit the current payroll.',station_code; end if;
  needs_override:=r.status='returned' or (r.status='submitted' and r.submitted_by=p_actor);
  if needs_override then
   if not public.people_finance_override_allowed(p_company,p_actor,r.station_id)
   then raise exception '%: a Managing Partner override or a fresh independent approval is required.',station_code; end if;
   if length(trim(coalesce(p_override_reason,''))) not between 10 and 2000
   then raise exception '%: record why the Managing Partner is overriding the prior return or self-approval restriction (10–2000 characters).',station_code; end if;
   select to_char(period_start,'YYYY-MM') into salary_month from public.hr_payroll_runs where company_id=p_company and id=r.run_id;
   perform public.assert_loss_payment_release(p_company,r.station_id,salary_month,'people:'||r.run_id);
   update public.people_finance_requests set status='approved',reviewed_by=p_actor,reviewed_at=clock_timestamp(),
    review_note=trim(p_override_reason),version=version+1 where id=r.id;
   insert into public.people_finance_events(request_id,company_id,actor_id,action,reason,snapshot)
    values(r.id,p_company,p_actor,'override_approve',trim(p_override_reason),jsonb_build_object('previous',to_jsonb(r),'operationId',p_operation,
     'selfApproval',r.submitted_by=p_actor,'reversedReturn',r.status='returned','payroll_hash',r.payroll_hash));
   updated_expected:=jsonb_set(updated_expected,array[request_id::text,'version'],to_jsonb(r.version+1));
  elsif r.status='submitted' then
   perform public.people_finance_decide(p_company,r.id,p_actor,r.version,'approve','Payroll reviewed and approved with combined bank download.');
   updated_expected:=jsonb_set(updated_expected,array[request_id::text,'version'],to_jsonb(r.version+1));
  end if;
 end loop;
 -- Any failed location rolls back every approval and every instruction in this call.
 return public.people_finance_issue_many(p_company,p_requests,p_actor,p_operation,p_bank,p_value_date,updated_expected);
end $function$;


