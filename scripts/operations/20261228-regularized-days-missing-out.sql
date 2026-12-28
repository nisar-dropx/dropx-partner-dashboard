-- Repair approved regularized days stored without their OUT. Run after migration
-- 20261228103000_regularization_in_only_keeps_actual_out.sql. Each statement only matches the broken state, so a
-- second run changes nothing. Preview: wrap in begin; ... rollback;

-- 1. IN-only approvals whose real OUT punch exists: Hariprasad P 18 Dec, T Suresh 4 Dec, J Vamshi 21 Dec.
select public.hr_refresh_regularized_out(daily.company_id, daily.enrolment_id, daily.punch_date)
from public.attendance_daily daily
where daily.manual_in_request_id in (
  select request.id from public.attendance_regularization_requests request
  where left(request.id::text, 8) in ('4ccb453a', '8e7ba903', '142d909f') and request.status = 'approved'
);

-- 2. IN-only approvals with no OUT punch: Ritesh Bharadwaj 2 Dec, Athul Krishnan K S 15 Dec. The only punch is the IN
--    that was corrected, so the day is a single punch for review. No OUT is invented.
update public.attendance_daily daily
set punch_count = 1, out_source = null, manual_out_request_id = null, manual_out_approved_by = null,
    manual_out_approver_name = null, manual_out_approved_at = null, updated_at = now()
from public.attendance_regularization_requests request
where request.id = daily.manual_in_request_id
  and left(request.id::text, 8) in ('ad8aab3f', '8dd284d0')
  and request.status = 'approved' and daily.out_time is null and daily.manual_out_request_id = request.id;

-- 3. Missed-both approvals later overwritten by a raw rebuild ("Single punch"): put back the approved times.
--    Dibyaranjan Das 3 and 5 Oct, Deepu Das 5 Oct.
update public.attendance_daily daily
set in_time = (request.attendance_date + request.requested_in_time) at time zone 'Asia/Kolkata',
    out_time = public.hr_regularization_requested_out(request.attendance_date, request.requested_in_time, request.requested_out_time),
    work_minutes = floor(extract(epoch from (
      public.hr_regularization_requested_out(request.attendance_date, request.requested_in_time, request.requested_out_time)
      - ((request.attendance_date + request.requested_in_time) at time zone 'Asia/Kolkata'))) / 60)::integer,
    punch_count = 2, status = 'P', remark = 'Attendance regularized: ' || replace(request.reason_code, '_', ' '), updated_at = now()
from public.attendance_regularization_requests request
where request.id = daily.manual_in_request_id
  and left(request.id::text, 8) in ('3d276ce6', 'c20f7ea3', 'c65e4d36')
  and request.status = 'approved' and request.requested_out_time is not null
  and daily.out_time is null and daily.remark = 'Single punch';

select request.full_name, daily.punch_date::text as day,
  to_char(daily.in_time at time zone 'Asia/Kolkata', 'HH24:MI') as in_time,
  to_char(daily.out_time at time zone 'Asia/Kolkata', 'HH24:MI') as out_time,
  daily.work_minutes, daily.punch_count, daily.in_source, daily.out_source, daily.remark
from public.attendance_daily daily
join public.attendance_regularization_requests request on request.id = daily.manual_in_request_id
where left(request.id::text, 8) in ('4ccb453a', '8e7ba903', '142d909f', 'ad8aab3f', '8dd284d0', '3d276ce6', 'c20f7ea3', 'c65e4d36')
order by daily.punch_date, request.full_name;
