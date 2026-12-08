-- Station-level Executive Reconciliation stage clocks for EOD war-room nags.
-- After cash sheet submit → 30m → driver validation nag.
-- After driver validation clear → 30m → deposit & summary nag.
-- final_submitted tracks day-closure final submit so pending KPIs update correctly.

alter table public.cod_eod_alert_state
  add column if not exists cash_submitted_at timestamptz,
  add column if not exists driver_cleared_at timestamptz,
  add column if not exists last_driver_validation_alert_at timestamptz,
  add column if not exists driver_validation_alert_count integer not null default 0,
  add column if not exists last_deposit_summary_alert_at timestamptz,
  add column if not exists deposit_summary_alert_count integer not null default 0,
  add column if not exists cash_submission_status text,
  add column if not exists driver_check_status text,
  add column if not exists deposit_check_status text,
  add column if not exists final_submitted boolean not null default false,
  add column if not exists final_submitted_at timestamptz;

comment on column public.cod_eod_alert_state.cash_submitted_at is
  'First observed cash-sheet submit time from cod_day_closures.validation_snapshot.cash_submission.';
comment on column public.cod_eod_alert_state.driver_cleared_at is
  'First observed driver validation Passed / Exception approved time.';
comment on column public.cod_eod_alert_state.final_submitted is
  'True when cod_day_closures.is_final_submitted for the station/day.';
