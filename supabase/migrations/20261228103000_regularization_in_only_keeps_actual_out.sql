-- An approved IN-only regularization (missed IN, incorrect IN, late-in permission) must keep the day's real OUT.
--
-- Before this, approval copied requested_out_time as it stood when the request was raised. When the person raised
-- it before punching out, that was null (or an earlier punch), so the approved day was stored with no OUT and
-- 0 minutes and showed as Absent even though the biometric OUT existed.
--
--   1. Approval takes OUT from the latest actual punch of the day; with no OUT it stores one punch, not two.
--   2. An OUT punch that arrives (or is released from review) after approval completes the day.
--   3. A day still without an OUT can be followed by one more request for the OUT.
--
-- hr_review_attendance_regularization was last defined in dropx-hrms 20261016100000 and
-- hr_create_attendance_regularization_with_steps in dropx-hrms 20261031120000. Start from this file for later changes.
-- Safe to run twice.

create or replace function public.hr_regularization_requested_out(p_date date, p_in time, p_out time)
returns timestamptz
language sql
stable
set search_path to ''
as $function$
  select ((p_date + p_out) + case when p_out <= p_in then interval '1 day' else interval '0' end) at time zone 'Asia/Kolkata';
$function$;

-- Same person's punches only: padded and unpadded biometric IDs match, a shared ID's other owner does not.
create or replace function public.hr_regularization_actual_out(p_request_id uuid, p_in_time timestamptz)
returns timestamptz
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_request public.attendance_regularization_requests%rowtype;
  v_ids text[];
  v_limit interval;
  v_first timestamptz;
  v_last timestamptz;
  v_requested timestamptz;
begin
  select * into v_request from public.attendance_regularization_requests where id = p_request_id;
  if not found or p_in_time is null then return null; end if;

  select interval '1 minute' * greatest(960, coalesce(max(settings.maximum_daily_minutes), 960)) into v_limit
  from public.hr_company_settings settings where settings.company_id = v_request.company_id;

  -- A requested OUT here is only the recorded punch at the time of the request.
  v_requested := public.hr_regularization_requested_out(v_request.attendance_date, v_request.requested_in_time, v_request.requested_out_time);
  if v_requested > p_in_time + v_limit then v_requested := null; end if;

  select array_agg(distinct lpad(id, width, '0')) into v_ids
  from (
    select ltrim(regexp_replace(raw.value, '[^0-9]', '', 'g'), '0') as id
    from (
      select v_request.biometric_id as value
      union all
      select enrolment.enrolment_id from public.biometric_enrolments enrolment
      where enrolment.company_id = v_request.company_id
        and enrolment.effective_from <= v_request.attendance_date
        and (enrolment.effective_to is null or enrolment.effective_to >= v_request.attendance_date)
        and (
          (enrolment.account_id = v_request.profile_id and enrolment.profile_type = v_request.profile_type)
          or (v_request.profile_type = 'employee' and enrolment.employee_id = v_request.profile_id)
          or (v_request.profile_type = 'contractor' and enrolment.contractor_id = v_request.profile_id)
        )
    ) raw
  ) ids cross join lateral generate_series(length(id), 20) width where id <> '';

  select min(punch.punch_time), max(punch.punch_time) into v_first, v_last
  from public.attendance_punches punch
  where punch.company_id = v_request.company_id
    and punch.punch_date = v_request.attendance_date
    and punch.calculated
    and punch.enrolment_id = any (v_ids)
    and (
      coalesce(punch.account_id, punch.employee_id, punch.contractor_id, punch.field_executive_id) is null
      or v_request.profile_id in (punch.account_id, punch.employee_id, punch.contractor_id, punch.field_executive_id)
    )
    -- A punch on the next calendar day closes this shift only within the longest allowed shift.
    and (
      (punch.punch_time at time zone 'Asia/Kolkata')::date = v_request.attendance_date
      or punch.punch_time <= p_in_time + v_limit
    );

  -- Correcting or excusing an IN: the first punch is that IN, never the OUT.
  if v_last <= p_in_time or (v_request.reason_code <> 'missed_in' and v_last = v_first) then v_last := null; end if;
  return greatest(v_requested, v_last);
end;
$function$;

create or replace function public.hr_regularization_day_missing_out(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1 from public.attendance_daily daily
    where daily.manual_in_request_id = p_request_id and daily.in_time is not null and daily.out_time is null
  );
