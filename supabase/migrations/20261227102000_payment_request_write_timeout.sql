-- Adhoc Driver draft promotion validates the person, marks absence and refreshes
-- payout dependencies. That work currently takes ~8.7s, while PostgREST sessions
-- inherit authenticator statement_timeout/lock_timeout of 8s. The insert stays
-- draft, approval never starts, and the expense list shows Action "-".
--
-- These wrappers give the app a single service-role write. SET LOCAL inside an
-- already-running PostgREST statement does not lift the 8s authenticator timeout;
-- the durable live fix is the cheaper one-person eligibility check.
-- Safe to run twice.

create or replace function public.promote_payment_request_draft(
  p_company uuid,
  p_request uuid,
  p_approval_status text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rid uuid;
  current_status text;
begin
  if p_company is null or p_request is null then
    raise exception 'Company and payment request are required.';
  end if;
  if nullif(btrim(coalesce(p_approval_status, '')), '') is null
     or upper(p_approval_status) = 'DRAFT' then
    raise exception 'A released approval status is required.';
  end if;

  set local statement_timeout = '90s';
  set local lock_timeout = '90s';

  update public.payment_requests
     set status = 'pending',
         approval_status = p_approval_status,
         updated_at = now()
   where company_id = p_company
     and id = p_request
     and status = 'draft'
  returning id into rid;

  if rid is not null then
    return rid;
  end if;

  select id, status into rid, current_status
    from public.payment_requests
   where company_id = p_company
     and id = p_request;

  if rid is null then
    raise exception 'Draft payment request not found.';
  end if;
  if lower(coalesce(current_status, '')) = 'draft' then
    raise exception 'Draft payment request could not be released.';
  end if;
  return rid;
end
$$;

create or replace function public.save_payment_request_details(
  p_company uuid,
  p_request uuid,
  p_patch jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rid uuid;
  allowed text[] := array[
    'details',
    'amount',
    'payment_mode',
    'payment_portal',
    'payment_reference',
    'bank_account_no',
    'ifsc',
    'account_holder_name',
    'beneficiary_account_no',
    'beneficiary_account_number',
    'beneficiary_ifsc',
    'beneficiary_account_holder',
    'contact_no',
    'email',
    'remarks',
    'status',
    'approval_status',
    'updated_at',
    'source_system',
    'adhoc_work_date',
    'adhoc_workforce_id',
    'adhoc_payout_policy',
    'adhoc_shipment_id',
    'adhoc_provider_employee_id',
    'adhoc_da_name',
    'delivery_performer_mode',
    'delivery_work_date',
    'delivery_shipment_id',
    'delivery_provider_employee_id',
    'delivery_performer_workforce_id',
    'delivery_performer_name',
    'delivery_identity_confirmed'
  ];
  unknown_key text;
begin
  if p_company is null or p_request is null then
    raise exception 'Company and payment request are required.';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) is distinct from 'object' then
    raise exception 'Payment details are required.';
  end if;

  select key into unknown_key
    from jsonb_object_keys(p_patch) as key
   where key <> all (allowed)
   limit 1;
  if unknown_key is not null then
    raise exception 'Payment details contain an unsupported field.';
  end if;

  set local statement_timeout = '90s';
  set local lock_timeout = '90s';

  update public.payment_requests r
     set details = case when p_patch ? 'details' then p_patch->'details' else r.details end,
         amount = case when p_patch ? 'amount' then (p_patch->>'amount')::numeric else r.amount end,
         payment_mode = case when p_patch ? 'payment_mode' then p_patch->>'payment_mode' else r.payment_mode end,
         payment_portal = case when p_patch ? 'payment_portal' then p_patch->>'payment_portal' else r.payment_portal end,
         payment_reference = case when p_patch ? 'payment_reference' then p_patch->>'payment_reference' else r.payment_reference end,
         bank_account_no = case when p_patch ? 'bank_account_no' then p_patch->>'bank_account_no' else r.bank_account_no end,
         ifsc = case when p_patch ? 'ifsc' then p_patch->>'ifsc' else r.ifsc end,
         account_holder_name = case when p_patch ? 'account_holder_name' then p_patch->>'account_holder_name' else r.account_holder_name end,
         beneficiary_account_no = case when p_patch ? 'beneficiary_account_no' then p_patch->>'beneficiary_account_no' else r.beneficiary_account_no end,
         beneficiary_account_number = case when p_patch ? 'beneficiary_account_number' then p_patch->>'beneficiary_account_number' else r.beneficiary_account_number end,
         beneficiary_ifsc = case when p_patch ? 'beneficiary_ifsc' then p_patch->>'beneficiary_ifsc' else r.beneficiary_ifsc end,
         beneficiary_account_holder = case when p_patch ? 'beneficiary_account_holder' then p_patch->>'beneficiary_account_holder' else r.beneficiary_account_holder end,
         contact_no = case when p_patch ? 'contact_no' then p_patch->>'contact_no' else r.contact_no end,
         email = case when p_patch ? 'email' then p_patch->>'email' else r.email end,
         remarks = case when p_patch ? 'remarks' then p_patch->>'remarks' else r.remarks end,
         status = case when p_patch ? 'status' then p_patch->>'status' else r.status end,
         approval_status = case when p_patch ? 'approval_status' then p_patch->>'approval_status' else r.approval_status end,
         updated_at = case when p_patch ? 'updated_at' then (p_patch->>'updated_at')::timestamptz else now() end,
         source_system = case when p_patch ? 'source_system' then p_patch->>'source_system' else r.source_system end,
         adhoc_work_date = case when p_patch ? 'adhoc_work_date' then (p_patch->>'adhoc_work_date')::date else r.adhoc_work_date end,
         adhoc_workforce_id = case when p_patch ? 'adhoc_workforce_id' then nullif(p_patch->>'adhoc_workforce_id', '')::uuid else r.adhoc_workforce_id end,
         adhoc_payout_policy = case when p_patch ? 'adhoc_payout_policy' then p_patch->>'adhoc_payout_policy' else r.adhoc_payout_policy end,
         adhoc_shipment_id = case when p_patch ? 'adhoc_shipment_id' then nullif(p_patch->>'adhoc_shipment_id', '')::uuid else r.adhoc_shipment_id end,
         adhoc_provider_employee_id = case when p_patch ? 'adhoc_provider_employee_id' then p_patch->>'adhoc_provider_employee_id' else r.adhoc_provider_employee_id end,
         adhoc_da_name = case when p_patch ? 'adhoc_da_name' then p_patch->>'adhoc_da_name' else r.adhoc_da_name end,
         delivery_performer_mode = case when p_patch ? 'delivery_performer_mode' then p_patch->>'delivery_performer_mode' else r.delivery_performer_mode end,
         delivery_work_date = case when p_patch ? 'delivery_work_date' then (p_patch->>'delivery_work_date')::date else r.delivery_work_date end,
         delivery_shipment_id = case when p_patch ? 'delivery_shipment_id' then nullif(p_patch->>'delivery_shipment_id', '')::uuid else r.delivery_shipment_id end,
         delivery_provider_employee_id = case when p_patch ? 'delivery_provider_employee_id' then p_patch->>'delivery_provider_employee_id' else r.delivery_provider_employee_id end,
         delivery_performer_workforce_id = case when p_patch ? 'delivery_performer_workforce_id' then nullif(p_patch->>'delivery_performer_workforce_id', '')::uuid else r.delivery_performer_workforce_id end,
         delivery_performer_name = case when p_patch ? 'delivery_performer_name' then p_patch->>'delivery_performer_name' else r.delivery_performer_name end,
         delivery_identity_confirmed = case when p_patch ? 'delivery_identity_confirmed' then coalesce((p_patch->>'delivery_identity_confirmed')::boolean, false) else r.delivery_identity_confirmed end
   where r.company_id = p_company
     and r.id = p_request
  returning r.id into rid;

  if rid is null then
    raise exception 'Payment request not found.';
  end if;
  return rid;
end
$$;

revoke all on function public.promote_payment_request_draft(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.save_payment_request_details(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.promote_payment_request_draft(uuid, uuid, text) to service_role;
grant execute on function public.save_payment_request_details(uuid, uuid, jsonb) to service_role;

notify pgrst, 'reload schema';
