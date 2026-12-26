create or replace function public.fin_gate()
returns trigger language plpgsql set search_path = public as $$
declare changed boolean; releasing boolean; reconciling boolean;
begin
 changed:=tg_op='INSERT' or row(new.bank_account_no,new.beneficiary_account_no,new.beneficiary_account_number)
   is distinct from row(old.bank_account_no,old.beneficiary_account_no,old.beneficiary_account_number);
 -- Team Lead destinations are advisory in fin_review_state. Other release checks still apply.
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