$function$;

create or replace function public.hr_refresh_regularized_out(p_company_id uuid, p_enrolment_id text, p_date date)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_day record;
  v_out timestamptz;
  v_id text := ltrim(p_enrolment_id, '0');
  v_ids text[] := array(select lpad(v_id, width, '0') from generate_series(greatest(length(v_id), 1), 20) width);
begin
  for v_day in
    select daily.id, daily.in_time, daily.out_time, request.id as request_id,
      public.hr_regularization_requested_out(request.attendance_date, request.requested_in_time, request.requested_out_time) as requested_out
    from public.attendance_daily daily
    join public.attendance_regularization_requests request on request.id = daily.manual_in_request_id
    where daily.company_id = p_company_id
      and daily.punch_date = p_date
      and daily.enrolment_id = any (v_ids)
      and request.status = 'approved'
      and request.request_kind is null
      and request.reason_code in ('missed_in', 'incorrect_in', 'late_in_permission')
      and (daily.manual_out_request_id is null or daily.manual_out_request_id = request.id)
    for update of daily
  loop
    -- An OUT that someone set by hand is neither punch-derived nor the one on the request: leave it.
    if v_day.out_time is not null and v_day.out_time is distinct from v_day.requested_out
       and not exists (select 1 from public.attendance_daily where id = v_day.id and out_source = 'biometric') then
      continue;
    end if;
    v_out := public.hr_regularization_actual_out(v_day.request_id, v_day.in_time);
    if v_out is not distinct from v_day.out_time then continue; end if;
    update public.attendance_daily
    set out_time = v_out,
        work_minutes = greatest(0, coalesce(floor(extract(epoch from (v_out - v_day.in_time)) / 60)::integer, 0)),
        punch_count = case when v_out is null then 1 else greatest(punch_count, 2) end,
        out_source = case when v_out is null then null else 'biometric' end,
        manual_out_request_id = null,
        manual_out_approved_by = null,
        manual_out_approver_name = null,
        manual_out_approved_at = null,
        updated_at = now()
    where id = v_day.id;
  end loop;
end;
$function$;

create or replace function public.hr_complete_regularized_day_after_punch()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if tg_op = 'UPDATE'
     and (new.calculated, new.punch_time, new.punch_date, ltrim(new.enrolment_id, '0'))
       is not distinct from (old.calculated, old.punch_time, old.punch_date, ltrim(old.enrolment_id, '0')) then
    return null;
  end if;
  -- Storing the punch always comes first: a locked payroll day must not reject it.
  begin
    perform public.hr_refresh_regularized_out(new.company_id, new.enrolment_id, new.punch_date);
    if tg_op = 'UPDATE' and (old.punch_date, ltrim(old.enrolment_id, '0')) is distinct from (new.punch_date, ltrim(new.enrolment_id, '0')) then
      perform public.hr_refresh_regularized_out(old.company_id, old.enrolment_id, old.punch_date);
    end if;
  exception when others then
    raise warning 'Regularized day was not completed from punch %: %', new.id, sqlerrm;
  end;
  return null;
end;
$function$;

drop trigger if exists attendance_punches_complete_regularized_day on public.attendance_punches;
create trigger attendance_punches_complete_regularized_day
  after insert or update of calculated, punch_time, punch_date, enrolment_id on public.attendance_punches
  for each row execute function public.hr_complete_regularized_day_after_punch();

