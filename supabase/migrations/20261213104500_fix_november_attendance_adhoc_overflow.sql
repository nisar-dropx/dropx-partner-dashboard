begin;
-- November 2026 workforce payout showed Configuration incomplete for 6 DAs because
-- aggregate WORK_DAYS + paid ad hoc full-day exclusions exceeded the calendar days
-- in the uploaded attendance range (workforce-payout-loader aggregateAttendanceIssue).
--
-- Paid exclusions at the attendance station (delivery van_driver / OPS work_day):
--   CHALLA MAHENDRA   XAPH  qty 29 → 28  (2026-11-09 6WUP3BA1DD, 2026-11-13 RG68KHV2FN)
--   EGA SUBRAHMANYAM  XAPH  qty 30 → 28  (2026-11-02 ZU1TROB5YJ, 2026-11-26 O7L2SC0VR7)
--   GONUPALLI MANOJ   XAPH  qty 30 → 28  (2026-11-02 4XL46QOQK2, 2026-11-11 RARXL0TMP6)
--   AKULA PRAKASH     XAPH  qty 30 → 29  (2026-11-03 R0BI6W7ULK)
--   SHAIK MUNEER      GDRD  qty 30 → 26  (2026-11-11 RGQ38SPPMF, 2026-11-15 H0CN6BTYKH,
--                                        2026-11-27 E6IWZU0O1A, 2026-11-28 RCDB4YLYFC)
--   AKHIL DAS TT      JUGD  qty 30 → 27  (2026-11-12 D6LV9GBP02, 2026-11-18 GPNNFJYNYP,
--                                        2026-11-22 XK6FRUBAQM)
-- Idempotent: never raises a quantity that is already at or below the corrected value.

update public.workforce_payout_attendance_values as a
set
  quantity = v.corrected_quantity,
  updated_at = clock_timestamp()
from (
  values
    ('ebcd30ad-fc67-44b6-9708-f5990ec2a3ac'::uuid, 28::numeric),
    ('6d38e6cf-13dd-454d-8786-99697e1bfd92'::uuid, 28::numeric),
    ('fc4e17ce-8b71-4532-8444-63713fa689c8'::uuid, 28::numeric),
    ('bc74e6f4-18be-4aa1-908b-5ecdcb579754'::uuid, 29::numeric),
    ('cb9ba76c-bbe0-4c9c-98c0-26c500f59ff3'::uuid, 26::numeric),
    ('f3bb922b-ffec-44e5-84e9-abb298237761'::uuid, 27::numeric)
) as v(id, corrected_quantity)
where a.id = v.id
  and a.company_id = '43866344-b550-4e8a-9a2d-9d23f3d8a997'
  and a.attendance_basis = 'days'
  and a.effective_from = '2026-11-01'
  and a.effective_to = '2026-11-30'
  and a.quantity > v.corrected_quantity;

do $assert$
begin
  if exists (
    select 1
    from public.workforce_payout_attendance_values a
    join (
      values
        ('ebcd30ad-fc67-44b6-9708-f5990ec2a3ac'::uuid, 28::numeric),
        ('6d38e6cf-13dd-454d-8786-99697e1bfd92'::uuid, 28::numeric),
        ('fc4e17ce-8b71-4532-8444-63713fa689c8'::uuid, 28::numeric),
        ('bc74e6f4-18be-4aa1-908b-5ecdcb579754'::uuid, 29::numeric),
        ('cb9ba76c-bbe0-4c9c-98c0-26c500f59ff3'::uuid, 26::numeric),
        ('f3bb922b-ffec-44e5-84e9-abb298237761'::uuid, 27::numeric)
    ) as v(id, corrected_quantity) on a.id = v.id
    where a.quantity > v.corrected_quantity
  ) then
    raise exception 'November attendance adhoc overflow correction did not land for every target row.';
  end if;
end
$assert$;

commit;
