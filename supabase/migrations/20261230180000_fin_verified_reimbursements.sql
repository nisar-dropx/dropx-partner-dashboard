-- Reuse the Finance decision made by hr_expense_claim_send_to_payment.
-- Do not infer approval from a category, a label, or a prior bank operation.
create or replace function public.fin_verified_reimbursement(p payment_requests)
returns table(reviewer_id uuid, approved_at timestamptz)
language sql stable set search_path = public as $$
 select s.decided_by, s.decided_at
 from hr_expense_claims c
 join hr_expense_claim_requests cr on cr.company_id=c.company_id and cr.id=c.claim_request_id
   and cr.status='approved' and cr.consumed_claim_id=c.id and cr.claimant_user_id=c.claimant_user_id
   and cr.worker_type=c.worker_type and cr.employee_id is not distinct from c.employee_id
   and cr.contractor_id is not distinct from c.contractor_id
 join payment_heads h on h.company_id=c.company_id and h.id=c.payment_head_id
   and h.code='EMPLOYEE_REIMBURSEMENT' and h.payment_process_role_ids=p.payment_process_role_ids
 join hr_expense_approval_steps s on s.company_id=c.company_id and s.claim_id=c.id
   and s.stage_code='finance' and s.status='approved' and s.decided_by=s.approver_user_id
   and s.decided_by<>c.claimant_user_id and s.decided_at=c.decided_at
 join payment_request_approvals a on a.company_id=c.company_id and a.payment_request_id=p.id
   and a.request_id=p.id and a.approval_cycle=p.approval_cycle and a.role_code='FINANCE'
   and a.action='approved' and a.status='approved' and a.decided_by=s.decided_by
   and a.approver_user_id=s.decided_by and a.decided_at=s.decided_at
 join hr_expense_events ev on ev.company_id=c.company_id and ev.claim_id=c.id
   and ev.event_type='sent_to_payment' and ev.actor_user_id=s.decided_by
   and ev.metadata->>'payment_request_id'=p.id::text and ev.metadata->>'request_no'=p.request_no
   and ev.metadata->'policy_payable_total'=to_jsonb(c.total_approved)
 join lateral (
   select full_name, bank_account_no, ifsc from employees
    where company_id=c.company_id and id=c.employee_id and c.worker_type='employee'
   union all
   select full_name, bank_account_no, ifsc_code from contractors
    where company_id=c.company_id and id=c.contractor_id and c.worker_type='contractor'
 ) w on true
 where p.source_system='PEOPLE_HRMS_REIMBURSEMENT' and p.source_type='employee_reimbursement'
   and p.category='employee_reimbursement' and p.payment_mode='account_transfer'
   and p.approval_cycle=1 and p.fin_review_version=0
   and lower(p.status) in ('approved','processing','processed','paid')
   and p.approval_status in ('APPROVED','PROCESSING','PROCESSED','PAID')
   and c.company_id=p.company_id and c.id=p.source_id and c.id::text=p.source_record_id
   and c.payment_request_id=p.id and c.payment_head_id=p.payment_head_id
   and c.location_id is not distinct from p.location_id and c.claimant_user_id=p.requested_by
   and c.status in ('approved_for_payment','payment_processing') and c.decided_at=p.created_at
   and not exists (select from hr_expense_approval_steps other
     where other.company_id=c.company_id and other.claim_id=c.id
      and (other.status is distinct from 'approved' or other.step_order>s.step_order))
   and p.details->>'released_by_finance_user_id'=s.decided_by::text
   and p.details->>'claim_no'=c.claim_no and p.details->>'worker_type'=c.worker_type
   and p.details->>'purpose'=c.purpose and p.details->'claimed_total'=to_jsonb(c.total_claimed)
   and p.details->'policy_payable_total'=to_jsonb(c.total_approved)
   and p.remarks='Finance-approved reimbursement '||c.claim_no||': '||c.purpose
   -- Some claims record the original request before the policy cap. Pay only the approved total.
   and c.total_approved>0 and p.amount=c.total_approved and p.amount_requested in (c.total_approved,c.total_claimed)
   and coalesce(p.amount_approved,p.amount)=c.total_approved
   and coalesce(p.bank_paid_amount,0) between 0 and c.total_approved
   and c.total_approved=(select sum(i.approved_amount) from hr_expense_items i
      where i.company_id=c.company_id and i.claim_id=c.id having sum(i.amount)=c.total_claimed
      and count(*)=count(i.approved_amount) and bool_and(i.approved_amount between 0 and i.amount))
   and num_nonnulls(p.payment_reference,p.payment_portal,p.adhoc_reason_key,p.adhoc_vehicle_id,
     p.adhoc_workforce_id,p.delivery_performer_workforce_id,p.details->'adhoc_driver',
     p.adhoc_shipment_id,p.delivery_shipment_id)=0
   and nullif(trim(w.bank_account_no),'')=trim(p.bank_account_no)
   and nullif(upper(trim(w.ifsc)),'')=upper(trim(p.ifsc))
   and nullif(trim(w.full_name),'')=trim(p.account_holder_name) and p.requested_for_name=w.full_name
   and coalesce(nullif(trim(p.beneficiary_account_no),''),trim(w.bank_account_no))=trim(w.bank_account_no)
   and coalesce(nullif(trim(p.beneficiary_account_number),''),trim(w.bank_account_no))=trim(w.bank_account_no)
   and coalesce(nullif(upper(trim(p.beneficiary_ifsc)),''),upper(trim(w.ifsc)))=upper(trim(w.ifsc))
   and coalesce(nullif(trim(p.beneficiary_account_holder),''),trim(w.full_name))=trim(w.full_name)
$$;
revoke all on function public.fin_verified_reimbursement(payment_requests) from public,anon,authenticated;
grant execute on function public.fin_verified_reimbursement(payment_requests) to service_role;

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
 elsif reviewed is null and reason is null and alert is null and p.source_type='employee_reimbursement' then
  select coalesce(nullif(trim(u.full_name),'')||' (People Finance)','People Finance approval'),v.approved_at
    into reviewer_name,reviewed
    from fin_verified_reimbursement(p) v left join profiles u on u.id=v.reviewer_id;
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

-- fin_gate checks the row being written. An app-approved payment must also have been
-- releasable before that write, so a stale click cannot release a returned or rejected one.
create or replace function public.fin_require_review(p payment_requests)
returns void language plpgsql set search_path = public as $$
declare state jsonb:=fin_review_state(p,null);
begin
 if (state->>'approved')::boolean is not true then
  raise exception '% · %',p.request_no,coalesce(state->>'block','Finance approval required before release.');
 end if;
 -- Inside the BEFORE trigger this still reads the stored row.
 if (state->>'appApproved')::boolean is true and not exists (
  select from payment_requests stored where stored.company_id=p.company_id and stored.id=p.id
   and (lower(stored.status) in ('approved','owner_approved','processing')
    or (stored.status='resubmitted' and stored.approval_status='RE_APPROVED'))
 ) then
  raise exception '% · This payment is no longer approved for release. Refresh.',p.request_no;
 end if;
end $$;

revoke all on function public.fin_require_review(payment_requests) from public,anon,authenticated;
grant execute on function public.fin_require_review(payment_requests) to service_role;
