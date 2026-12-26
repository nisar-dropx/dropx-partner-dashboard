-- Hold the Report Bot workers on one Render account until a chosen time.
-- Used when the primary account is billing-suspended and must not be selected
-- by the month-reset return. Safe to apply twice.

alter table public.render_failover_state
  add column if not exists pin_provider text,
  add column if not exists pin_until timestamptz;

alter table public.render_failover_state
  drop constraint if exists render_failover_state_pin_provider_check;

alter table public.render_failover_state
  add constraint render_failover_state_pin_provider_check
  check (pin_provider is null or pin_provider in ('A', 'B'));
