-- Salary advances approved in the DropX app skip the second Finance review in FIN.
-- The rule is evaluated on read and again at release, so advances already waiting in
-- Payment Process move to Ready to pay without writing any fin_payment_reviews rows.
-- All other payments keep the review from 20261226113000_fin_tl_warning_and_batch.sql.
create or replace function public.fin_review_state(p payment_requests, actor uuid)
returns jsonb language plpgsql stable set search_path = public as $$
declare
 driver jsonb:=p.details->'adhoc_driver'; evidence jsonb; performer jsonb; snapshot_key text; reason text;
 acct text:=coalesce(nullif(p.beneficiary_account_number,''),nullif(p.beneficiary_account_no,''),p.bank_account_no);
 reviewer_name text; reviewed timestamptz; team_lead boolean; mismatch boolean; alert text; od_worker uuid; app_approved boolean:=false;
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
 team_lead:=(p.payment_mode='upi_payment' and fin_tl_upi(p.company_id,p.payment_reference)) or fin_tl_account(p.company_id,acct) or fin_tl_account(p.company_id,p.bank_account_no)
    or fin_tl_account(p.company_id,p.beneficiary_account_no);
 -- Only suppress warnings on a sourced salary advance to the worker's own verified account.
 if team_lead and p.source_type='pay_advance' and p.payment_mode='account_transfer' and exists (
  select 1 from hr_pay_advance_requests a
  left join employees e on e.company_id=p.company_id and e.id=a.worker_id and a.worker_type='employee'
  left join contractors c on c.company_id=p.company_id and c.id=a.worker_id and a.worker_type='contractor'
  left join workforce w on w.company_id=p.company_id and w.id=a.worker_id and a.worker_type='workforce'
  where a.company_id=p.company_id and a.id=p.source_id and
   nullif(regexp_replace(upper(coalesce(e.bank_account_no,c.bank_account_no,w.bank_account_no)),'[^A-Z0-9]','','g'),'')=regexp_replace(upper(acct),'[^A-Z0-9]','','g')
   and nullif(upper(trim(coalesce(e.ifsc,c.ifsc_code,w.ifsc_code))),'')=upper(trim(coalesce(nullif(p.beneficiary_ifsc,''),p.ifsc)))
   and not exists (select from unnest(array[p.bank_account_no,p.beneficiary_account_no,p.beneficiary_account_number]) n
      where nullif(trim(n),'') is not null and regexp_replace(upper(n),'[^A-Z0-9]','','g')<>regexp_replace(upper(acct),'[^A-Z0-9]','','g'))
 ) then team_lead:=false; end if;
 if p.adhoc_reason_key='odcd_absent' and (od_worker is null or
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
 -- A salary advance fully approved in the DropX app goes straight to Ready to pay.
 -- Only the untouched instruction qualifies: same linked advance, same approved amount and
 -- the worker's own registered account. Anything else keeps the normal Finance review.
 -- fin_gate passes the row being released, so processing and paid states are accepted here.
 if reviewed is null and reason is null and alert is null and p.source_type='pay_advance'
  and p.source_system='PEOPLE_HRMS_PAY_ADVANCE' and p.category='pay_advance' and p.payment_mode='account_transfer'
  and (lower(p.status) in ('approved','owner_approved','processing','processed','paid')
   or (p.status='resubmitted' and p.approval_status='RE_APPROVED'))
  and num_nonnulls(p.adhoc_reason_key,p.adhoc_vehicle_id,p.adhoc_workforce_id,p.delivery_performer_workforce_id,driver,
   nullif(trim(p.payment_reference),''),nullif(trim(p.payment_portal),''))=0
  and exists (select from payment_heads h where h.company_id=p.company_id and h.id=p.payment_head_id
   and (upper(h.code) in ('SALARY_ADVANCE','PAY_ADVANCE','ADVANCE') or h.name ilike '%salary advance%' or h.name ilike '%pay advance%'))
 then
  select coalesce(nullif(trim(u.full_name),'')||' (DropX app)','DropX app approval'),a.decided_at
  into reviewer_name,reviewed
  from hr_pay_advance_requests a
  left join profiles u on u.id=a.decided_by
  left join employees e on e.company_id=p.company_id and e.id=a.worker_id and a.worker_type='employee'
  left join contractors c on c.company_id=p.company_id and c.id=a.worker_id and a.worker_type='contractor'
  left join workforce w on w.company_id=p.company_id and w.id=a.worker_id and a.worker_type='workforce'
  where a.company_id=p.company_id and a.id=p.source_id and a.payment_request_id=p.id and p.source_record_id=a.id::text
   and a.external_source in ('one_app','payment_advance_requests')
   and a.status='approved' and a.decided_by is not null and a.decided_at is not null
   and a.approved_amount>0 and p.amount=a.approved_amount and p.amount_requested=a.approved_amount
   and coalesce(p.amount_approved,a.approved_amount)=a.approved_amount
   and exists (select from hr_pay_advance_steps s where s.company_id=a.company_id and s.request_id=a.id and s.step_type='manager' and s.status='approved')
   and exists (select from hr_pay_advance_steps s where s.company_id=a.company_id and s.request_id=a.id and s.step_type='finance' and s.status='approved'
    and s.approver_user_id=a.decided_by and coalesce(s.approved_amount,a.approved_amount)=a.approved_amount)
   and not exists (select from hr_pay_advance_steps s where s.company_id=a.company_id and s.request_id=a.id and s.status not in ('approved','skipped'))
   and nullif(regexp_replace(upper(coalesce(e.bank_account_no,c.bank_account_no,w.bank_account_no)),'[^A-Z0-9]','','g'),'')=regexp_replace(upper(acct),'[^A-Z0-9]','','g')
   and nullif(upper(trim(coalesce(e.ifsc,c.ifsc_code,w.ifsc_code))),'')=upper(trim(coalesce(nullif(p.beneficiary_ifsc,''),p.ifsc)))
   and not exists (select from unnest(array[p.bank_account_no,p.beneficiary_account_no,p.beneficiary_account_number]) n
      where nullif(trim(n),'') is not null and regexp_replace(upper(n),'[^A-Z0-9]','','g')<>regexp_replace(upper(acct),'[^A-Z0-9]','','g'))
   and not exists (select from unnest(array[p.ifsc,p.beneficiary_ifsc]) n
      where nullif(trim(n),'') is not null and upper(trim(n))<>upper(trim(coalesce(e.ifsc,c.ifsc_code,w.ifsc_code))))
   and not exists (select from unnest(array[p.account_holder_name,p.beneficiary_account_holder]) n
      where nullif(trim(n),'') is not null and trim(n) is distinct from trim(coalesce(e.full_name,c.full_name,w.full_name))
       and trim(n) is distinct from trim(a.worker_name));
  app_approved:=reviewed is not null;
 end if;
 return jsonb_build_object('id',p.id,'appApproved',app_approved,'token',snapshot_key,'approved',reviewed is not null and reason is null,
  'reviewer',reviewer_name,'at',reviewed,'block',reason,'alert',alert,'teamLeadMatch',coalesce(team_lead,false),'evidence',evidence,'performer',performer,
  'reason',coalesce(driver->>'reason_label',p.adhoc_reason_key),'workDay',coalesce(driver->>'work_date',p.adhoc_work_date::text,p.work_date::text),
  'provider',coalesce(p.delivery_provider_employee_id,p.adhoc_provider_employee_id),'canApprove',
   actor is distinct from p.requested_by and fin_reviewer(p.company_id,actor,p.location_id,coalesce(p.payment_process_role_ids,'{}')));
end $$;

revoke all on function public.fin_review_state(payment_requests,uuid) from public,anon,authenticated;
grant execute on function public.fin_review_state(payment_requests,uuid) to service_role;