CREATE OR REPLACE FUNCTION public.hr_review_attendance_regularization(p_company_id uuid, p_request_id uuid, p_decision text, p_review_remarks text, p_reviewer_id uuid, p_reviewer_name text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_request public.attendance_regularization_requests%rowtype;
  v_enrolment public.biometric_enrolments%rowtype;
  v_station_code text;
  v_in_time timestamptz;
  v_out_time timestamptz;
  v_work_minutes integer;
  v_out_from_punch boolean := false;
  v_manual_out boolean;
begin
  if p_decision not in ('approved', 'returned', 'rejected') then
    raise exception 'Decision must be approved, returned or rejected.';
  end if;

  select * into v_request
  from public.attendance_regularization_requests request
  where request.id = p_request_id
    and request.company_id = p_company_id
    and request.request_kind is null
    and (
      request.status = 'pending_hr'
      or (
        request.status = 'pending'
        and not exists (
          select 1 from public.attendance_regularization_approval_steps step
          where step.request_id = request.id
        )
      )
    )
  for update;
  if not found then
    raise exception 'Regularization request is not awaiting HR finalization.';
  end if;

  -- Return and reject only update workflow status. Do not touch enrolments.
  if p_decision in ('returned', 'rejected') then
    update public.attendance_regularization_requests
    set status = p_decision,
        review_remarks = nullif(btrim(p_review_remarks), ''),
        reviewed_by = p_reviewer_id,
        reviewed_at = now(),
        updated_at = now()
    where id = v_request.id;

    update public.attendance_regularization_approval_steps
    set status = 'skipped',
        decision_note = coalesce(nullif(btrim(p_review_remarks), ''), decision_note),
        decided_at = coalesce(decided_at, now()),
        updated_at = now()
    where company_id = p_company_id
      and request_id = v_request.id
      and status in ('pending', 'queued');

    return p_decision;
  end if;

  select * into v_enrolment
  from public.biometric_enrolments enrolment
  where enrolment.company_id = p_company_id
    and (
      (enrolment.account_id = v_request.profile_id and enrolment.profile_type = v_request.profile_type)
      or (v_request.profile_type = 'employee' and enrolment.employee_id = v_request.profile_id)
      or (v_request.profile_type = 'contractor' and enrolment.contractor_id = v_request.profile_id)
      or (
        nullif(btrim(coalesce(v_request.biometric_id, '')), '') is not null
        and regexp_replace(enrolment.enrolment_id, '[^0-9]', '', 'g')
          = regexp_replace(v_request.biometric_id, '[^0-9]', '', 'g')
      )
      or (
        nullif(btrim(coalesce(v_request.dropx_id, '')), '') is not null
        and upper(btrim(enrolment.enrolment_id)) = upper(btrim(v_request.dropx_id))
      )
    )
  order by
    case
      when enrolment.account_id = v_request.profile_id and enrolment.profile_type = v_request.profile_type then 0
      when v_request.profile_type = 'employee' and enrolment.employee_id = v_request.profile_id then 1
      when v_request.profile_type = 'contractor' and enrolment.contractor_id = v_request.profile_id then 1
      else 2
    end,
    case when enrolment.effective_from <= v_request.attendance_date
      and (enrolment.effective_to is null or enrolment.effective_to >= v_request.attendance_date) then 0 else 1 end,
    enrolment.effective_from desc,
    enrolment.created_at desc
  limit 1;
  if not found then
    raise exception 'No biometric enrolment is configured for this person.';
  end if;

  select station_code into v_station_code
  from public.stations where id = v_enrolment.location_id;
  v_in_time := (v_request.attendance_date + v_request.requested_in_time) at time zone 'Asia/Kolkata';
  v_out_time := (v_request.attendance_date + v_request.requested_out_time) at time zone 'Asia/Kolkata';
  if v_out_time <= v_in_time then v_out_time := v_out_time + interval '1 day'; end if;
  -- An IN-only correction never states an OUT: take it from the actual punches.
  if v_request.reason_code in ('missed_in', 'incorrect_in', 'late_in_permission') then
    v_out_time := public.hr_regularization_actual_out(v_request.id, v_in_time);
    v_out_from_punch := v_out_time is not null and v_out_time is distinct from
      public.hr_regularization_requested_out(v_request.attendance_date, v_request.requested_in_time, v_request.requested_out_time);
  end if;
  v_manual_out := v_out_time is not null and not v_out_from_punch;
  v_work_minutes := greatest(0, coalesce(floor(extract(epoch from (v_out_time - v_in_time)) / 60)::integer, 0));

  insert into public.attendance_daily (
    company_id, enrolment_id, employee_id, employee_code, station_code,
    punch_date, in_time, out_time, punch_count, work_minutes, status, remark,
    updated_at, worker_type, field_executive_id, location_id, worker_name,
    in_source, out_source, manual_in_request_id, manual_out_request_id,
    manual_in_approved_by, manual_out_approved_by,
    manual_in_approver_name, manual_out_approver_name,
    manual_in_approved_at, manual_out_approved_at
  ) values (
    p_company_id, v_enrolment.enrolment_id,
    case when v_request.profile_type = 'employee' then v_request.profile_id else null end,
    v_request.dropx_id, v_station_code,
    v_request.attendance_date, v_in_time, v_out_time, case when v_out_time is null then 1 else 2 end, v_work_minutes, 'P',
    'Attendance regularized: ' || replace(v_request.reason_code, '_', ' '),
    now(), v_enrolment.worker_type,
    case when v_request.profile_type = 'field_executive' then v_request.profile_id else null end,
    v_enrolment.location_id, v_request.full_name,
    'manual_regularization',
    case when v_manual_out then 'manual_regularization' when v_out_from_punch then 'biometric' end,
    v_request.id, case when v_manual_out then v_request.id end,
    p_reviewer_id, case when v_manual_out then p_reviewer_id end,
    p_reviewer_name, case when v_manual_out then p_reviewer_name end,
    now(), case when v_manual_out then now() end
  )
  on conflict (enrolment_id, punch_date) do update set
    company_id = excluded.company_id,
    employee_id = coalesce(attendance_daily.employee_id, excluded.employee_id),
    employee_code = coalesce(excluded.employee_code, attendance_daily.employee_code),
    station_code = coalesce(excluded.station_code, attendance_daily.station_code),
    in_time = excluded.in_time,
    out_time = excluded.out_time,
    punch_count = case when excluded.out_time is null then 1 else greatest(attendance_daily.punch_count, 2) end,
    work_minutes = excluded.work_minutes,
    status = 'P',
    remark = excluded.remark,
    updated_at = now(),
    worker_type = coalesce(attendance_daily.worker_type, excluded.worker_type),
    field_executive_id = coalesce(attendance_daily.field_executive_id, excluded.field_executive_id),
    location_id = coalesce(excluded.location_id, attendance_daily.location_id),
    worker_name = coalesce(excluded.worker_name, attendance_daily.worker_name),
    in_source = 'manual_regularization',
    out_source = excluded.out_source,
    manual_in_request_id = excluded.manual_in_request_id,
    manual_out_request_id = excluded.manual_out_request_id,
    manual_in_approved_by = excluded.manual_in_approved_by,
    manual_out_approved_by = excluded.manual_out_approved_by,
    manual_in_approver_name = excluded.manual_in_approver_name,
    manual_out_approver_name = excluded.manual_out_approver_name,
    manual_in_approved_at = excluded.manual_in_approved_at,
    manual_out_approved_at = excluded.manual_out_approved_at;
  -- A regularized week off or holiday earns its comp-off now, not only if the
  -- nightly job (4-day lookback) still reaches the date. Only while the date's
  -- month is open (close day of next month): the week-off lapse job runs once,
  -- the day after close, so a later credit would never lapse.
  if v_request.profile_type in ('employee', 'contractor')
     and (timezone('Asia/Kolkata', now()))::date
       <= (date_trunc('month', v_request.attendance_date) + interval '1 month - 1 day')::date
          + coalesce((select s.regularization_close_day from public.hr_company_settings s where s.company_id = p_company_id), 0)
  then
    perform public.hr_accrue_comp_off_for_date(v_request.attendance_date, p_company_id, v_request.profile_type, v_request.profile_id);
  end if;

  update public.attendance_regularization_requests
  set status = p_decision,
      review_remarks = nullif(btrim(p_review_remarks), ''),
      reviewed_by = p_reviewer_id,
      reviewed_at = now(),
      updated_at = now()
  where id = v_request.id;
  return p_decision;
end;
$function$;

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

revoke all on function public.hr_regularization_requested_out(date, time, time) from public, anon, authenticated;
grant execute on function public.hr_regularization_requested_out(date, time, time) to service_role;
revoke all on function public.hr_regularization_actual_out(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.hr_regularization_actual_out(uuid, timestamptz) to service_role;
revoke all on function public.hr_regularization_day_missing_out(uuid) from public, anon, authenticated;
grant execute on function public.hr_regularization_day_missing_out(uuid) to service_role;
revoke all on function public.hr_refresh_regularized_out(uuid, text, date) from public, anon, authenticated;
grant execute on function public.hr_refresh_regularized_out(uuid, text, date) to service_role;
revoke all on function public.hr_complete_regularized_day_after_punch() from public, anon, authenticated;
grant execute on function public.hr_complete_regularized_day_after_punch() to service_role;
