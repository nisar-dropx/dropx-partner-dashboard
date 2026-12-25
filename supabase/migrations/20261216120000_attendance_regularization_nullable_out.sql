-- Allow IN-only corrections while the OUT punch is still missing (shift open
-- or never punched out). DropX One already sends null for requested_out_time
-- in that case; the column NOT NULL rejected the insert and the UI only showed
-- a generic submit failure.

begin;

alter table public.attendance_regularization_requests
  alter column requested_out_time drop not null;

commit;
