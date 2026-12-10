-- Location Integrity dashboard toggle.
-- A new, HR/leadership-only visibility dashboard that shows which employees
-- are outside the station geofence beyond a threshold.  Separate from the
-- existing outside_station_tracking_enabled flag (which controls punch-flagging
-- and worker app behaviour) so the two can be turned on independently.
begin;

alter table public.hr_company_settings
  add column if not exists location_integrity_enabled boolean not null default false;

comment on column public.hr_company_settings.location_integrity_enabled is
  'When true, the Location Integrity dashboard is visible to roles that hold the
  location_integrity page permission.  Operates silently — no employee notifications
  are triggered by this feature.  Default off.';

commit;
