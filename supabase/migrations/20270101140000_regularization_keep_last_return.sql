-- Keep the last attendance-regularization return after the worker corrects and resubmits.
-- Resubmit still reopens the same request, but the manager inbox needs the previous
-- return date and note. Current-cycle review_remarks stay cleared so a pending
-- request is not labelled as still returned.
-- Safe to run twice.

alter table public.attendance_regularization_requests
  add column if not exists last_return_note text,
  add column if not exists last_returned_at timestamptz,
  add column if not exists last_returned_by uuid;

CREATE OR REPLACE FUNCTION public.hr_create_attendance_regularization_with_steps(p_company_id uuid, p_profile_type text, p_profile_id uuid, p_dropx_id text, p_biometric_id text, p_full_name text, p_attendance_date date, p_current_in_time text, p_current_out_time text, p_requested_in_time time without time zone, p_requested_out_time time without time zone, p_reason_code text, p_remarks text, p_attachment_path text, p_steps jsonb, p_attachment_path_out text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_request_id uuid;
  v_step jsonb;
  v_step_number integer := 0;
  v_initial_status text;
  v_is_permission boolean;
  v_month_start date;
  v_month_end date;
  v_month_limit integer;
  v_month_used integer;
  v_reason_codes text[];
begin
  if p_profile_type not in ('employee', 'contractor') then
    raise exception 'Attendance regularization is available only for employees and independent contractors.';
  end if;
  if p_profile_type = 'employee' and not exists (
    select 1 from public.employees
    where company_id = p_company_id and id = p_profile_id and is_active and deleted_at is null
  ) then
    raise exception 'Employee does not belong to the selected company or is inactive.';
  end if;
  if p_profile_type = 'contractor' and not exists (
    select 1 from public.contractors
    where company_id = p_company_id and id = p_profile_id and is_active and deleted_at is null
  ) then
    raise exception 'Independent contractor does not belong to the selected company or is inactive.';
  end if;
  if p_attendance_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Future attendance cannot be regularized.';
  end if;
  if not public.hr_regularization_window_open(p_company_id, p_attendance_date, null, p_profile_type, p_profile_id) then
    raise exception 'This attendance date is outside the permitted regularization window.';
  end if;
  if p_requested_in_time = p_requested_out_time then
    raise exception 'Requested IN and OUT times cannot be the same.';
  end if;
  if p_reason_code not in (
    'missed_in', 'missed_out', 'missed_both', 'incorrect_in', 'incorrect_out', 'other',
    'late_in_permission', 'early_out_permission'
  ) then
    raise exception 'Select a valid regularization reason.';
  end if;
  if length(btrim(coalesce(p_remarks, ''))) < 5 then
    raise exception 'Enter a short explanation.';
  end if;
  if jsonb_typeof(p_steps) <> 'array' then
    raise exception 'Approval steps payload must be a JSON array.';
  end if;

  v_is_permission := p_reason_code in ('late_in_permission', 'early_out_permission');
  v_month_start := date_trunc('month', p_attendance_date::timestamp)::date;
  v_month_end := (date_trunc('month', p_attendance_date::timestamp) + interval '1 month - 1 day')::date;

  if v_is_permission then
    v_reason_codes := array['late_in_permission', 'early_out_permission'];
    select permission_max_per_month into v_month_limit from public.hr_regularization_rules(p_company_id, p_profile_type, p_profile_id, p_attendance_date);
  else
    v_reason_codes := array['missed_in', 'missed_out', 'missed_both', 'incorrect_in', 'incorrect_out', 'other'];
    select regularization_max_per_month into v_month_limit from public.hr_regularization_rules(p_company_id, p_profile_type, p_profile_id, p_attendance_date);
  end if;

  v_initial_status := case
    when jsonb_array_length(p_steps) = 0 then 'pending_hr'
    else 'pending_manager'
  end;

  perform pg_advisory_xact_lock(hashtextextended(
    p_company_id::text || ':' || p_profile_type || ':' || p_profile_id::text || ':' || p_attendance_date::text,
    0
  ));

  if exists (
    select 1 from public.attendance_regularization_requests
    where company_id = p_company_id
      and profile_type = p_profile_type
      and profile_id = p_profile_id
      and attendance_date = p_attendance_date
      and request_kind is null
      and (
        status in ('pending', 'pending_manager', 'pending_hr')
        -- An approved correction that left the day without an OUT may be followed by one for the OUT.
        or (status = 'approved' and not public.hr_regularization_day_missing_out(id))
      )
  ) then
    raise exception 'A regularization request already exists for this attendance date.';
  end if;

  select id into v_request_id
  from public.attendance_regularization_requests
  where company_id = p_company_id
    and profile_type = p_profile_type
    and profile_id = p_profile_id
    and attendance_date = p_attendance_date
    and request_kind is null
    and status = 'returned'
  order by created_at desc
  limit 1
  for update;

  -- Monthly cap applies only to new requests, not resubmission of a returned request.
  if v_request_id is null and coalesce(v_month_limit, 0) > 0 then
    select count(distinct attendance_date)::integer into v_month_used
    from public.attendance_regularization_requests
    where company_id = p_company_id
      and profile_type = p_profile_type
      and profile_id = p_profile_id
      and request_kind is null
      and attendance_date between v_month_start and v_month_end
      -- A follow-up for the same day does not use the limit twice.
      and attendance_date <> p_attendance_date
      and reason_code = any (v_reason_codes)
      and status in ('pending', 'pending_manager', 'pending_hr', 'approved')
      and created_at >= coalesce((
        select rs.caps_count_from
        from public.hr_regularization_rule_assignments a
        join public.hr_regularization_rule_sets rs
          on rs.id = a.rule_set_id and rs.company_id = a.company_id and rs.is_active
        where a.company_id = p_company_id and a.profile_type = p_profile_type and a.profile_id = p_profile_id
        limit 1), '-infinity'::timestamptz);

    if coalesce(v_month_used, 0) >= v_month_limit then
      if v_is_permission then
        raise exception 'Monthly permission limit of % reached for %.', v_month_limit, to_char(p_attendance_date, 'Mon YYYY');
      else
        raise exception 'Monthly regularization limit of % reached for %.', v_month_limit, to_char(p_attendance_date, 'Mon YYYY');
      end if;
    end if;
  end if;

  if v_request_id is null then
    insert into public.attendance_regularization_requests (
      company_id, profile_type, profile_id, dropx_id, biometric_id, full_name, attendance_date,
      current_in_time, current_out_time, requested_in_time, requested_out_time,
      reason_code, remarks, attachment_path, attachment_path_out, status
    ) values (
      p_company_id, p_profile_type, p_profile_id,
      nullif(btrim(p_dropx_id), ''), nullif(btrim(p_biometric_id), ''), nullif(btrim(p_full_name), ''),
      p_attendance_date,
      nullif(btrim(p_current_in_time), ''), nullif(btrim(p_current_out_time), ''),
      p_requested_in_time, p_requested_out_time,
      p_reason_code, btrim(p_remarks), nullif(btrim(p_attachment_path), ''), nullif(btrim(p_attachment_path_out), ''), v_initial_status
    ) returning id into v_request_id;
  else
    update public.attendance_regularization_requests
    set dropx_id = coalesce(nullif(btrim(p_dropx_id), ''), dropx_id),
        biometric_id = coalesce(nullif(btrim(p_biometric_id), ''), biometric_id),
        full_name = coalesce(nullif(btrim(p_full_name), ''), full_name),
        current_in_time = nullif(btrim(p_current_in_time), ''),
        current_out_time = nullif(btrim(p_current_out_time), ''),
        requested_in_time = p_requested_in_time,
        requested_out_time = p_requested_out_time,
        reason_code = p_reason_code,
        remarks = btrim(p_remarks),
        attachment_path = coalesce(nullif(btrim(p_attachment_path), ''), attachment_path),
        attachment_path_out = coalesce(nullif(btrim(p_attachment_path_out), ''), attachment_path_out),
        status = v_initial_status,
        last_return_note = coalesce(nullif(btrim(review_remarks), ''), last_return_note),
        last_returned_at = coalesce(reviewed_at, last_returned_at, now()),
        last_returned_by = coalesce(reviewed_by, last_returned_by),
        review_remarks = null,
        reviewed_by = null,
        reviewed_at = null,
        updated_at = now()
    where id = v_request_id;
    delete from public.attendance_regularization_approval_steps where request_id = v_request_id;
  end if;

  for v_step in select value from jsonb_array_elements(p_steps)
  loop
    v_step_number := v_step_number + 1;
    insert into public.attendance_regularization_approval_steps (
      company_id, request_id, step_order, step_name,
      approver_user_id, approver_person_id, status,
      route_id, resolved_via, original_approver_person_id, fallback_reason
    ) values (
      p_company_id,
      v_request_id,
      v_step_number,
      coalesce(nullif(btrim(v_step->>'step_name'), ''), 'Reporting manager approval'),
      (v_step->>'approver_user_id')::uuid,
      nullif(v_step->>'approver_person_id', '')::uuid,
      case when v_step_number = 1 then 'pending' else 'queued' end,
      nullif(v_step->>'route_id', '')::uuid,
      nullif(v_step->>'resolved_via', ''),
      nullif(v_step->>'original_approver_person_id', '')::uuid,
      nullif(v_step->>'fallback_reason', '')
    );
  end loop;

  return v_request_id;
end;
$function$;
