-- The heartbeat route inserts flag_type = 'outside_station_over_limit' but that
-- value was missing from the original attendance_integrity_flags_type_check
-- constraint (scripts/attendance_gps_integrity_v1.sql only listed
-- outside_geofence_gt_2h and outside_geofence_punch for continuous-outside cases).
-- This would cause every outside-station heartbeat flag insert to fail with a
-- constraint violation.  Drop and recreate to add the missing value.
begin;

alter table public.attendance_integrity_flags
  drop constraint if exists attendance_integrity_flags_type_check;

alter table public.attendance_integrity_flags
  add constraint attendance_integrity_flags_type_check check (
    flag_type in (
      'outside_geofence_punch',
      'outside_geofence_gt_2h',
      'outside_station_over_limit',
      'biometric_phone_mismatch',
      'integrity_risk',
      'forgot_punch_out',
      'pending_selfie_punch'
    )
  );

commit;
