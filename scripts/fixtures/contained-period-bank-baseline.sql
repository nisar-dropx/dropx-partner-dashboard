-- Pre-migration function/schema baseline captured 8 Dec 2026. Synthetic data only.
-- Used to execute the new migration and real candidate/creator functions in PGlite.
create role anon; create role authenticated; create role service_role;
create table public.payment_banks (
id uuid default gen_random_uuid(),
company_id uuid,
bank_code text,
display_name text,
account_no text,
ifsc text,
file_type text,
is_active bool,
created_at timestamptz,
updated_at timestamptz
);
create table public.stations (
id uuid default gen_random_uuid(),
station_code text,
station_name text,
address text,
provider_id uuid,
station_email text,
station_leader_email text,
cluster_manager_email text,
ops_manager_email text,
station_manager_email text,
finance_manager_email text,
is_active bool,
created_at timestamptz,
updated_at timestamptz,
location_model_id uuid,
address_line1 text,
address_line2 text,
city text,
state text,
postal_code text,
latitude numeric,
longitude numeric,
company_id uuid,
poc_name text,
poc_mobile text,
cluster_name text,
hide_from_location_list bool,
region text,
cluster text,
aom text,
cluster_manager text,
parent_station_id uuid,
geofence_radius_m int4,
attendance_location_tracking_enabled bool,
attendance_integrity_flags_enabled bool,
ops_program_manager_email text,
lifecycle_status text,
suspension_reason text,
suspended_at timestamptz,
suspended_by uuid,
reactivated_at timestamptz,
reactivated_by uuid,
is_ho bool,
inbound_requires_destination bool,
amazon_service_area_id text,
color text
);
create table public.workforce (
id uuid default gen_random_uuid(),
full_name text,
mobile text,
email text,
date_of_join date,
location_id uuid,
is_active bool,
created_by uuid,
created_at timestamptz,
updated_at timestamptz,
dropx_id text,
designation text,
gender text,
date_of_birth date,
aadhaar_number text,
pan_number text,
address text,
postal_pin text,
landmark text,
state_code text,
father_name text,
blood_group text,
is_handicapped bool,
bank_account_no text,
ifsc_code text,
driving_license_no text,
driving_license_exp_date date,
vehicle_reg_no text,
vehicle_reg_exp_date date,
vehicle_insurance_exp_date date,
vehicle_pollution_exp_date date,
biometric_id text,
emergency_contact_number text,
onboarding_token_hash text,
onboarding_token_expires_at timestamptz,
onboarding_status text,
company_id uuid,
mobile_country_code text,
aadhaar_front_path text,
aadhaar_back_path text,
dl_front_path text,
dl_back_path text,
profile_photo_path text,
emergency_contact_name text,
emergency_contact_relation text,
pan_upload_path text,
eshram_uan text,
profile_return_remarks text,
profile_returned_at timestamptz,
statutory_applicability text[],
pf_uan text,
pf_account_no text,
esi_no text,
department_id uuid,
vehicle_type text,
lifecycle_status text,
last_working_date date,
deactivated_at timestamptz,
deactivated_by uuid,
deleted_at timestamptz,
deleted_by uuid,
deletion_reason text,
onboarding_application_source text,
recruitment_lead_id uuid,
approval_required bool,
onboarding_submitted_at timestamptz,
onboarding_reviewed_at timestamptz,
onboarding_reviewed_by uuid,
onboarding_review_remarks text,
onboarding_approved_at timestamptz,
onboarding_approved_by uuid,
onboarding_activated_at timestamptz,
provider_id_status text,
provider_employee_id text,
source_profile_type text,
source_profile_id uuid,
designation_id uuid,
delivery_associate_id uuid,
compatibility_mode bool,
migration_state text,
synced_at timestamptz,
identity_exception_required bool,
identity_exception_context jsonb,
identity_exception_approved_at timestamptz,
identity_exception_approved_by uuid,
onboarding_source_detail text,
station_email_exception_note text,
profile_edit_review_pending bool
);
create table public.workforce_payout_linked_pan_aadhaar (
company_id uuid,
account_id uuid
);
create table public.workforce_payout_mapping_relocks (
id uuid default gen_random_uuid(),
company_id uuid,
period_start date,
period_end date,
unlock_ids uuid[],
source_workforce_ids uuid[],
affected_workforce_ids uuid[],
active_locations jsonb,
dependency_hash text,
change_summary text,
request_fingerprint text,
current_mapping_snapshot jsonb,
publication_ids uuid[],
relocked_by uuid,
relocked_at timestamptz
);
create table public.workforce_payout_payment_allocations (
id uuid default gen_random_uuid(),
company_id uuid,
payment_item_id uuid,
publication_id uuid,
station_id uuid,
revision int4,
mapping_relock_id uuid,
snapshot_hash text,
station_code_snapshot text,
net_amount_snapshot numeric,
instruction_amount_snapshot numeric,
created_at timestamptz
);
create table public.workforce_payout_payment_batches (
id uuid default gen_random_uuid(),
company_id uuid,
operation_id uuid,
request_fingerprint text,
selected_workforce_ids uuid[],
bank_id uuid,
period_start date,
period_end date,
value_date date,
debit_account_no_snapshot text,
bank_code_snapshot text,
file_type_snapshot text,
status text,
generated_by uuid,
generated_at timestamptz,
updated_at timestamptz,
completed_at timestamptz
);
create table public.workforce_payout_payment_hold_events (
id uuid default gen_random_uuid(),
company_id uuid,
workforce_id uuid,
period_start date,
period_end date,
operation_id uuid,
action text,
state_changed bool,
remarks text,
actor_user_id uuid,
created_at timestamptz,
bulk_operation_id uuid,
bulk_item_index int4
);
create table public.workforce_payout_payment_items (
id uuid default gen_random_uuid(),
company_id uuid,
batch_id uuid,
workforce_id uuid,
period_start date,
period_end date,
payment_version int4,
reference_no text,
dropx_id_snapshot text,
beneficiary_name_snapshot text,
beneficiary_email_snapshot text,
bank_account_no_snapshot text,
ifsc_snapshot text,
location_id_snapshot uuid,
location_code_snapshot text,
debit_remarks_snapshot text,
credit_remarks_snapshot text,
current_target_amount numeric,
paid_before_amount numeric,
instruction_amount numeric,
status text,
bank_response_status text,
utr_cin text,
bank_processing_remarks text,
response_import_id uuid,
finalized_by uuid,
finalized_at timestamptz,
created_at timestamptz,
updated_at timestamptz,
settled_amount numeric,
response_debit_account_no text,
response_value_date date,
response_credit_account_no text,
response_ifsc text,
finalization_remarks text,
reversal_operation_id uuid,
reversed_by uuid,
reversed_at timestamptz,
reversal_reason text,
reversed_amount numeric
);
create table public.workforce_payout_publication_refresh_jobs (
id uuid default gen_random_uuid(),
company_id uuid,
input_batch_id uuid,
workforce_id uuid,
station_id uuid,
period_start date,
period_end date,
base_publication_id uuid,
base_revision int4,
requested_by uuid,
status text,
claim_attempts int4,
claimed_at timestamptz,
last_error text,
completed_at timestamptz,
published_publication_id uuid,
created_at timestamptz,
updated_at timestamptz,
claim_token uuid,
next_attempt_at timestamptz,
failed_at timestamptz,
max_attempts int2,
refresh_source text,
refresh_request_id uuid
);
create table public.workforce_payout_publications (
id uuid default gen_random_uuid(),
company_id uuid,
payroll_run_id uuid,
workforce_id uuid,
station_id uuid,
revision int4,
snapshot jsonb,
published_by uuid,
published_at timestamptz,
review_until timestamptz,
notify_at timestamptz,
source_calculated_at timestamptz,
notification_status text,
notification_error text,
notification_reference text,
notification_attempted_at timestamptz,
review_submission_id uuid,
period_start date,
period_end date,
snapshot_hash text,
dependency_hash text,
notification_config_snapshot jsonb,
publication_kind text,
revision_source text,
input_batch_id uuid,
supersedes_publication_id uuid,
mapping_relock_id uuid,
refresh_request_id uuid
);
create table public.workforce_payout_review_submissions (
id uuid default gen_random_uuid(),
company_id uuid,
subject_type text,
subject_id uuid,
location_id uuid,
period_start date,
period_end date,
status text,
calculation_snapshot jsonb,
submitted_by uuid,
submitted_at timestamptz,
updated_at timestamptz
);
create table public.workforce_payout_payment_credit_transfers (company_id uuid,payment_allocation_id uuid,destination_workforce_id uuid,id uuid,created_at timestamptz,sequence_no bigint);
create table public.helper_payout_payment_items (company_id uuid,helper_id uuid,location_id_snapshot uuid,status text,instruction_amount numeric,period_start date,period_end date);
create view public.workforce_payout_effective_paid_allocations as  WITH paid_allocation_basis AS (
         SELECT allocation.company_id,
            allocation.id,
            allocation.payment_item_id,
            allocation.publication_id,
            allocation.station_id,
            allocation.instruction_amount_snapshot,
            item.batch_id,
            item.workforce_id AS original_workforce_id,
            item.period_start,
            item.period_end,
            item.instruction_amount AS original_instruction_amount,
            item.settled_amount,
            item.status,
            item.reference_no,
            item.utr_cin,
            item.bank_account_no_snapshot,
            item.ifsc_snapshot,
            item.location_id_snapshot,
            item.location_code_snapshot,
            item.bank_processing_remarks,
            item.finalization_remarks,
            item.response_debit_account_no,
            item.response_value_date,
            item.response_credit_account_no,
            item.response_ifsc,
            item.payment_version,
            item.created_at,
            item.finalized_at,
            sum(allocation.instruction_amount_snapshot) OVER (PARTITION BY allocation.company_id, allocation.payment_item_id) AS allocation_total,
            sum(allocation.instruction_amount_snapshot) OVER (PARTITION BY allocation.company_id, allocation.payment_item_id ORDER BY allocation.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS allocation_cumulative,
            COALESCE(sum(allocation.instruction_amount_snapshot) OVER (PARTITION BY allocation.company_id, allocation.payment_item_id ORDER BY allocation.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0::numeric) AS allocation_previous
           FROM workforce_payout_payment_allocations allocation
             JOIN workforce_payout_payment_items item ON item.company_id = allocation.company_id AND item.id = allocation.payment_item_id
          WHERE item.status = 'paid'::text
        ), paid_allocations AS (
         SELECT basis.company_id,
            basis.id,
            basis.payment_item_id,
            basis.publication_id,
            basis.station_id,
            basis.instruction_amount_snapshot,
            basis.batch_id,
            basis.original_workforce_id,
            basis.period_start,
            basis.period_end,
            basis.original_instruction_amount,
            basis.settled_amount,
            basis.status,
            basis.reference_no,
            basis.utr_cin,
            basis.bank_account_no_snapshot,
            basis.ifsc_snapshot,
            basis.location_id_snapshot,
            basis.location_code_snapshot,
            basis.bank_processing_remarks,
            basis.finalization_remarks,
            basis.response_debit_account_no,
            basis.response_value_date,
            basis.response_credit_account_no,
            basis.response_ifsc,
            basis.payment_version,
            basis.created_at,
            basis.finalized_at,
            basis.allocation_total,
            basis.allocation_cumulative,
            basis.allocation_previous,
                CASE
                    WHEN basis.allocation_total > 0::numeric THEN round(basis.settled_amount * basis.allocation_cumulative / basis.allocation_total, 2) - round(basis.settled_amount * basis.allocation_previous / basis.allocation_total, 2)
                    ELSE 0::numeric
                END::numeric(14,2) AS settled_amount_snapshot
           FROM paid_allocation_basis basis
        )
 SELECT allocation.company_id,
    allocation.id AS payment_allocation_id,
    allocation.payment_item_id,
    allocation.batch_id,
    allocation.original_workforce_id,
    allocation.original_workforce_id AS credited_workforce_id,
    allocation.publication_id,
    allocation.station_id,
    allocation.period_start,
    allocation.period_end,
    allocation.instruction_amount_snapshot,
    allocation.original_instruction_amount,
    allocation.status,
    allocation.reference_no,
    allocation.utr_cin,
    allocation.bank_account_no_snapshot,
    allocation.location_id_snapshot,
    allocation.location_code_snapshot,
    allocation.bank_processing_remarks,
    allocation.payment_version,
    allocation.created_at,
    allocation.finalized_at,
    false AS was_transferred,
    allocation.settled_amount_snapshot,
    allocation.response_debit_account_no,
    allocation.response_value_date,
    allocation.response_credit_account_no,
    allocation.response_ifsc,
    allocation.ifsc_snapshot,
    allocation.finalization_remarks
   FROM paid_allocations allocation
  WHERE allocation.settled_amount_snapshot > 0::numeric AND NOT (EXISTS ( SELECT 1
           FROM workforce_payout_payment_credit_transfers transfer
          WHERE transfer.company_id = allocation.company_id AND transfer.payment_allocation_id = allocation.id))
UNION ALL
 SELECT allocation.company_id,
    allocation.id AS payment_allocation_id,
    allocation.payment_item_id,
    allocation.batch_id,
    allocation.original_workforce_id,
    transfer.destination_workforce_id AS credited_workforce_id,
    allocation.publication_id,
    allocation.station_id,
    allocation.period_start,
    allocation.period_end,
    allocation.instruction_amount_snapshot,
    allocation.original_instruction_amount,
    allocation.status,
    allocation.reference_no,
    allocation.utr_cin,
    allocation.bank_account_no_snapshot,
    allocation.location_id_snapshot,
    allocation.location_code_snapshot,
    allocation.bank_processing_remarks,
    allocation.payment_version,
    allocation.created_at,
    allocation.finalized_at,
    true AS was_transferred,
    allocation.settled_amount_snapshot,
    allocation.response_debit_account_no,
    allocation.response_value_date,
    allocation.response_credit_account_no,
    allocation.response_ifsc,
    allocation.ifsc_snapshot,
    allocation.finalization_remarks
   FROM paid_allocations allocation
     JOIN workforce_payout_payment_credit_transfers transfer ON transfer.company_id = allocation.company_id AND transfer.payment_allocation_id = allocation.id
  WHERE allocation.settled_amount_snapshot > 0::numeric AND NOT (EXISTS ( SELECT 1
           FROM workforce_payout_payment_credit_transfers later
          WHERE later.company_id = transfer.company_id AND later.payment_allocation_id = transfer.payment_allocation_id AND later.sequence_no > transfer.sequence_no));;
CREATE OR REPLACE FUNCTION public.workforce_create_payout_payment_batch(p_company_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_request_fingerprint text, p_bank_id uuid, p_period_start date, p_period_end date, p_value_date date, p_workforce_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_existing public.workforce_payout_payment_batches%rowtype;
  v_bank public.payment_banks%rowtype;
  v_worker public.workforce%rowtype;
  v_candidate record;
  v_debit_account text;
  v_bank_ifsc text;
  v_beneficiary_account text;
  v_beneficiary_ifsc text;
  v_workforce_id uuid;
  v_location_id uuid;
  v_location_code text;
  v_publications jsonb;
  v_target numeric(14,2);
  v_paid numeric(14,2);
  v_instruction numeric(14,2);
  v_version integer;
  v_reference text;
  v_item_id uuid;
  v_batch_id uuid := gen_random_uuid();
  v_created_count integer := 0;
  v_next_version integer;
  v_split_safe boolean;
  v_station record;
  v_preflight_count integer := 0;
  v_locked_count integer := 0;
begin
 -- loss release serialization
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company_id::text,0));
  if p_company_id is null or p_actor_user_id is null or p_operation_id is null or p_bank_id is null then
    raise exception 'Company, actor, operation and bank are required for a Workforce payment batch.';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'Choose a valid payout bank-payment date range.';
  end if;
  if p_value_date is null then
    raise exception 'Bank value date is required.';
  end if;
  if p_request_fingerprint is null or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'A SHA-256 request fingerprint is required.';
  end if;

  select coalesce(array_agg(selected.id order by selected.id), '{}'::uuid[])
  into v_ids
  from (
    select distinct id
    from unnest(coalesce(p_workforce_ids, '{}'::uuid[])) id
    where id is not null
  ) selected;
  if cardinality(v_ids) < 1 then
    raise exception 'Select at least one Workforce ID for the bank file.';
  end if;

  if not exists (select 1 from public.companies company where company.id = p_company_id) then
    raise exception 'Company was not found.';
  end if;
  if not exists (select 1 from auth.users actor where actor.id = p_actor_user_id) then
    raise exception 'Payment actor was not found.';
  end if;
  select batch.* into v_existing
  from public.workforce_payout_payment_batches batch
  where batch.company_id = p_company_id
    and batch.operation_id = p_operation_id;
  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint
      or v_existing.selected_workforce_ids <> v_ids
      or v_existing.bank_id <> p_bank_id
      or v_existing.period_start <> p_period_start
      or v_existing.period_end <> p_period_end
      or v_existing.value_date <> p_value_date
      or v_existing.generated_by <> p_actor_user_id
    then
      raise exception 'This Workforce payment operation ID was already used for a different request.';
    end if;
  end if;

  -- Stable lock order shared with all payout-input interlocks.
  perform 1
  from public.workforce workforce
  where workforce.company_id = p_company_id
    and workforce.id = any(v_ids)
  order by workforce.id
  for update;
  get diagnostics v_locked_count = row_count;
  if v_locked_count <> cardinality(v_ids) then
    raise exception 'One or more selected Workforce profiles are unavailable in this company.';
  end if;
  perform public.lock_workforce_payment_allocation_company(p_company_id);

  -- Close the operation-ID race only after the canonical lock set is held.
  select batch.* into v_existing
  from public.workforce_payout_payment_batches batch
  where batch.company_id = p_company_id
    and batch.operation_id = p_operation_id;
  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint
      or v_existing.selected_workforce_ids <> v_ids
      or v_existing.bank_id <> p_bank_id
      or v_existing.period_start <> p_period_start
      or v_existing.period_end <> p_period_end
      or v_existing.value_date <> p_value_date
      or v_existing.generated_by <> p_actor_user_id
    then
      raise exception 'This Workforce payment operation ID was already used for a different request.';
    end if;
    if v_existing.status <> 'processing'
      or exists (
        select 1
        from public.workforce_payout_payment_items item
        where item.company_id = p_company_id
          and item.batch_id = v_existing.id
          and item.status <> 'processing'
      )
    then
      raise exception 'This Workforce payment batch is already partially or fully finalized and its bank file cannot be regenerated.';
    end if;
    return public.workforce_payout_payment_batch_result(v_existing.id, true);
  end if;

  select bank.*
  into v_bank
  from public.payment_banks bank
  where bank.company_id = p_company_id
    and bank.id = p_bank_id
    and bank.is_active = true
    and upper(btrim(bank.bank_code)) = 'FEDERAL_BANK'
  for share;
  if not found then
    raise exception 'Select the active Federal Bank FedOne payment bank configured for this company.';
  end if;

  -- Fail closed before inserting the batch/item rows which make the month
  -- Payment Processing. Whitespace is formatting; punctuation is not silently
  -- discarded because that could redirect a payment to a different account.
  v_debit_account := public.workforce_payout_bank_account_canonical(v_bank.account_no);
  v_bank_ifsc := public.workforce_payout_bank_ifsc_canonical(v_bank.ifsc);
  if v_debit_account !~ '^[A-Z0-9]{4,30}$' then
    raise exception 'The selected Federal Bank debit account must contain 4 to 30 letters or digits.';
  end if;
  if v_bank_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    raise exception 'The selected Federal Bank IFSC must use the standard 11-character format.';
  end if;

  for v_candidate in
    select candidate.*
    from public.workforce_payout_payment_candidates(
      p_company_id, p_period_start, p_period_end, v_ids
    ) candidate
    order by candidate.workforce_id
  loop
    if not coalesce(v_candidate.eligible, false) then
      if v_candidate.eligibility_code = 'no_positive_balance' then
        continue;
      end if;
      raise exception '%', v_candidate.eligibility_message;
    end if;
    v_preflight_count := v_preflight_count + 1;
  end loop;
  if v_preflight_count < 1 then
    raise exception 'The selected Workforce IDs have no positive balance payable for this month.';
  end if;

  perform set_config('app.workforce_payout_payment_mutation', 'allowed', true);
  insert into public.workforce_payout_payment_batches (
    id, company_id, operation_id, request_fingerprint,
    selected_workforce_ids, bank_id, period_start, period_end,
    value_date, debit_account_no_snapshot, bank_code_snapshot,
    file_type_snapshot, status, generated_by
  ) values (
    v_batch_id, p_company_id, p_operation_id, p_request_fingerprint,
    v_ids, p_bank_id, p_period_start, p_period_end,
    p_value_date, v_debit_account, upper(btrim(v_bank.bank_code)),
    'fedone', 'processing', p_actor_user_id
  );

  for v_candidate in
    select candidate.*
    from public.workforce_payout_payment_candidates(
      p_company_id, p_period_start, p_period_end, v_ids
    ) candidate
    order by candidate.workforce_id
  loop
    v_workforce_id := v_candidate.workforce_id;
    select workforce.* into v_worker
    from public.workforce workforce
    where workforce.company_id = p_company_id
      and workforce.id = v_workforce_id;

    if not coalesce(v_candidate.eligible, false) then
      if v_candidate.eligibility_code = 'no_positive_balance' then
        continue;
      end if;
      raise exception '%', v_candidate.eligibility_message;
    end if;

    v_publications := v_candidate.publications;
    v_target := v_candidate.current_target_amount;
    v_paid := v_candidate.paid_amount;
    v_instruction := v_candidate.available_to_pay;
    v_location_id := v_candidate.location_id;
    v_location_code := v_candidate.location_code;
    v_beneficiary_account := public.workforce_payout_bank_account_canonical(v_worker.bank_account_no);
    v_beneficiary_ifsc := public.workforce_payout_bank_ifsc_canonical(v_worker.ifsc_code);

    select coalesce(max(item.payment_version), 0)
    into v_next_version
    from public.workforce_payout_payment_items item
    where item.company_id = p_company_id
      and (
        item.workforce_id = v_workforce_id
        or public.payout_bank_reference_dropx_canonical(item.dropx_id_snapshot)
          = public.payout_bank_reference_dropx_canonical(v_worker.dropx_id)
      )
      and item.period_start >= date_trunc('month',p_period_start)::date and item.period_start < (date_trunc('month',p_period_start)+interval '1 month')::date;

    with current_stations as (
      select
        (publication ->> 'publication_id')::uuid as publication_id,
        (publication ->> 'station_id')::uuid as station_id,
        (publication ->> 'net_amount')::numeric(14,2) as net_amount
      from jsonb_array_elements(v_publications) publication
    ), paid_items as (
      select item.id, item.instruction_amount
      from public.workforce_payout_payment_items item
      where item.company_id = p_company_id
        and item.workforce_id = v_workforce_id
        and item.period_start = p_period_start
        and item.period_end = p_period_end
        and item.status = 'paid'
    ), paid_item_checks as (
      select paid_item.id, paid_item.instruction_amount,
        round(coalesce(sum(allocation.instruction_amount_snapshot), 0), 2) allocated_amount
      from paid_items paid_item
      left join public.workforce_payout_payment_allocations allocation
        on allocation.company_id = p_company_id
       and allocation.payment_item_id = paid_item.id
      group by paid_item.id, paid_item.instruction_amount
    ), paid_allocations as (
      select allocation.station_id,
        round(sum(allocation.instruction_amount_snapshot), 2) paid_amount
      from paid_items paid_item
      join public.workforce_payout_payment_allocations allocation
        on allocation.company_id = p_company_id
       and allocation.payment_item_id = paid_item.id
      group by allocation.station_id
    ), station_deltas as (
      select current_station.station_id,
        round(current_station.net_amount - coalesce(paid_allocation.paid_amount, 0), 2) delta_amount
      from current_stations current_station
      left join paid_allocations paid_allocation
        on paid_allocation.station_id = current_station.station_id
    )
    select
      coalesce((
        select bool_and(check_row.allocated_amount = check_row.instruction_amount)
        from paid_item_checks check_row
      ), true)
      and not exists (
        select 1
        from paid_allocations paid_allocation
        where not exists (
          select 1 from current_stations current_station
          where current_station.station_id = paid_allocation.station_id
        )
      )
      and round(coalesce((select sum(paid_amount) from paid_allocations), 0), 2) = round(v_paid, 2)
      and coalesce((select bool_and(delta_amount >= 0) from station_deltas), false)
      and round(coalesce((select sum(delta_amount) from station_deltas), 0), 2)
        = round(v_instruction, 2)
      and exists (select 1 from station_deltas where delta_amount > 0)
    into v_split_safe;

    if v_split_safe then
      for v_station in
        with current_stations as (
          select
            (publication ->> 'publication_id')::uuid as publication_id,
            (publication ->> 'station_id')::uuid as station_id,
            (publication ->> 'revision')::integer as revision,
            nullif(publication ->> 'mapping_relock_id', '')::uuid as mapping_relock_id,
            publication ->> 'snapshot_hash' as snapshot_hash,
            upper(btrim(publication ->> 'station_code')) as station_code,
            (publication ->> 'net_amount')::numeric(14,2) as net_amount
          from jsonb_array_elements(v_publications) publication
        ), paid_allocations as (
          select allocation.station_id,
            round(sum(allocation.instruction_amount_snapshot), 2) paid_amount
          from public.workforce_payout_payment_items paid_item
          join public.workforce_payout_payment_allocations allocation
            on allocation.company_id = paid_item.company_id
           and allocation.payment_item_id = paid_item.id
          where paid_item.company_id = p_company_id
            and paid_item.workforce_id = v_workforce_id
            and paid_item.period_start = p_period_start
            and paid_item.period_end = p_period_end
            and paid_item.status = 'paid'
          group by allocation.station_id
        )
        select current_station.*,
          coalesce(paid_allocation.paid_amount, 0)::numeric(14,2) as paid_amount,
          round(
            current_station.net_amount - coalesce(paid_allocation.paid_amount, 0), 2
          )::numeric(14,2) as instruction_amount
        from current_stations current_station
        left join paid_allocations paid_allocation
          on paid_allocation.station_id = current_station.station_id
        where round(
          current_station.net_amount - coalesce(paid_allocation.paid_amount, 0), 2
        ) > 0
        order by current_station.station_code,
          current_station.station_id, current_station.publication_id
      loop
        v_next_version := v_next_version + 1;
        v_version := v_next_version;
        v_reference := public.workforce_payout_payment_reference(
          v_worker.dropx_id, p_period_start, v_version
        );

        insert into public.workforce_payout_payment_items (
          company_id, batch_id, workforce_id, period_start, period_end,
          payment_version, reference_no, dropx_id_snapshot,
          beneficiary_name_snapshot, beneficiary_email_snapshot,
          bank_account_no_snapshot, ifsc_snapshot,
          location_id_snapshot, location_code_snapshot,
          debit_remarks_snapshot, credit_remarks_snapshot,
          current_target_amount, paid_before_amount, instruction_amount,
          status
        ) values (
          p_company_id, v_batch_id, v_workforce_id, p_period_start, p_period_end,
          v_version, v_reference, upper(btrim(v_worker.dropx_id)),
          btrim(v_worker.full_name), nullif(btrim(coalesce(v_worker.email, '')), ''),
          v_beneficiary_account, v_beneficiary_ifsc,
          v_station.station_id, v_station.station_code,
          'NET PAY', v_station.station_code,
          v_station.net_amount, v_station.paid_amount, v_station.instruction_amount,
          'processing'
        ) returning id into v_item_id;

        insert into public.workforce_payout_payment_allocations (
          company_id, payment_item_id, publication_id, station_id, revision,
          mapping_relock_id, snapshot_hash, station_code_snapshot,
          net_amount_snapshot, instruction_amount_snapshot
        ) values (
          p_company_id, v_item_id, v_station.publication_id,
          v_station.station_id, v_station.revision,
          v_station.mapping_relock_id, v_station.snapshot_hash,
          v_station.station_code, v_station.net_amount,
          v_station.instruction_amount
        );

        insert into public.workforce_payout_payment_events (
          company_id, batch_id, payment_item_id, event_type, event_data, actor_user_id
        ) values (
          p_company_id, v_batch_id, v_item_id, 'payment_instruction_created',
          jsonb_build_object(
            'reference_no', v_reference,
            'payment_version', v_version,
            'current_target_amount', v_station.net_amount,
            'paid_before_amount', v_station.paid_amount,
            'instruction_amount', v_station.instruction_amount,
            'station_id', v_station.station_id,
            'split_mode', 'station'
          ),
          p_actor_user_id
        );
        v_created_count := v_created_count + 1;
      end loop;
    else
      -- Signed station totals, unreconciled legacy allocation evidence, or a
      -- paise mismatch are deliberately kept as one profile-level instruction.
      -- That retains every deduction and prevents a partial overpayment.
      v_next_version := v_next_version + 1;
      v_version := v_next_version;
      v_reference := public.workforce_payout_payment_reference(
        v_worker.dropx_id, p_period_start, v_version
      );

      insert into public.workforce_payout_payment_items (
        company_id, batch_id, workforce_id, period_start, period_end,
        payment_version, reference_no, dropx_id_snapshot,
        beneficiary_name_snapshot, beneficiary_email_snapshot,
        bank_account_no_snapshot, ifsc_snapshot,
        location_id_snapshot, location_code_snapshot,
        debit_remarks_snapshot, credit_remarks_snapshot,
        current_target_amount, paid_before_amount, instruction_amount,
        status
      ) values (
        p_company_id, v_batch_id, v_workforce_id, p_period_start, p_period_end,
        v_version, v_reference, upper(btrim(v_worker.dropx_id)),
        btrim(v_worker.full_name), nullif(btrim(coalesce(v_worker.email, '')), ''),
        v_beneficiary_account, v_beneficiary_ifsc,
        v_location_id, v_location_code,
        'NET PAY', v_location_code,
        v_target, v_paid, v_instruction,
        'processing'
      ) returning id into v_item_id;

      insert into public.workforce_payout_payment_allocations (
        company_id, payment_item_id, publication_id, station_id, revision,
        mapping_relock_id, snapshot_hash, station_code_snapshot,
        net_amount_snapshot, instruction_amount_snapshot
      )
      with source_rows as (
        select
          (publication ->> 'publication_id')::uuid as publication_id,
          (publication ->> 'station_id')::uuid as station_id,
          (publication ->> 'revision')::integer as revision,
          nullif(publication ->> 'mapping_relock_id', '')::uuid as mapping_relock_id,
          publication ->> 'snapshot_hash' as snapshot_hash,
          publication ->> 'station_code' as station_code,
          (publication ->> 'net_amount')::numeric(14,2) as net_amount,
          greatest((publication ->> 'net_amount')::numeric, 0) as weight
        from jsonb_array_elements(v_publications) publication
      ), weighted as (
        select source_rows.*,
          sum(weight) over () as total_weight,
          row_number() over (
            order by case when weight > 0 then 0 else 1 end, station_id, publication_id
          ) as allocation_rank
        from source_rows
      ), floored as (
        select weighted.*,
          floor(
            round(v_instruction * 100, 0)
            * weight / nullif(total_weight, 0)
          ) as base_cents
        from weighted
      ), allocated as (
        select floored.*,
          round(v_instruction * 100, 0) - sum(base_cents) over () as remaining_cents
        from floored
      )
      select
        p_company_id,
        v_item_id,
        allocated.publication_id,
        allocated.station_id,
        allocated.revision,
        allocated.mapping_relock_id,
        allocated.snapshot_hash,
        allocated.station_code,
        allocated.net_amount,
        (
          allocated.base_cents
          + case when allocated.allocation_rank <= allocated.remaining_cents then 1 else 0 end
        ) / 100
      from allocated;

      insert into public.workforce_payout_payment_events (
        company_id, batch_id, payment_item_id, event_type, event_data, actor_user_id
      ) values (
        p_company_id, v_batch_id, v_item_id, 'payment_instruction_created',
        jsonb_build_object(
          'reference_no', v_reference,
          'payment_version', v_version,
          'current_target_amount', v_target,
          'paid_before_amount', v_paid,
          'instruction_amount', v_instruction,
          'split_mode', 'consolidated'
        ),
        p_actor_user_id
      );
      v_created_count := v_created_count + 1;
    end if;
  end loop;

  if v_created_count < 1 then
    raise exception 'The selected Workforce IDs have no positive balance payable for this month.';
  end if;
  insert into public.workforce_payout_payment_events (
    company_id, batch_id, event_type, event_data, actor_user_id
  ) values (
    p_company_id, v_batch_id, 'bank_file_generated',
    jsonb_build_object(
      'payment_count', v_created_count,
      'value_date', p_value_date,
      'bank_id', p_bank_id
    ),
    p_actor_user_id
  );

  return public.workforce_payout_payment_batch_result(v_batch_id, false);
end
$function$
;
CREATE OR REPLACE FUNCTION public.workforce_create_payout_payment_row_batch(p_company_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_request_fingerprint text, p_bank_id uuid, p_period_start date, p_period_end date, p_value_date date, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_rows jsonb;
  v_ids uuid[];
  v_candidates jsonb;
  v_existing public.workforce_payout_payment_batches%rowtype;
  v_bank public.payment_banks%rowtype;
  v_worker public.workforce%rowtype;
  v_candidate jsonb;
  v_debit_account text;
  v_bank_ifsc text;
  v_beneficiary_account text;
  v_beneficiary_ifsc text;
  v_workforce_id uuid;
  v_station_id uuid;
  v_target numeric(14,2);
  v_paid numeric(14,2);
  v_instruction numeric(14,2);
  v_version integer;
  v_reference text;
  v_item_id uuid;
  v_batch_id uuid := gen_random_uuid();
  v_created_count integer := 0;
  v_preflight_count integer := 0;
  v_locked_count integer := 0;
begin
 -- loss release serialization
 perform pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company_id::text,0));
  if p_company_id is null or p_actor_user_id is null
    or p_operation_id is null or p_bank_id is null
  then
    raise exception 'Company, actor, operation and bank are required for a Workforce payment batch.';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'Choose a valid payout bank-payment date range.';
  end if;
  if p_value_date is null then
    raise exception 'Bank value date is required.';
  end if;
  if p_request_fingerprint is null or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'A SHA-256 request fingerprint is required.';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 1 then
    raise exception 'Select at least one Workforce payout row.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_rows) selected(value)
    where jsonb_typeof(selected.value) <> 'object'
      or coalesce(selected.value ->> 'workforce_id', '')
        !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(selected.value ->> 'station_id', '')
        !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'Every Workforce payout row requires a valid Workforce ID and station ID.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_rows) selected(value)
    group by lower(selected.value ->> 'workforce_id'), lower(selected.value ->> 'station_id')
    having count(*) > 1
  ) then
    raise exception 'The same Workforce payout row was selected more than once.';
  end if;

  -- Canonical ordering makes operation retries deterministic while the
  -- request fingerprint preserves the exact selected row set.
  select jsonb_agg(jsonb_build_object(
      'workforce_id', normalized.workforce_id,
      'station_id', normalized.station_id
    ) order by normalized.workforce_id, normalized.station_id)
  into v_rows
  from (
    select
      (selected.value ->> 'workforce_id')::uuid as workforce_id,
      (selected.value ->> 'station_id')::uuid as station_id
    from jsonb_array_elements(p_rows) selected(value)
  ) normalized;
  select array_agg(distinct normalized.workforce_id order by normalized.workforce_id)
  into v_ids
  from (
    select (selected.value ->> 'workforce_id')::uuid as workforce_id
    from jsonb_array_elements(v_rows) selected(value)
  ) normalized;

  if not exists (select 1 from public.companies company where company.id = p_company_id) then
    raise exception 'Company was not found.';
  end if;
  if not exists (select 1 from auth.users actor where actor.id = p_actor_user_id) then
    raise exception 'Payment actor was not found.';
  end if;

  select batch.* into v_existing
  from public.workforce_payout_payment_batches batch
  where batch.company_id = p_company_id
    and batch.operation_id = p_operation_id;
  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint
      or v_existing.selected_workforce_ids <> v_ids
      or v_existing.bank_id <> p_bank_id
      or v_existing.period_start <> p_period_start
      or v_existing.period_end <> p_period_end
      or v_existing.value_date <> p_value_date
      or v_existing.generated_by <> p_actor_user_id
    then
      raise exception 'This Workforce payment operation ID was already used for a different request.';
    end if;
  end if;

  perform 1
  from public.workforce workforce
  where workforce.company_id = p_company_id
    and workforce.id = any(v_ids)
  order by workforce.id
  for update;
  get diagnostics v_locked_count = row_count;
  if v_locked_count <> cardinality(v_ids) then
    raise exception 'One or more selected Workforce profiles are unavailable in this company.';
  end if;
  perform public.lock_workforce_payment_allocation_company(p_company_id);

  select batch.* into v_existing
  from public.workforce_payout_payment_batches batch
  where batch.company_id = p_company_id
    and batch.operation_id = p_operation_id;
  if found then
    if v_existing.request_fingerprint <> p_request_fingerprint
      or v_existing.selected_workforce_ids <> v_ids
      or v_existing.bank_id <> p_bank_id
      or v_existing.period_start <> p_period_start
      or v_existing.period_end <> p_period_end
      or v_existing.value_date <> p_value_date
      or v_existing.generated_by <> p_actor_user_id
    then
      raise exception 'This Workforce payment operation ID was already used for a different request.';
    end if;
    if v_existing.status <> 'processing'
      or exists (
        select 1
        from public.workforce_payout_payment_items item
        where item.company_id = p_company_id
          and item.batch_id = v_existing.id
          and item.status <> 'processing'
      )
    then
      raise exception 'This Workforce payment batch is already partially or fully finalized and its bank file cannot be regenerated.';
    end if;
    return public.workforce_payout_payment_batch_result(v_existing.id, true);
  end if;

  select bank.* into v_bank
  from public.payment_banks bank
  where bank.company_id = p_company_id
    and bank.id = p_bank_id
    and bank.is_active = true
    and upper(btrim(bank.bank_code)) = 'FEDERAL_BANK'
  for share;
  if not found then
    raise exception 'Select the active Federal Bank FedOne payment bank configured for this company.';
  end if;
  v_debit_account := public.workforce_payout_bank_account_canonical(v_bank.account_no);
  v_bank_ifsc := public.workforce_payout_bank_ifsc_canonical(v_bank.ifsc);
  if v_debit_account !~ '^[A-Z0-9]{4,30}$' then
    raise exception 'The selected Federal Bank debit account must contain 4 to 30 letters or digits.';
  end if;
  if v_bank_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    raise exception 'The selected Federal Bank IFSC must use the standard 11-character format.';
  end if;

  select coalesce(jsonb_agg(to_jsonb(candidate)
    order by candidate.workforce_id, candidate.station_id), '[]'::jsonb)
  into v_candidates
  from public.workforce_payout_payment_row_candidates(
    p_company_id, p_period_start, p_period_end, v_rows
  ) candidate;
  if jsonb_array_length(v_candidates) <> jsonb_array_length(v_rows) then
    raise exception 'One or more selected Workforce payout rows could not be resolved.';
  end if;
  for v_candidate in
    select selected.value
    from jsonb_array_elements(v_candidates) selected(value)
  loop
    if coalesce((v_candidate ->> 'eligible')::boolean, false) then
      v_preflight_count := v_preflight_count + 1;
    elsif v_candidate ->> 'eligibility_code' <> 'no_positive_balance' then
      raise exception '%', v_candidate ->> 'eligibility_message';
    end if;
  end loop;
  if v_preflight_count < 1 then
    raise exception 'The selected Workforce payout rows have no positive balance payable for this month.';
  end if;

  perform set_config('app.workforce_payout_payment_mutation', 'allowed', true);
  insert into public.workforce_payout_payment_batches (
    id, company_id, operation_id, request_fingerprint,
    selected_workforce_ids, bank_id, period_start, period_end,
    value_date, debit_account_no_snapshot, bank_code_snapshot,
    file_type_snapshot, status, generated_by
  ) values (
    v_batch_id, p_company_id, p_operation_id, p_request_fingerprint,
    v_ids, p_bank_id, p_period_start, p_period_end,
    p_value_date, v_debit_account, upper(btrim(v_bank.bank_code)),
    'fedone', 'processing', p_actor_user_id
  );

  for v_candidate in
    select selected.value
    from jsonb_array_elements(v_candidates) selected(value)
    order by (selected.value ->> 'workforce_id')::uuid,
      (selected.value ->> 'station_id')::uuid
  loop
    if not coalesce((v_candidate ->> 'eligible')::boolean, false) then
      continue;
    end if;
    v_workforce_id := (v_candidate ->> 'workforce_id')::uuid;
    v_station_id := (v_candidate ->> 'station_id')::uuid;
    v_target := (v_candidate ->> 'current_target_amount')::numeric(14,2);
    v_paid := (v_candidate ->> 'paid_amount')::numeric(14,2);
    v_instruction := (v_candidate ->> 'available_to_pay')::numeric(14,2);

    select workforce.* into v_worker
    from public.workforce workforce
    where workforce.company_id = p_company_id
      and workforce.id = v_workforce_id;
    v_beneficiary_account := public.workforce_payout_bank_account_canonical(v_worker.bank_account_no);
    v_beneficiary_ifsc := public.workforce_payout_bank_ifsc_canonical(v_worker.ifsc_code);

    select coalesce(max(item.payment_version), 0) + 1
    into v_version
    from public.workforce_payout_payment_items item
    where item.company_id = p_company_id
      and (
        item.workforce_id = v_workforce_id
        or public.payout_bank_reference_dropx_canonical(item.dropx_id_snapshot)
          = public.payout_bank_reference_dropx_canonical(v_worker.dropx_id)
      )
      and item.period_start >= date_trunc('month',p_period_start)::date and item.period_start < (date_trunc('month',p_period_start)+interval '1 month')::date;
    v_reference := public.workforce_payout_payment_reference(
      v_worker.dropx_id, p_period_start, v_version
    );

    insert into public.workforce_payout_payment_items (
      company_id, batch_id, workforce_id, period_start, period_end,
      payment_version, reference_no, dropx_id_snapshot,
      beneficiary_name_snapshot, beneficiary_email_snapshot,
      bank_account_no_snapshot, ifsc_snapshot,
      location_id_snapshot, location_code_snapshot,
      debit_remarks_snapshot, credit_remarks_snapshot,
      current_target_amount, paid_before_amount, instruction_amount,
      status
    ) values (
      p_company_id, v_batch_id, v_workforce_id, p_period_start, p_period_end,
      v_version, v_reference, upper(btrim(v_worker.dropx_id)),
      btrim(v_worker.full_name), nullif(btrim(coalesce(v_worker.email, '')), ''),
      v_beneficiary_account, v_beneficiary_ifsc,
      v_station_id, v_candidate ->> 'station_code',
      'NET PAY', v_candidate ->> 'station_code',
      v_target, v_paid, v_instruction,
      'processing'
    ) returning id into v_item_id;

    insert into public.workforce_payout_payment_allocations (
      company_id, payment_item_id, publication_id, station_id, revision,
      mapping_relock_id, snapshot_hash, station_code_snapshot,
      net_amount_snapshot, instruction_amount_snapshot
    ) values (
      p_company_id, v_item_id, (v_candidate ->> 'publication_id')::uuid,
      v_station_id, (v_candidate ->> 'publication_revision')::integer,
      nullif(v_candidate ->> 'mapping_relock_id', '')::uuid,
      v_candidate ->> 'publication_snapshot_hash',
      v_candidate ->> 'station_code', v_target, v_instruction
    );

    insert into public.workforce_payout_payment_events (
      company_id, batch_id, payment_item_id, event_type, event_data, actor_user_id
    ) values (
      p_company_id, v_batch_id, v_item_id, 'payment_instruction_created',
      jsonb_build_object(
        'reference_no', v_reference,
        'payment_version', v_version,
        'current_target_amount', v_target,
        'paid_before_amount', v_paid,
        'instruction_amount', v_instruction,
        'station_id', v_station_id,
        'selection_mode', 'payout_row'
      ),
      p_actor_user_id
    );
    v_created_count := v_created_count + 1;
  end loop;

  if v_created_count < 1 then
    raise exception 'The selected Workforce payout rows have no positive balance payable for this month.';
  end if;
  insert into public.workforce_payout_payment_events (
    company_id, batch_id, event_type, event_data, actor_user_id
  ) values (
    p_company_id, v_batch_id, 'bank_file_generated',
    jsonb_build_object(
      'payment_count', v_created_count,
      'selected_row_count', jsonb_array_length(v_rows),
      'value_date', p_value_date,
      'bank_id', p_bank_id,
      'selection_mode', 'payout_row'
    ),
    p_actor_user_id
  );

  return public.workforce_payout_payment_batch_result(v_batch_id, false);
