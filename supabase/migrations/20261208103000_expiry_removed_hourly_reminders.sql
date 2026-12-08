-- Expiry-removed reminders: every 30 minutes → hourly for every group schedule.
-- Half-hour nags were flooding war rooms and saturating the WhatsApp worker
-- (Site Summary / PPI / IRT sends then timed out with 504).

update public.report_bot_schedules as s
set
  reminder_times = array[
    '04:00','05:00','06:00','07:00','08:00','09:00','10:00','11:00',
    '12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00',
    '20:00','21:00','22:00','23:00'
  ]::text[],
  updated_at = timezone('utc', now())
from public.report_bot_report_types as t
where s.report_type_id = t.id
  and t.slug = 'expiry-removed'
  and s.reminder_times is distinct from array[
    '04:00','05:00','06:00','07:00','08:00','09:00','10:00','11:00',
    '12:00','13:00','14:00','15:00','16:00','17:00','18:00','19:00',
    '20:00','21:00','22:00','23:00'
  ]::text[];

-- Drop already-queued half-hour expiry nags so groups stop getting them today.
update public.report_bot_outbox
set
  status = 'cancelled',
  status_reason = 'Expiry reminders switched from 30 min to hourly.',
  locked_until = null,
  updated_at = timezone('utc', now())
where status = 'pending'
  and kind in ('reminder', 'followup')
  and body = 'Expiry removed? Share dashboard screenshot';
