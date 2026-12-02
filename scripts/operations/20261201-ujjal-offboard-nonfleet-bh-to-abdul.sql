-- Offboard Ujjal Dutta (Business Head) from non-fleet payment approvals.
-- Fleet approvals were already remapped to Inayath on 2026-10-31.
-- Today (2026-12-01) Ujjal is fully offboarded; any open non-fleet BH requests
-- sitting in his box are moved to Abdul (National Head), who is the existing
-- NH fallback in every payment_head_approval_steps final step.
--
-- What this does:
--   1. Move open non-fleet payment_requests currently assigned to Ujjal → Abdul.
--      Scope: payment heads whose final step carries OPERATIONS_BH / OPERATIONS_NH
--      (ADHOC_DA, ADHOC_DRIVER, BROADBAND_CHARGE, CEANING_EXP, DRINKING_WATER,
--       ELECTRICITY_BILL, OFFICE_STATIONARY and any other active BH-final heads).
--      Fleet heads (VAN_FUEL, VEHICLE_SERVICE, VEHICLE_REPAIR, VAN_ADHOC) are
--      excluded — those are already with Inayath.
--   2. Deactivate Ujjal's OPERATIONS_BH portal membership so he can no longer
--      be resolved as an approver by the BH role lookup.
--
-- Does NOT touch:
--   - payment_head_approval_steps master workflow (NH is already the fallback
--     candidate in every BH step; the routing engine will resolve Abdul directly).
--   - Fleet payment heads or Inayath's FLEET_BH membership.
--   - Any completed, rejected, paid, cancelled or processed records.
--   - Historical approval snapshots (preserved for audit).
--
-- Dry-run: ends with ROLLBACK — verify notices, then change to COMMIT to apply.
begin;

do $$
declare
  company    uuid := '43866344-b550-4e8a-9a2d-9d23f3d8a997';
  ujjal      uuid := '76348675-71b5-43eb-84b3-dfa7bb260877';  -- from 20261031 script

  bh_ops     uuid := 'd3fa37d9-8c99-40f4-86cd-2aa147d2b8e7';  -- OPERATIONS_BH role id

  fleet_heads text[] := array['VAN_FUEL','VEHICLE_SERVICE','VEHICLE_REPAIR','VAN_ADHOC'];
  reason     text := 'Ujjal offboarded 2026-12-01; non-fleet BH approvals remapped to Abdul (NH)';

  today      date := (timezone('Asia/Kolkata', now()))::date;
  abdul_user uuid;
  n          int;
begin

  -- ── Resolve Abdul (National Head) ─────────────────────────────────────────
  select l.user_id into abdul_user
  from public.hr_people p
  join public.hr_engagements e
    on e.person_id = p.id and e.company_id = company
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  join public.designations d on d.id = a.designation_id and d.company_id = company
  join public.hr_user_person_links l
    on l.person_id = p.id and l.company_id = company and l.status = 'active'
  join public.profiles pr on pr.id = l.user_id and pr.company_id = company and pr.is_active
  where p.company_id = company
    and p.status = 'active'
    and upper(p.display_name) like '%ABDUL%'
    and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
      ~ '(^| )(NH|NATIONAL HEAD)( |$)'
    and e.status = 'active'
    and e.start_date <= today and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)
  order by l.created_at
  limit 1;
  if abdul_user is null then
    raise exception 'Active National Head user (Abdul) not found';
  end if;
  raise notice 'Abdul user_id=%', abdul_user;

  -- Sanity: Ujjal's user record (hardcoded from Oct 31 script, guard against typos).
  if not exists (
    select 1 from public.profiles where id = ujjal and company_id = company
  ) then
    raise exception 'Ujjal user_id % not found in profiles for this company', ujjal;
  end if;

  -- ── 1) Move open non-fleet payment_requests from Ujjal to Abdul ───────────
  update public.payment_requests r
  set current_approver_user_id = abdul_user,
      approval_routing_reason = case
        when coalesce(r.approval_routing_reason, '') = '' then reason
        when position(reason in r.approval_routing_reason) > 0 then r.approval_routing_reason
        else r.approval_routing_reason || ' · ' || reason
      end,
      updated_at = now()
  where r.company_id = company
    and r.current_approver_user_id = ujjal
    -- non-fleet heads only
    and r.payment_head_id in (
      select id from public.payment_heads
      where company_id = company
        and is_active
        and code != all(fleet_heads)
    )
    and lower(coalesce(r.status, '')) not in ('paid', 'rejected', 'cancelled', 'processed')
    and upper(coalesce(r.approval_status, ''))
      not in ('REJECTED', 'CANCELLED', 'PROCESSED', 'PAID', 'FINAL_APPROVED');
  get diagnostics n = row_count;
  raise notice 'payment_requests (non-fleet) remapped to Abdul: %', n;

  -- Also catch any requests where the BH role is still the current_approver_role
  -- and the user pointer is null / already cleared but not yet redirected to NH.
  update public.payment_requests r
  set current_approver_user_id = abdul_user,
      current_approver_role_id = (
        select id from public.user_roles
        where company_id = company and code = 'OPERATIONS_NH' and is_active
        limit 1
      ),
      current_approver_role_ids = (
        select array[id] from public.user_roles
        where company_id = company and code = 'OPERATIONS_NH' and is_active
        limit 1
      ),
      approval_routing_reason = case
        when coalesce(r.approval_routing_reason, '') = '' then reason
        when position(reason in r.approval_routing_reason) > 0 then r.approval_routing_reason
        else r.approval_routing_reason || ' · ' || reason
      end,
      updated_at = now()
  where r.company_id = company
    and r.current_approver_user_id is null
    and r.current_approver_role_id = bh_ops
    and r.payment_head_id in (
      select id from public.payment_heads
      where company_id = company and is_active and code != all(fleet_heads)
    )
    and lower(coalesce(r.status, '')) not in ('paid', 'rejected', 'cancelled', 'processed')
    and upper(coalesce(r.approval_status, ''))
      not in ('REJECTED', 'CANCELLED', 'PROCESSED', 'PAID', 'FINAL_APPROVED');
  get diagnostics n = row_count;
  raise notice 'payment_requests (non-fleet, BH role only, no user) promoted to Abdul/NH: %', n;

  -- ── 2) Deactivate Ujjal's OPERATIONS_BH portal membership ─────────────────
  update public.company_product_memberships
  set is_active = false,
      updated_at = now()
  where company_id = company
    and user_id = ujjal
    and product_code = 'operations'
    and role_id = bh_ops
    and is_active;
  get diagnostics n = row_count;
  raise notice 'Ujjal OPERATIONS_BH membership deactivated: %', n;

  raise notice 'Done. Verify counts above before committing.';
end $$;

-- Change to COMMIT when satisfied with the notices.
rollback;