end
$function$
;
CREATE OR REPLACE FUNCTION public.workforce_payout_payment_candidates(p_company_id uuid, p_period_start date, p_period_end date, p_workforce_ids uuid[])
 RETURNS TABLE(workforce_id uuid, dropx_id text, current_target_amount numeric, paid_amount numeric, processing_amount numeric, balance_payable numeric, available_to_pay numeric, history_count integer, payment_status text, eligible boolean, eligibility_code text, eligibility_message text, required_publication_count integer, eligible_publication_count integer, publications jsonb, location_id uuid, location_code text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
  v_workforce_id uuid;
  v_worker public.workforce%rowtype;

  v_target numeric(14,2);
  v_paid numeric(14,2);
  v_processing numeric(14,2);
  v_processing_target numeric(14,2);
  v_processing_batch_id uuid;
  v_processing_batch_count integer;
  v_max_payment_version integer;
  v_history_count integer;
  v_latest_attempt_status text;
  v_required_count integer;
  v_eligible_count integer;
  v_publications jsonb;
  v_location_id uuid;
  v_location_code text;
begin
  if p_company_id is null then
    raise exception 'Company is required for a Workforce payment preview.';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'Choose a valid payout bank-payment date range.';
  end if;

  select coalesce(array_agg(selected.id order by selected.id), '{}'::uuid[])
  into v_ids
  from (
    select distinct id
    from unnest(coalesce(p_workforce_ids, '{}'::uuid[])) id
    where id is not null
  ) selected;  if cardinality(v_ids) = 0 then
    return;
  end if;



  foreach v_workforce_id in array v_ids
  loop
    workforce_id := v_workforce_id;
    dropx_id := null;
    current_target_amount := 0;
    paid_amount := 0;
    processing_amount := 0;
    balance_payable := 0;
    available_to_pay := 0;
    history_count := 0;
    payment_status := null;
    eligible := false;
    eligibility_code := null;
    eligibility_message := null;
    required_publication_count := 0;
    eligible_publication_count := 0;
    publications := '[]'::jsonb;
    location_id := null;
    location_code := null;

    select worker.*
    into v_worker
    from public.workforce worker
    where worker.company_id = p_company_id
      and worker.id = v_workforce_id;
    if not found then
      eligibility_code := 'profile_unavailable';
      eligibility_message := format(
        'Workforce profile %s is unavailable in this company.',
        v_workforce_id::text
      );
      return next;
      continue;
    end if;
    dropx_id := nullif(upper(btrim(coalesce(v_worker.dropx_id, ''))), '');

    select
      round(coalesce(sum(item.settled_amount) filter (where item.status = 'paid'), 0), 2),
      round(coalesce(sum(item.instruction_amount) filter (where item.status = 'processing'), 0), 2),
      (array_agg(item.batch_id order by item.batch_id)
        filter (where item.status = 'processing'))[1],
      count(distinct item.batch_id) filter (where item.status = 'processing')::integer,
      count(*)::integer,
      coalesce(max(item.payment_version), 0)::integer
    into v_paid, v_processing, v_processing_batch_id,
      v_processing_batch_count, v_history_count, v_max_payment_version
    from public.workforce_payout_payment_items item
    where item.company_id = p_company_id
      and item.workforce_id = v_workforce_id
      and item.period_start = p_period_start
      and item.period_end = p_period_end;

    if v_processing_batch_count > 1 then
      raise exception 'More than one Workforce bank batch is processing profile % for the same month.',
        v_workforce_id;
    end if;

    if v_processing_batch_id is not null then
      select round(
        coalesce(sum(item.instruction_amount) filter (
          where item.status = 'paid' and item.batch_id <> v_processing_batch_id
        ), 0)
        + coalesce(sum(item.instruction_amount) filter (
          where item.batch_id = v_processing_batch_id
        ), 0),
        2
      )
      into v_processing_target
      from public.workforce_payout_payment_items item
      where item.company_id = p_company_id
        and item.workforce_id = v_workforce_id
        and item.period_start = p_period_start
        and item.period_end = p_period_end;
    else
      v_processing_target := 0;
    end if;
    select case when item.reversed_at is not null then 'reversed' else item.status end
    into v_latest_attempt_status
    from public.workforce_payout_payment_items item
    where item.company_id = p_company_id
      and item.workforce_id = v_workforce_id
      and item.period_start = p_period_start
      and item.period_end = p_period_end
    order by item.payment_version desc, item.id desc
    limit 1;

    paid_amount := v_paid;
    processing_amount := v_processing;
    history_count := v_history_count;

    -- While processing, the immutable item target is the only safe preview.
    -- Source inputs are intentionally unavailable for editing until a terminal
    -- response, so the dashboard must not replace this with a live-row total.
    if v_processing > 0 then
      current_target_amount := greatest(v_processing_target, 0::numeric);
      balance_payable := greatest(round(current_target_amount - v_paid, 2), 0::numeric);
      available_to_pay := 0;
      payment_status := 'Payment Processing';
      eligibility_code := 'payment_processing';
      eligibility_message := format(
        'One or more selected Workforce IDs already have a Payment Processing instruction for this month (including %s).',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if exists (
      select 1
      from public.workforce_payout_publication_refresh_jobs job
      where job.company_id = p_company_id
        and job.workforce_id = v_workforce_id
        and job.period_start = p_period_start
        and job.period_end = p_period_end
        and job.status <> 'completed'
    ) then
      eligibility_code := 'publication_refresh_pending';
      eligibility_message := format(
        'Workforce ID %s still has an unfinished publication refresh. Retry after it completes.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if exists (
      select 1
      from public.workforce_payout_mapping_revision_state(
        p_company_id, v_workforce_id
      ) revision
      where revision.period_start = p_period_start
        and revision.period_end = p_period_end
        and revision.revision_pending
    ) then
      eligibility_code := 'mapping_relock_required';
      eligibility_message := format(
        'Relock Workforce ID %s mapping for this month before creating its bank payment.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    with latest_relock as (
      select relock.id, relock.active_locations
      from public.workforce_payout_mapping_relocks relock
      where relock.company_id = p_company_id
        and relock.period_start = p_period_start
        and relock.period_end = p_period_end
        and relock.affected_workforce_ids @> array[v_workforce_id]::uuid[]
      order by relock.relocked_at desc, relock.id desc
      limit 1
    ), required_stations as (
      select distinct required.station_id
      from (
        select station_text::uuid as station_id
        from latest_relock
        cross join lateral jsonb_array_elements_text(
          coalesce(
            latest_relock.active_locations -> (v_workforce_id::text),
            '[]'::jsonb
          )
        ) station_value(station_text)
        union all
        select review_submission.location_id
        from public.workforce_payout_review_submissions review_submission
        where review_submission.company_id = p_company_id
          and review_submission.subject_type = 'workforce'
          and review_submission.subject_id = v_workforce_id
          and review_submission.period_start = p_period_start
          and review_submission.period_end = p_period_end
          and not exists (select 1 from latest_relock)
      ) required
    ), candidate_publications as (
      select publication.*, review_submission.status as review_status
      from public.workforce_payout_publications publication
      join required_stations required_station
        on required_station.station_id = publication.station_id
      join public.workforce_payout_review_submissions review_submission
        on review_submission.company_id = publication.company_id
       and review_submission.id = publication.review_submission_id
       and review_submission.subject_type = 'workforce'
       and review_submission.subject_id = publication.workforce_id
       and review_submission.location_id = publication.station_id
       and review_submission.period_start = publication.period_start
       and review_submission.period_end = publication.period_end
      where publication.company_id = p_company_id
        and publication.workforce_id = v_workforce_id
        and publication.publication_kind = 'worksheet'
        and publication.period_start = p_period_start
        and publication.period_end = p_period_end
        and (
          not exists (select 1 from latest_relock)
          or publication.mapping_relock_id = (select id from latest_relock)
        )
    ), latest as (
      select distinct on (publication.station_id) publication.*
      from candidate_publications publication
      order by publication.station_id, publication.revision desc,
        publication.published_at desc, publication.id desc
    )
    select
      count(*)::integer,
      count(*) filter (where
        latest.snapshot ->> 'schema_version' = '2'
        and latest.snapshot ->> 'source' = 'workforce_payout_worksheet'
        and latest.snapshot -> 'item' ->> 'workforce_id' = v_workforce_id::text
        and (
          latest.snapshot #>> '{worksheet,payment_eligible}' = 'true'
          or (
            latest.snapshot #> '{worksheet,payment_eligible}' is null
            and latest.snapshot #> '{worksheet,payment_details_available}' is null
            and latest.snapshot #> '{worksheet,payment_status}' is null
            and latest.published_at < '2026-10-10 00:00:00+00'::timestamptz
          )
        )
        and latest.review_status in ('under_review', 'approved')

        and latest.snapshot -> 'item' ->> 'net_amount' ~ '^[+-]?[0-9]+([.][0-9]+)?$'
        and nullif(btrim(coalesce(latest.snapshot_hash, '')), '') is not null
        and nullif(btrim(coalesce(latest.snapshot -> 'item' ->> 'station_code', station.station_code, '')), '') is not null
      )::integer,
      coalesce(jsonb_agg(
        jsonb_build_object(
          'publication_id', latest.id,
          'station_id', latest.station_id,
          'revision', latest.revision,
          'mapping_relock_id', latest.mapping_relock_id,
          'snapshot_hash', latest.snapshot_hash,
          'station_code', coalesce(latest.snapshot -> 'item' ->> 'station_code', station.station_code),
          'net_amount', round((latest.snapshot -> 'item' ->> 'net_amount')::numeric, 2)
        )
        order by latest.station_id
      ) filter (where
        latest.snapshot ->> 'schema_version' = '2'
        and latest.snapshot ->> 'source' = 'workforce_payout_worksheet'
        and latest.snapshot -> 'item' ->> 'workforce_id' = v_workforce_id::text
        and (
          latest.snapshot #>> '{worksheet,payment_eligible}' = 'true'
          or (
            latest.snapshot #> '{worksheet,payment_eligible}' is null
            and latest.snapshot #> '{worksheet,payment_details_available}' is null
            and latest.snapshot #> '{worksheet,payment_status}' is null
            and latest.published_at < '2026-10-10 00:00:00+00'::timestamptz
          )
        )
        and latest.review_status in ('under_review', 'approved')

        and latest.snapshot -> 'item' ->> 'net_amount' ~ '^[+-]?[0-9]+([.][0-9]+)?$'
        and nullif(btrim(coalesce(latest.snapshot_hash, '')), '') is not null
        and nullif(btrim(coalesce(latest.snapshot -> 'item' ->> 'station_code', station.station_code, '')), '') is not null
      ), '[]'::jsonb),
      round(coalesce(sum((latest.snapshot -> 'item' ->> 'net_amount')::numeric) filter (where
        latest.snapshot ->> 'schema_version' = '2'
        and latest.snapshot ->> 'source' = 'workforce_payout_worksheet'
        and latest.snapshot -> 'item' ->> 'workforce_id' = v_workforce_id::text
        and (
          latest.snapshot #>> '{worksheet,payment_eligible}' = 'true'
          or (
            latest.snapshot #> '{worksheet,payment_eligible}' is null
            and latest.snapshot #> '{worksheet,payment_details_available}' is null
            and latest.snapshot #> '{worksheet,payment_status}' is null
            and latest.published_at < '2026-10-10 00:00:00+00'::timestamptz
          )
        )
        and latest.review_status in ('under_review', 'approved')

        and latest.snapshot -> 'item' ->> 'net_amount' ~ '^[+-]?[0-9]+([.][0-9]+)?$'
        and nullif(btrim(coalesce(latest.snapshot_hash, '')), '') is not null
        and nullif(btrim(coalesce(latest.snapshot -> 'item' ->> 'station_code', station.station_code, '')), '') is not null
      ), 0), 2)
    into v_required_count, v_eligible_count, v_publications, v_target
    from required_stations required_station
    left join latest
      on latest.station_id = required_station.station_id
    left join public.stations station
      on station.company_id = p_company_id
     and station.id = required_station.station_id;

    required_publication_count := v_required_count;
    eligible_publication_count := v_eligible_count;
    publications := v_publications;

    if v_required_count < 1 then
      eligibility_code := 'publication_missing';
      eligibility_message := format(
        'No current published payout is available for Workforce ID %s in this month.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;
    if v_eligible_count <> v_required_count then
      eligibility_code := 'publication_stale_or_incomplete';
      eligibility_message := format(
        'A current published payout is stale, incomplete, or not explicitly payment-eligible for Workforce ID %s. Republish or relock it before creating a bank payment.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    current_target_amount := greatest(v_target, 0::numeric);
    balance_payable := greatest(round(current_target_amount - v_paid, 2), 0::numeric);
    available_to_pay := balance_payable;
    payment_status := case
      when v_paid > 0 and balance_payable = 0 then 'Paid'
      when balance_payable > 0 and (v_paid > 0 or v_latest_attempt_status = 'reversed') then 'Partially Paid'
      when v_latest_attempt_status = 'failed' then 'Payment Failed'
      when v_latest_attempt_status = 'cancelled' then 'Payment Cancelled'
      else null
    end;
    if coalesce((
      select hold_event.action = 'hold'
      from public.workforce_payout_payment_hold_events hold_event
      where hold_event.company_id = p_company_id
        and hold_event.workforce_id = v_workforce_id
        and hold_event.period_start = p_period_start
        and hold_event.period_end = p_period_end
      order by hold_event.created_at desc, hold_event.id desc
      limit 1
    ), false) then
      available_to_pay := 0;
      payment_status := 'On Hold';
      eligibility_code := 'payment_on_hold';
      eligibility_message := format(
        'Payment is on hold for Workforce ID %s. Release the hold before creating a bank payment.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if available_to_pay <= 0 then
      eligibility_code := 'no_positive_balance';
      eligibility_message := format(
        'Workforce ID %s has no positive balance payable for this month.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    -- This predicate is the database equivalent of workforceProfileStatus()
    -- for the columns loaded by the Workforce payout page.  Only its literal
    -- "Active" outcome is bank eligible.  It deliberately runs only after the
    -- published target and paid/balance history are calculated, and after the
    -- Payment Processing branch, so exclusion never hides financial history.
    if v_worker.deleted_at is not null
      or not coalesce(v_worker.is_active,false)
      or lower(btrim(coalesce(v_worker.lifecycle_status,''))) not in ('','active','onboarding','resignation_pending','termination_pending','settlement_pending')
      or lower(btrim(coalesce(v_worker.onboarding_status,''))) not in ('','active') then
      available_to_pay := 0;
      payment_status := 'Profile Not Active';
      eligibility_code := 'profile_not_active';
      eligibility_message := 'Only Active Workforce profiles can be included; pending exit requests remain Active.';
      return next;
      continue;
    end if;

    if not exists (
      select 1
      from public.workforce_payout_linked_pan_aadhaar verification
      where verification.company_id = p_company_id
        and verification.account_id = v_workforce_id
    ) then
      available_to_pay := 0;
      payment_status := 'PAN Not Linked';
      eligibility_code := 'pan_not_linked';
      eligibility_message := format(
        'PAN-Aadhaar must be linked for Workforce ID %s before creating its bank payment.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if dropx_id is null
      or nullif(btrim(coalesce(v_worker.full_name, '')), '') is null
      or nullif(btrim(coalesce(v_worker.bank_account_no, '')), '') is null
      or nullif(btrim(coalesce(v_worker.ifsc_code, '')), '') is null
    then
      eligibility_code := 'beneficiary_bank_details_missing';
      eligibility_message := format(
        'DropX ID, beneficiary name, bank account and IFSC are required for Workforce ID %s.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;
    if regexp_replace(dropx_id, '[^A-Z0-9]', '', 'g') = ''
      or 9
        + length(regexp_replace(dropx_id, '[^A-Z0-9]', '', 'g'))
        + length((
          v_max_payment_version + greatest(v_required_count, 1)
        )::text) > 64
    then
      eligibility_code := 'payment_reference_invalid';
      eligibility_message := format(
        'DropX ID %s cannot produce a valid Workforce bank reference.',
        dropx_id
      );
      return next;
      continue;
    end if;

    select station.id, upper(btrim(station.station_code))
    into v_location_id, v_location_code
    from public.stations station
    where station.company_id = p_company_id
      and station.id = v_worker.location_id
      and nullif(btrim(station.station_code), '') is not null;
    if not found then
      eligibility_code := 'current_location_missing';
      eligibility_message := format(
        'A current company location is required for Workforce ID %s bank remarks.',
        dropx_id
      );
      return next;
      continue;
    end if;

    location_id := v_location_id;
    location_code := v_location_code;
    if public.payout_bank_period_overlap(p_company_id,'workforce',workforce_id,null::uuid,p_period_start,p_period_end) then
      eligible := false;
      eligibility_code := 'overlapping_payment_period';
      eligibility_message := 'An overlapping date range has a paid or processing payment for this location. Use the original period for its remaining balance, or cancel/reverse that instruction first.';
      return next;
      continue;
    end if;
    eligible := true;
    eligibility_code := 'eligible';
    eligibility_message := '';
    return next;
  end loop;
end
$function$
;
CREATE OR REPLACE FUNCTION public.workforce_payout_payment_row_candidates(p_company_id uuid, p_period_start date, p_period_end date, p_rows jsonb)
 RETURNS TABLE(workforce_id uuid, station_id uuid, dropx_id text, station_code text, current_target_amount numeric, paid_amount numeric, processing_amount numeric, balance_payable numeric, available_to_pay numeric, history_count integer, payment_status text, eligible boolean, eligibility_code text, eligibility_message text, publication_id uuid, publication_revision integer, mapping_relock_id uuid, publication_snapshot_hash text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_selection record;
  v_workforce_id uuid;
  v_station_id uuid;
  v_worker public.workforce%rowtype;
  v_publication record;
  v_relock_id uuid;
  v_active_locations jsonb;
  v_target numeric(14,2);
  v_paid numeric(14,2);
  v_processing numeric(14,2);
  v_profile_target numeric(14,2);
  v_profile_paid numeric(14,2);
  v_profile_processing numeric(14,2);
  v_station_balance_total numeric(14,2);
  v_station_available_total numeric(14,2);
  v_history_count integer;
  v_latest_attempt_status text;
  v_max_payment_version integer;
  v_selected_row_count integer;
  v_required_count integer;
  v_eligible_count integer;
  v_publication_blockers text;
  v_current_publications jsonb;
  v_allocations_reconcile boolean;
  v_paid_deltas_nonnegative boolean;
  v_processing_deltas_nonnegative boolean;
  v_profile_outstanding_reconciles boolean;
begin
  if p_company_id is null then
    raise exception 'Company is required for a Workforce payment preview.';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'Choose a valid payout bank-payment date range.';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 1 then
    raise exception 'Select at least one Workforce payout row.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_rows) selected(value)
    where jsonb_typeof(selected.value) <> 'object'
      or coalesce(selected.value ->> 'workforce_id', '')
        !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(selected.value ->> 'station_id', '')
        !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'Every Workforce payout row requires a valid Workforce ID and station ID.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_rows) selected(value)
    group by lower(selected.value ->> 'workforce_id'), lower(selected.value ->> 'station_id')
    having count(*) > 1
  ) then
    raise exception 'The same Workforce payout row was selected more than once.';
  end if;

  for v_selection in
    select
      (selected.value ->> 'workforce_id')::uuid as workforce_id,
      (selected.value ->> 'station_id')::uuid as station_id
    from jsonb_array_elements(p_rows) selected(value)
    order by (selected.value ->> 'workforce_id')::uuid,
      (selected.value ->> 'station_id')::uuid
  loop
    v_workforce_id := v_selection.workforce_id;
    v_station_id := v_selection.station_id;
    workforce_id := v_workforce_id;
    station_id := v_station_id;
    dropx_id := null;
    station_code := null;
    current_target_amount := 0;
    paid_amount := 0;
    processing_amount := 0;
    balance_payable := 0;
    available_to_pay := 0;
    history_count := 0;
    payment_status := null;
    eligible := false;
    eligibility_code := null;
    eligibility_message := null;
    publication_id := null;
    publication_revision := null;
    mapping_relock_id := null;
    publication_snapshot_hash := null;
    v_latest_attempt_status := null;

    select worker.*
    into v_worker
    from public.workforce worker
    where worker.company_id = p_company_id
      and worker.id = v_workforce_id;
    if not found then
      eligibility_code := 'profile_unavailable';
      eligibility_message := format(
        'Workforce profile %s is unavailable in this company.', v_workforce_id
      );
      return next;
      continue;
    end if;
    dropx_id := nullif(upper(btrim(coalesce(v_worker.dropx_id, ''))), '');

    if exists (
      select 1
      from public.workforce_payout_publication_refresh_jobs job
      where job.company_id = p_company_id
        and job.workforce_id = v_workforce_id
        and job.station_id = v_station_id
        and job.period_start = p_period_start
        and job.period_end = p_period_end
        and job.status <> 'completed'
    ) then
      eligibility_code := 'publication_refresh_pending';
      eligibility_message := format(
        'The selected payout row for Workforce ID %s still has an unfinished publication refresh.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    select count(*)::integer
    into v_selected_row_count
    from jsonb_array_elements(p_rows) selected(value)
    where (selected.value ->> 'workforce_id')::uuid = v_workforce_id;

    if exists (
      select 1
      from public.workforce_payout_mapping_revision_state(
        p_company_id, v_workforce_id
      ) revision
      where revision.period_start = p_period_start
        and revision.period_end = p_period_end
        and revision.revision_pending
    ) then
      eligibility_code := 'mapping_relock_required';
      eligibility_message := format(
        'Relock Workforce ID %s mapping for this month before creating its bank payment.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    select relock.id, relock.active_locations
    into v_relock_id, v_active_locations
    from public.workforce_payout_mapping_relocks relock
    where relock.company_id = p_company_id
      and relock.period_start = p_period_start
      and relock.period_end = p_period_end
      and relock.affected_workforce_ids @> array[v_workforce_id]::uuid[]
    order by relock.relocked_at desc, relock.id desc
    limit 1;

    if v_relock_id is not null and not exists (
      select 1
      from jsonb_array_elements_text(coalesce(
        v_active_locations -> (v_workforce_id::text), '[]'::jsonb
      )) active(station_text)
      where active.station_text = v_station_id::text
    ) then
      eligibility_code := 'publication_missing';
      eligibility_message := 'The selected location is not active in the latest relocked mapping.';
      return next;
      continue;
    end if;

    -- A row can be paid independently only after the complete current station
    -- set is known.  This prevents a selected station from hiding a sibling
    -- publication used to reconcile the profile's location bank balances.
    with required_stations as (
      select distinct required.station_id
      from (
        select station_text::uuid as station_id
        from jsonb_array_elements_text(coalesce(
          v_active_locations -> (v_workforce_id::text), '[]'::jsonb
        )) active(station_text)
        where v_relock_id is not null
        union all
        select review_submission.location_id
        from public.workforce_payout_review_submissions review_submission
        where v_relock_id is null
          and review_submission.company_id = p_company_id
          and review_submission.subject_type = 'workforce'
          and review_submission.subject_id = v_workforce_id
          and review_submission.period_start = p_period_start
          and review_submission.period_end = p_period_end
      ) required
    ), candidate_publications as (
      select publication.*, review_submission.status as review_status
      from public.workforce_payout_publications publication
      join required_stations required_station
        on required_station.station_id = publication.station_id
      join public.workforce_payout_review_submissions review_submission
        on review_submission.company_id = publication.company_id
       and review_submission.id = publication.review_submission_id
       and review_submission.subject_type = 'workforce'
       and review_submission.subject_id = publication.workforce_id
       and review_submission.location_id = publication.station_id
       and review_submission.period_start = publication.period_start
       and review_submission.period_end = publication.period_end
      where publication.company_id = p_company_id
        and publication.workforce_id = v_workforce_id
        and publication.publication_kind = 'worksheet'
        and publication.period_start = p_period_start
        and publication.period_end = p_period_end
        and (
          (v_relock_id is null and publication.mapping_relock_id is null)
          or publication.mapping_relock_id = v_relock_id
        )
    ), latest as (
      select distinct on (publication.station_id) publication.*
      from candidate_publications publication
      order by publication.station_id, publication.revision desc,
        publication.published_at desc, publication.id desc
    ), evaluated as (
      select
        required_station.station_id,
        latest.id,
        latest.revision,
        latest.mapping_relock_id,
        latest.snapshot_hash,
        latest.snapshot,
        latest.published_at,
        latest.review_status,
        upper(btrim(coalesce(
          latest.snapshot -> 'item' ->> 'station_code', station.station_code
        ))) as resolved_station_code,
        case
          when coalesce(latest.snapshot -> 'item' ->> 'net_amount', '')
            ~ '^[+-]?[0-9]+([.][0-9]+)?$'
          then greatest(round((latest.snapshot -> 'item' ->> 'net_amount')::numeric, 2), 0::numeric)
          else null
        end as target_amount,
        case
          when latest.id is null then 'Publish before payment'
          when latest.snapshot ->> 'schema_version' is distinct from '2'
            or latest.snapshot ->> 'source' is distinct from 'workforce_payout_worksheet'
            or latest.snapshot #>> '{item,workforce_id}' is distinct from v_workforce_id::text
            then 'Published payout details are incomplete'
          when latest.review_status is null
            or latest.review_status not in ('under_review', 'approved')
            then 'Payout review is missing or no longer current'
          when coalesce(latest.snapshot #>> '{item,net_amount}', '') !~ '^[+-]?[0-9]+([.][0-9]+)?$'
            then 'Published payout amount is missing or invalid'
          when nullif(btrim(coalesce(latest.snapshot_hash, '')), '') is null
            then 'Published payout verification is missing'
          when nullif(btrim(coalesce(latest.snapshot #>> '{item,station_code}', station.station_code, '')), '') is null
            then 'Published payout location is missing'
          when latest.snapshot #>> '{worksheet,payment_eligible}' = 'true'
            or (
              latest.snapshot #> '{worksheet,payment_eligible}' is null
              and latest.snapshot #> '{worksheet,payment_details_available}' is null
              and latest.snapshot #> '{worksheet,payment_status}' is null
              and latest.published_at < '2026-10-10 00:00:00+00'::timestamptz
            )
            then null
          when latest.snapshot #>> '{worksheet,payment_status}' = 'Route distance pending'
            then 'Route distance pending'
          when latest.snapshot #>> '{worksheet,payment_details_available}' = 'false'
            then 'Payment details were incomplete when published'
          when latest.snapshot #>> '{worksheet,payment_status}' = 'Configuration incomplete'
            then 'Payout configuration was incomplete when published'
          else 'Published payout is missing bank-payment eligibility'
        end as ineligible_reason
      from required_stations required_station
      left join latest on latest.station_id = required_station.station_id
      left join public.stations station
        on station.company_id = p_company_id
       and station.id = required_station.station_id
    )
    select
      count(*)::integer,
      count(*) filter (where evaluated.ineligible_reason is null)::integer,
      coalesce(jsonb_agg(jsonb_build_object(
        'publication_id', evaluated.id,
        'station_id', evaluated.station_id,
        'revision', evaluated.revision,
        'mapping_relock_id', evaluated.mapping_relock_id,
        'snapshot_hash', evaluated.snapshot_hash,
        'station_code', evaluated.resolved_station_code,
        'net_amount', evaluated.target_amount
      ) order by evaluated.station_id) filter (where evaluated.ineligible_reason is null), '[]'::jsonb),
      round(coalesce(sum(evaluated.target_amount) filter (where evaluated.ineligible_reason is null), 0), 2),
      string_agg(
        concat_ws(' · ', nullif(evaluated.resolved_station_code, ''), evaluated.ineligible_reason),
        '; ' order by evaluated.resolved_station_code, evaluated.station_id
      ) filter (where evaluated.ineligible_reason is not null)
    into v_required_count, v_eligible_count, v_current_publications, v_profile_target,
      v_publication_blockers
    from evaluated;

    if v_required_count < 1 then
      eligibility_code := 'publication_missing';
      eligibility_message := format(
        'No current published payout is available for Workforce ID %s in this month.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;
    if v_eligible_count <> v_required_count then
      eligibility_code := 'publication_stale_or_incomplete';
      eligibility_message := v_publication_blockers;
      return next;
      continue;
    end if;

    select
      (current_publication.value ->> 'publication_id')::uuid as id,
      (current_publication.value ->> 'revision')::integer as revision,
      nullif(current_publication.value ->> 'mapping_relock_id', '')::uuid as mapping_relock_id,
      current_publication.value ->> 'snapshot_hash' as snapshot_hash,
      current_publication.value ->> 'station_code' as station_code,
      (current_publication.value ->> 'net_amount')::numeric(14,2) as target_amount
    into v_publication
    from jsonb_array_elements(v_current_publications) current_publication(value)
    where (current_publication.value ->> 'station_id')::uuid = v_station_id;
    if not found then
      eligibility_code := 'publication_missing';
      eligibility_message := format(
        'No current published payout is available for Workforce ID %s at the selected location.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    select round(coalesce(sum(effective.settled_amount_snapshot), 0), 2)
    into v_profile_paid
    from public.workforce_payout_effective_paid_allocations effective
    where effective.company_id = p_company_id
      and effective.credited_workforce_id = v_workforce_id
      and effective.period_start = p_period_start
      and effective.period_end = p_period_end;

    select
      round(coalesce(sum(item.instruction_amount) filter (where item.status = 'processing'), 0), 2),
      coalesce(max(item.payment_version), 0)::integer
    into v_profile_processing, v_max_payment_version
    from public.workforce_payout_payment_items item
    where item.company_id = p_company_id
      and item.workforce_id = v_workforce_id
      and item.period_start = p_period_start
      and item.period_end = p_period_end;

    -- Every paid/processing item must be explained completely by immutable
    -- allocations that point back to the same profile/month and to a station
    -- that still belongs to the complete current publication set.
    with current_stations as (
      select
        (current_publication.value ->> 'station_id')::uuid as station_id,
        (current_publication.value ->> 'net_amount')::numeric(14,2) as target_amount
      from jsonb_array_elements(v_current_publications) current_publication(value)
    ), history_items as (
      select
        effective.payment_item_id as id,
        'paid'::text as status,
        round(sum(effective.instruction_amount_snapshot), 2) as instruction_amount
      from public.workforce_payout_effective_paid_allocations effective
      where effective.company_id = p_company_id
        and effective.credited_workforce_id = v_workforce_id
        and effective.period_start = p_period_start
        and effective.period_end = p_period_end
      group by effective.payment_item_id
      union all
      select item.id, item.status, item.instruction_amount
      from public.workforce_payout_payment_items item
      where item.company_id = p_company_id
        and item.workforce_id = v_workforce_id
        and item.period_start = p_period_start
        and item.period_end = p_period_end
        and item.status = 'processing'
    ), allocation_rows as (
      select
        history_item.id as item_id,
        history_item.status,
        history_item.instruction_amount,
        allocation.id as allocation_id,
        allocation.station_id,
        allocation.instruction_amount_snapshot,
        case when history_item.status = 'paid' then coalesce((
          select effective.settled_amount_snapshot
          from public.workforce_payout_effective_paid_allocations effective
          where effective.company_id = allocation.company_id
            and effective.payment_allocation_id = allocation.id
            and effective.credited_workforce_id = v_workforce_id
        ), 0) else 0 end::numeric(14,2) as paid_settled_amount_snapshot,
        current_station.station_id as current_station_id,
        allocation.id is not null
          and current_station.station_id is not null
          and allocation_publication.id is not null
          and (
            history_item.status = 'paid'
            or allocation_publication.workforce_id = v_workforce_id
          )
          and allocation_publication.station_id = allocation.station_id
          and allocation_publication.period_start = p_period_start
          and allocation_publication.period_end = p_period_end as allocation_valid
      from history_items history_item
      left join public.workforce_payout_payment_allocations allocation
        on allocation.company_id = p_company_id
       and allocation.payment_item_id = history_item.id
       and (
         history_item.status = 'processing'
         or exists (
           select 1
           from public.workforce_payout_effective_paid_allocations owned
           where owned.company_id = allocation.company_id
             and owned.payment_allocation_id = allocation.id
             and owned.credited_workforce_id = v_workforce_id
         )
       )
      left join current_stations current_station
        on current_station.station_id = allocation.station_id
      left join public.workforce_payout_publications allocation_publication
        on allocation_publication.company_id = p_company_id
       and allocation_publication.id = allocation.publication_id
    ), item_checks as (
      select
        allocation_row.item_id,
        round(coalesce(sum(allocation_row.instruction_amount_snapshot), 0), 2)
          = round(allocation_row.instruction_amount, 2) as amount_reconciles,
        coalesce(bool_and(allocation_row.allocation_valid), false) as allocations_valid
      from allocation_rows allocation_row
      group by allocation_row.item_id, allocation_row.instruction_amount
    ), station_history as (
      select
        current_station.station_id,
        current_station.target_amount,
        round(coalesce(sum(allocation_row.paid_settled_amount_snapshot) filter (
          where allocation_row.status = 'paid'
            and allocation_row.station_id = current_station.station_id
        ), 0), 2) as paid_amount,
        round(coalesce(sum(allocation_row.instruction_amount_snapshot) filter (
          where allocation_row.status = 'processing'
            and allocation_row.station_id = current_station.station_id
        ), 0), 2) as processing_amount
      from current_stations current_station
      left join allocation_rows allocation_row
        on allocation_row.station_id = current_station.station_id
      group by current_station.station_id, current_station.target_amount
    )
    select
      coalesce((select bool_and(
        item_check.amount_reconciles and item_check.allocations_valid
      ) from item_checks item_check), true)
        and round(coalesce((select sum(allocation_row.paid_settled_amount_snapshot)
          from allocation_rows allocation_row where allocation_row.status = 'paid'), 0), 2)
          = round(v_profile_paid, 2)
        and round(coalesce((select sum(allocation_row.instruction_amount_snapshot)
          from allocation_rows allocation_row where allocation_row.status = 'processing'), 0), 2)
          = round(v_profile_processing, 2),
      coalesce(bool_and(station_history.target_amount - station_history.paid_amount >= 0), false),
      coalesce(bool_and(
        station_history.target_amount - station_history.paid_amount
          - station_history.processing_amount >= 0
      ), false),
      round(coalesce(sum(
        station_history.target_amount - station_history.paid_amount
      ), 0), 2),
      round(coalesce(sum(
        station_history.target_amount - station_history.paid_amount
          - station_history.processing_amount
      ), 0), 2),
      coalesce(max(station_history.paid_amount) filter (
        where station_history.station_id = v_station_id
      ), 0)::numeric(14,2),
      coalesce(max(station_history.processing_amount) filter (
        where station_history.station_id = v_station_id
      ), 0)::numeric(14,2)
    into v_allocations_reconcile, v_paid_deltas_nonnegative,
      v_processing_deltas_nonnegative, v_station_balance_total,
      v_station_available_total, v_paid, v_processing
    from station_history;

    v_profile_outstanding_reconciles :=
      v_profile_target >= 0
      and round(v_profile_target - v_profile_paid, 2) = v_station_balance_total
      and round(v_profile_target - v_profile_paid - v_profile_processing, 2)
        = v_station_available_total;

    select count(distinct history.item_id)::integer
    into v_history_count
    from (
      select effective.payment_item_id as item_id
      from public.workforce_payout_effective_paid_allocations effective
      where effective.company_id = p_company_id
        and effective.credited_workforce_id = v_workforce_id
        and effective.station_id = v_station_id
        and effective.period_start = p_period_start
        and effective.period_end = p_period_end
      union all
      select item.id
      from public.workforce_payout_payment_items item
      join public.workforce_payout_payment_allocations allocation
        on allocation.company_id = item.company_id
       and allocation.payment_item_id = item.id
       and allocation.station_id = v_station_id
      where item.company_id = p_company_id
        and item.workforce_id = v_workforce_id
        and item.period_start = p_period_start
        and item.period_end = p_period_end
        and item.status <> 'paid'
    ) history;

    select history.status
    into v_latest_attempt_status
    from (
      select 'paid'::text as status, effective.finalized_at as occurred_at,
        effective.payment_version, effective.payment_item_id as id
      from public.workforce_payout_effective_paid_allocations effective
      where effective.company_id = p_company_id
        and effective.credited_workforce_id = v_workforce_id
        and effective.station_id = v_station_id
        and effective.period_start = p_period_start
        and effective.period_end = p_period_end
      union all
      select case when item.reversed_at is not null then 'reversed' else item.status end, coalesce(item.reversed_at, item.created_at), item.payment_version, item.id
      from public.workforce_payout_payment_items item
      join public.workforce_payout_payment_allocations allocation
        on allocation.company_id = item.company_id
       and allocation.payment_item_id = item.id
       and allocation.station_id = v_station_id
      where item.company_id = p_company_id
        and item.workforce_id = v_workforce_id
        and item.period_start = p_period_start
        and item.period_end = p_period_end
        and item.status <> 'paid'
    ) history
    order by history.occurred_at desc nulls last, history.payment_version desc, history.id desc
    limit 1;

    v_target := v_publication.target_amount;
    station_code := v_publication.station_code;
    current_target_amount := greatest(v_target, 0::numeric);
    paid_amount := v_paid;
    processing_amount := v_processing;
    history_count := v_history_count;
    balance_payable := greatest(round(current_target_amount - v_paid, 2), 0::numeric);
    available_to_pay := greatest(round(balance_payable - v_processing, 2), 0::numeric);
    publication_id := v_publication.id;
    publication_revision := v_publication.revision;
    mapping_relock_id := v_publication.mapping_relock_id;
    publication_snapshot_hash := v_publication.snapshot_hash;

    if not v_allocations_reconcile
      or not v_paid_deltas_nonnegative
      or not v_processing_deltas_nonnegative
      or not v_profile_outstanding_reconciles
    then
      available_to_pay := 0;
      eligibility_code := 'payment_history_allocation_reassignment_required';
      eligibility_message := format(
        'Payment history for Workforce ID %s must be reassigned to its complete current location set before another bank file can be created.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if exists (
      select 1
      from public.workforce_payout_payment_items item
      where item.company_id = p_company_id
        and item.workforce_id = v_workforce_id
        and item.period_start = p_period_start
        and item.period_end = p_period_end
        and item.status = 'processing'
    ) then
      available_to_pay := 0;
      payment_status := 'Payment Processing';
      eligibility_code := 'payment_processing';
      eligibility_message := format(
        'A Workforce bank instruction is already processing for profile %s and this month.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    payment_status := case
      when v_paid > 0 and balance_payable = 0 then 'Paid'
      when balance_payable > 0 and (v_paid > 0 or v_latest_attempt_status = 'reversed') then 'Partially Paid'
      when v_latest_attempt_status = 'failed' then 'Payment Failed'
      when v_latest_attempt_status = 'cancelled' then 'Payment Cancelled'
      else null
    end;

    if v_worker.deleted_at is not null
      or not coalesce(v_worker.is_active,false)
      or lower(btrim(coalesce(v_worker.lifecycle_status,''))) not in ('','active','onboarding','resignation_pending','termination_pending','settlement_pending')
      or lower(btrim(coalesce(v_worker.onboarding_status,''))) not in ('','active') then
      available_to_pay := 0;
      payment_status := 'Profile Not Active';
      eligibility_code := 'profile_not_active';
      eligibility_message := 'Only Active Workforce profiles can be included; pending exit requests remain Active.';
      return next;
      continue;
    end if;

    if not exists (
      select 1
      from public.workforce_payout_linked_pan_aadhaar verification
      where verification.company_id = p_company_id
        and verification.account_id = v_workforce_id
    ) then
      available_to_pay := 0;
      payment_status := 'PAN Not Linked';
      eligibility_code := 'pan_not_linked';
      eligibility_message := format(
        'PAN-Aadhaar must be linked for Workforce ID %s before creating its bank payment.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if coalesce((
      select hold_event.action = 'hold'
      from public.workforce_payout_payment_hold_events hold_event
      where hold_event.company_id = p_company_id
        and hold_event.workforce_id = v_workforce_id
        and hold_event.period_start = p_period_start
        and hold_event.period_end = p_period_end
      order by hold_event.created_at desc, hold_event.id desc
      limit 1
    ), false) then
      available_to_pay := 0;
      payment_status := 'On Hold';
      eligibility_code := 'payment_on_hold';
      eligibility_message := format(
        'Payment is on hold for Workforce ID %s.', coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if public.workforce_payout_source_payment_is_on_hold(
      p_company_id, v_workforce_id, v_station_id, p_period_start, p_period_end
    ) then
      available_to_pay := 0;
      payment_status := 'On Hold';
      eligibility_code := 'payment_on_hold';
      eligibility_message := format(
        'Payment is on hold for Workforce ID %s.', coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if available_to_pay <= 0 then
      eligibility_code := 'no_positive_balance';
      eligibility_message := format(
        'The selected payout row for Workforce ID %s has no positive balance payable.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;

    if dropx_id is null
      or nullif(btrim(coalesce(v_worker.full_name, '')), '') is null
      or nullif(btrim(coalesce(v_worker.bank_account_no, '')), '') is null
      or nullif(btrim(coalesce(v_worker.ifsc_code, '')), '') is null
    then
      eligibility_code := 'beneficiary_bank_details_missing';
      eligibility_message := format(
        'DropX ID, beneficiary name, bank account and IFSC are required for Workforce ID %s.',
        coalesce(dropx_id, v_workforce_id::text)
      );
      return next;
      continue;
    end if;
    if regexp_replace(dropx_id, '[^A-Z0-9]', '', 'g') = ''
      or 9 + length(regexp_replace(dropx_id, '[^A-Z0-9]', '', 'g'))
        + length((v_max_payment_version + v_selected_row_count)::text) > 64
    then
      eligibility_code := 'payment_reference_invalid';
      eligibility_message := format(
        'DropX ID %s cannot produce a valid Workforce bank reference.', dropx_id
      );
      return next;
      continue;
    end if;

    if public.payout_bank_period_overlap(p_company_id,'workforce',workforce_id,station_id,p_period_start,p_period_end) then
      eligible := false;
      eligibility_code := 'overlapping_payment_period';
      eligibility_message := 'An overlapping date range has a paid or processing payment for this location. Use the original period for its remaining balance, or cancel/reverse that instruction first.';
      return next;
      continue;
    end if;
    eligible := true;
    eligibility_code := 'eligible';
    eligibility_message := '';
    return next;
  end loop;
end
$function$
;
CREATE OR REPLACE FUNCTION public.workforce_payout_payment_row_candidates_with_disputes(p_company_id uuid, p_period_start date, p_period_end date, p_rows jsonb)
 RETURNS TABLE(workforce_id uuid, station_id uuid, dropx_id text, station_code text, current_target_amount numeric, paid_amount numeric, processing_amount numeric, balance_payable numeric, available_to_pay numeric, history_count integer, payment_status text, eligible boolean, eligibility_code text, eligibility_message text, publication_id uuid, publication_revision integer, mapping_relock_id uuid, publication_snapshot_hash text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select
    candidate.workforce_id,
    candidate.station_id,
    candidate.dropx_id,
    candidate.station_code,
    candidate.current_target_amount,
    candidate.paid_amount,
    candidate.processing_amount,
    candidate.balance_payable,
    candidate.available_to_pay,
    candidate.history_count,
    candidate.payment_status,
    case when dispute_state.blocked then false else candidate.eligible end,
    case when dispute_state.blocked then 'payout_dispute_open' else candidate.eligibility_code end,
    case when dispute_state.blocked
      then 'An open payout dispute must be completed or rejected before this row can enter a bank file.'
      else candidate.eligibility_message end,
    candidate.publication_id,
    candidate.publication_revision,
    candidate.mapping_relock_id,
    candidate.publication_snapshot_hash
  from public.workforce_payout_payment_row_candidates(
    p_company_id, p_period_start, p_period_end, p_rows
  ) candidate
  cross join lateral (
    select public.workforce_payout_dispute_blocks_bank_row(
      p_company_id,
      candidate.workforce_id,
      candidate.station_id,
      p_period_start,
      p_period_end
    ) as blocked
  ) dispute_state
  order by candidate.workforce_id, candidate.station_id
$function$
;
CREATE OR REPLACE FUNCTION public.workforce_preview_payout_payment_rows(p_company_id uuid, p_period_start date, p_period_end date, p_rows jsonb)
 RETURNS TABLE(workforce_id uuid, station_id uuid, dropx_id text, current_target_amount numeric, paid_amount numeric, processing_amount numeric, balance_payable numeric, available_to_pay numeric, history_count integer, payment_status text, eligible boolean, eligibility_code text, eligibility_message text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- Keep the publication-refresh ledger enrichment installed by
  -- 20261012200000, then overlay only the row-specific dispute gate.
  with candidates as materialized (
    select candidate.*
    from public.workforce_payout_payment_row_candidates(
      p_company_id, p_period_start, p_period_end, p_rows
    ) candidate
  ), pending_rows as (
    select candidate.workforce_id, candidate.station_id
    from candidates candidate
    where candidate.eligibility_code = 'publication_refresh_pending'
  ), ledger_entries as (
    select
      effective.credited_workforce_id as workforce_id,
      effective.station_id,
      effective.payment_item_id,
      'paid'::text as status,
      round(sum(effective.instruction_amount_snapshot), 2) as amount
    from public.workforce_payout_effective_paid_allocations effective
    join pending_rows pending
      on pending.workforce_id = effective.credited_workforce_id
     and pending.station_id = effective.station_id
    where effective.company_id = p_company_id
      and effective.period_start = p_period_start
      and effective.period_end = p_period_end
    group by effective.credited_workforce_id, effective.station_id,
      effective.payment_item_id

    union all

    select
      item.workforce_id,
      allocation.station_id,
      item.id as payment_item_id,
      item.status,
      round(sum(allocation.instruction_amount_snapshot), 2) as amount
    from public.workforce_payout_payment_items item
    join public.workforce_payout_payment_allocations allocation
      on allocation.company_id = item.company_id
     and allocation.payment_item_id = item.id
    join pending_rows pending
      on pending.workforce_id = item.workforce_id
     and pending.station_id = allocation.station_id
    where item.company_id = p_company_id
      and item.period_start = p_period_start
      and item.period_end = p_period_end
      and item.status <> 'paid'
    group by item.workforce_id, allocation.station_id, item.id, item.status
  ), processing_profiles as (
    select distinct item.workforce_id
    from public.workforce_payout_payment_items item
    join pending_rows pending
      on pending.workforce_id = item.workforce_id
    where item.company_id = p_company_id
      and item.period_start = p_period_start
      and item.period_end = p_period_end
      and item.status = 'processing'
  ), ledger as (
    select
      entry.workforce_id,
      entry.station_id,
      round(coalesce(sum(entry.amount) filter (where entry.status = 'paid'), 0), 2)
        as paid_amount,
      round(coalesce(sum(entry.amount) filter (where entry.status = 'processing'), 0), 2)
        as processing_amount,
      count(distinct entry.payment_item_id)::integer as history_count
    from ledger_entries entry
    group by entry.workforce_id, entry.station_id
  )
  select
    candidate.workforce_id,
    candidate.station_id,
    candidate.dropx_id,
    candidate.current_target_amount,
    case when candidate.eligibility_code = 'publication_refresh_pending'
      then coalesce(ledger.paid_amount, 0)::numeric(14,2)
      else candidate.paid_amount
    end,
    case when candidate.eligibility_code = 'publication_refresh_pending'
      then coalesce(ledger.processing_amount, 0)::numeric(14,2)
      else candidate.processing_amount
    end,
    candidate.balance_payable,
    candidate.available_to_pay,
    case when candidate.eligibility_code = 'publication_refresh_pending'
      then coalesce(ledger.history_count, 0)
      else candidate.history_count
    end,
    case
      when candidate.eligibility_code = 'publication_refresh_pending'
        and processing_profile.workforce_id is not null
      then 'Payment Processing'
      else candidate.payment_status
    end,
    case when dispute_state.blocked then false else candidate.eligible end,
    case when dispute_state.blocked then 'payout_dispute_open' else candidate.eligibility_code end,
    case when dispute_state.blocked
      then 'An open payout dispute must be completed or rejected before this row can enter a bank file.'
      else candidate.eligibility_message end
  from candidates candidate
  left join ledger
    on ledger.workforce_id = candidate.workforce_id
   and ledger.station_id = candidate.station_id
  left join processing_profiles processing_profile
    on processing_profile.workforce_id = candidate.workforce_id
  cross join lateral (
    select public.workforce_payout_dispute_blocks_bank_row(
      p_company_id,
      candidate.workforce_id,
      candidate.station_id,
      p_period_start,
      p_period_end
    ) as blocked
  ) dispute_state
  order by candidate.workforce_id, candidate.station_id
$function$
;
CREATE OR REPLACE FUNCTION public.payout_bank_period_overlap(p_company_id uuid, p_audience text, p_subject_id uuid, p_station_id uuid, p_start date, p_end date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_audience='helpers' then
    return exists(select 1 from public.helper_payout_payment_items item
      where item.company_id=p_company_id and item.helper_id=p_subject_id
        and (p_station_id is null or item.location_id_snapshot=p_station_id)
        and item.status in ('processing','paid') and item.instruction_amount>0
        and item.period_start<=p_end and item.period_end>=p_start
        and (item.period_start,item.period_end)<>(p_start,p_end));
  end if;
  return exists(select 1 from public.workforce_payout_effective_paid_allocations paid
    where paid.company_id=p_company_id and paid.credited_workforce_id=p_subject_id
      and (p_station_id is null or paid.station_id=p_station_id)
      and paid.settled_amount_snapshot>0
      and paid.period_start<=p_end and paid.period_end>=p_start
      and (paid.period_start,paid.period_end)<>(p_start,p_end))
    or exists(select 1 from public.workforce_payout_payment_items item
      join public.workforce_payout_payment_allocations allocation on allocation.payment_item_id=item.id
        and allocation.company_id=item.company_id
      where item.company_id=p_company_id and item.workforce_id=p_subject_id
        and (p_station_id is null or allocation.station_id=p_station_id)
        and item.status='processing' and allocation.instruction_amount_snapshot>0
        and item.period_start<=p_end and item.period_end>=p_start
        and (item.period_start,item.period_end)<>(p_start,p_end));
end $function$
;
