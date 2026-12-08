-- Expiry-removed: only nag hourly 06:00–10:00 IST, then stop.
-- All-day hourly reminders (04:00–23:00) were still firing into the afternoon.

update public.report_bot_schedules as s
set
  due_time = '10:00',
  reminder_times = array['06:00','07:00','08:00','09:00','10:00']::text[],
  stop_when_received = true,
  updated_at = timezone('utc', now())
from public.report_bot_report_types as t
where s.report_type_id = t.id
  and t.slug = 'expiry-removed'
  and (
    s.due_time is distinct from '10:00'
    or s.reminder_times is distinct from array['06:00','07:00','08:00','09:00','10:00']::text[]
    or s.stop_when_received is distinct from true
  );

-- Drop already-queued afternoon/evening expiry nags so groups stop getting them today.
update public.report_bot_outbox
set
  status = 'cancelled',
  status_reason = 'Expiry reminders limited to 06:00–10:00 IST hourly.',
  locked_until = null,
  updated_at = timezone('utc', now())
where status = 'pending'
  and kind in ('reminder', 'followup')
  and body = 'Expiry removed? Share dashboard screenshot';
