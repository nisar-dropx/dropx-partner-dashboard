-- Offboard VISHAL MURALI (D1018 / 500832) — Last Mile Cluster Manager.
-- Today (2026-12-10) is his last day.
--
-- What this does:
--   1. Redirect all solid-line reports under Vishal's assignment to Inayath (HLM).
--   2. Strip Vishal's station scope from his OpsPulse memberships.
--   3. Remap pending hr_roster_plans in Vishal's box to Inayath.
--   4. Remap pending hr_roster_approval_steps still pointing at Vishal to Inayath.
--   5. Remap open payment_requests currently sitting with Vishal to Inayath.
--   6. Remap pending hr_expense_claim_request_assignees to Inayath.
--   7. Retarget any future auto-delegations that still name Vishal as the delegate.
--   8. Deactivate Vishal's non-fleet product memberships (fleet untouched — handled 2026-10-31).
--
-- Does NOT touch:
--   - Completed, rejected, paid, cancelled or processed records.
--   - Fleet or Dark Store approval chains.
--   - Historical approval event rows (preserved for audit).
--
-- Reverse: When a new Cluster Manager joins for Vishal's stations, create a
--   new OpsPulse membership for them scoped to those stations and update the
--   payment_head_approval_steps candidates if the CLM role was listed there.
--   The reconciler will auto-heal in-flight requests on the next cron tick.
--
-- Dry-run: change COMMIT → ROLLBACK at the bottom to verify notices only.
-- Apply:   COMMIT.
begin;

do $$
declare
  company uuid := '43866344-b550-4e8a-9a2d-9d23f3d8a997';
  today   date := (timezone('Asia/Kolkata', now()))::date;

  vishal_person uuid;
  vishal_user   uuid;
  vishal_assign uuid;

  inayath_person uuid := 'b0c2aa8c-a99f-441d-9f7d-6a89ecb1f821'; -- INAYATH SHAIK
  inayath_user   uuid := '2b2310ce-ffef-4b6c-8386-00a77dd724b7';
  inayath_assign uuid;

  sub_rec record;
  n int;
  reason text := 'Vishal Murali (D1018) offboarded 2026-12-10; CLM approvals remapped to Inayath (HLM)';
begin

  -- ── Resolve Vishal via employees.employee_code ───────────────────────────
  -- employee_code lives on the employees table; hr_engagements.employee_id links them.
  select p.id into vishal_person
  from public.employees emp
  join public.hr_engagements e on e.employee_id = emp.id and e.company_id = company
  join public.hr_people p on p.id = e.person_id and p.company_id = company and p.status = 'active'
  where emp.company_id = company
    and upper(coalesce(emp.employee_code, '')) in ('D1018', '500832')
  order by p.created_at
  limit 1;

  if vishal_person is null then
    -- Fallback: match by display name on hr_people
    select p.id into vishal_person
    from public.hr_people p
    where p.company_id = company
      and p.status = 'active'
      and upper(p.display_name) like '%VISHAL%MURALI%'
    order by p.display_name
    limit 1;
  end if;

  if vishal_person is null then
    raise exception 'Active People record for Vishal Murali (D1018) not found';
  end if;

  select l.user_id into vishal_user
  from public.hr_user_person_links l
  join public.profiles pr on pr.id = l.user_id and pr.company_id = company and pr.is_active
  where l.company_id = company and l.person_id = vishal_person and l.status = 'active'
  order by l.created_at limit 1;

  if vishal_user is null then
    raise exception 'No active portal user linked to Vishal Murali (D1018)';
  end if;

  -- Active primary work assignment (CLM/AOM/any designation)
  select a.id into vishal_assign
  from public.hr_engagements e
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  where e.company_id = company
    and e.person_id = vishal_person
    and e.status = 'active'
    and e.start_date <= today
    and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today
    and (a.effective_to is null or a.effective_to >= today)
  order by a.effective_from desc
  limit 1;

  raise notice 'Vishal: person=% user=% assignment=%', vishal_person, vishal_user, vishal_assign;

  -- ── Resolve Inayath's current primary assignment ──────────────────────────
  select a.id into inayath_assign
  from public.hr_engagements e
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  where e.company_id = company
    and e.person_id = inayath_person
    and e.status = 'active'
    and e.start_date <= today
    and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today
    and (a.effective_to is null or a.effective_to >= today)
  order by a.effective_from desc
  limit 1;

  if inayath_assign is null then
    raise exception 'Active primary assignment for Inayath not found';
  end if;

  raise notice 'Inayath: person=% user=% assignment=%', inayath_person, inayath_user, inayath_assign;

  -- ── Vishal's station scope ────────────────────────────────────────────────
  select array_agg(distinct loc order by loc)
  into vishal_stations
  from public.company_product_memberships m
  cross join unnest(coalesce(m.location_scope_ids, '{}'::uuid[])) as loc
  where m.company_id = company
    and m.user_id = vishal_user
    and m.is_active
    and m.has_all_location_access is not true;

  -- ── 1) Redirect solid-line reports under Vishal's assignment ─────────────
  -- Anyone whose current primary solid-line manager is Vishal → Inayath.
  if vishal_assign is not null then
    for sub_rec in
      select distinct p.display_name, a.id as assignment_id
      from public.hr_work_assignments a
      join public.hr_engagements e
        on e.id = a.engagement_id and e.company_id = company and e.status = 'active'
       and e.start_date <= today and (e.end_date is null or e.end_date >= today)
      join public.hr_people p on p.id = e.person_id and p.company_id = company and p.status = 'active'
      join public.hr_reporting_relationships r
        on r.subject_assignment_id = a.id
       and r.company_id = company
       and r.is_primary
       and r.relationship_type = 'solid_line'
       and r.effective_from <= today
       and (r.effective_to is null or r.effective_to >= today)
       and r.manager_assignment_id = vishal_assign
      where a.company_id = company
        and a.is_primary
        and a.effective_from <= today
        and (a.effective_to is null or a.effective_to >= today)
    loop
      update public.hr_reporting_relationships
      set manager_assignment_id = inayath_assign,
          updated_at = now()
      where company_id = company
        and subject_assignment_id = sub_rec.assignment_id
        and is_primary
        and relationship_type = 'solid_line'
        and effective_from <= today
        and (effective_to is null or effective_to >= today)
        and manager_assignment_id = vishal_assign;
      get diagnostics n = row_count;
      raise notice 'Reporting line % → Inayath: % row(s)', sub_rec.display_name, n;
    end loop;
  else
    raise notice 'No active work assignment for Vishal — skipping reporting-line remap';
  end if;

  -- ── 2) Deactivate Vishal's Operations/People memberships ─────────────────
  -- Fleet was already handled 2026-10-31 (Ujjal→Inayath); leave that untouched.
  update public.company_product_memberships
  set location_scope_ids = '{}'::uuid[],
      is_active = false,
      updated_at = now()
  where company_id = company
    and user_id = vishal_user
    and is_active
    and product_code not in ('fleet');
  get diagnostics n = row_count;
  raise notice 'Vishal non-fleet product memberships deactivated: %', n;

  -- ── 3) Pending roster plans in Vishal's approval box ─────────────────────
  update public.hr_roster_plans
  set approver_user_id = inayath_user,
      updated_at = now()
  where company_id = company
    and status = 'pending_approval'
    and approver_user_id = vishal_user;
  get diagnostics n = row_count;
  raise notice 'hr_roster_plans remapped to Inayath: %', n;

  -- ── 4) Pending roster approval step rows ─────────────────────────────────
  update public.hr_roster_approval_steps s
  set approver_user_id = inayath_user,
      updated_at = now()
  from public.hr_roster_plans p
  where p.id = s.plan_id
    and s.company_id = company
    and p.company_id = company
    and p.status = 'pending_approval'
    and s.approver_user_id = vishal_user
    and s.status in ('pending', 'waiting');
  get diagnostics n = row_count;
  raise notice 'hr_roster_approval_steps remapped to Inayath: %', n;

  -- ── 5) Open payment_requests currently with Vishal ────────────────────────
  update public.payment_requests r
  set current_approver_user_id = inayath_user,
      approval_routing_reason = case
        when coalesce(r.approval_routing_reason, '') = '' then reason
        when position(reason in r.approval_routing_reason) > 0 then r.approval_routing_reason
        else r.approval_routing_reason || ' · ' || reason
      end,
      updated_at = now()
  where r.company_id = company
    and r.current_approver_user_id = vishal_user
    and lower(coalesce(r.status, '')) not in ('paid', 'rejected', 'cancelled', 'processed')
    and upper(coalesce(r.approval_status, '')) not in ('REJECTED', 'CANCELLED', 'PROCESSED', 'PAID', 'FINAL_APPROVED');
  get diagnostics n = row_count;
  raise notice 'payment_requests remapped to Inayath: %', n;

  -- ── 6) Expense claim request assignees ───────────────────────────────────
  update public.hr_expense_claim_request_assignees
  set approver_user_id = inayath_user,
      approver_person_id = inayath_person,
      updated_at = now()
  where company_id = company
    and approver_user_id = vishal_user
    and status = 'pending';
  get diagnostics n = row_count;
  raise notice 'hr_expense_claim_request_assignees remapped to Inayath: %', n;

  -- ── 7) Future auto-delegations naming Vishal as delegate ─────────────────
  -- Covers reportees currently on leave whose auto-cover was set to Vishal.
  -- Covers both already-active delegations and future ones (e.g. auto-cover for
  -- a reportee currently on approved leave that runs past today).
  update public.hr_approval_delegations d
  set delegate_person_id = inayath_person,
      reason = coalesce(d.reason, '') || ' · retargeted to Inayath (Vishal offboarded 2026-12-10)',
      updated_at = now()
  where d.company_id = company
    and d.delegate_person_id = vishal_person
    and d.is_active
    and (d.effective_to is null or d.effective_to >= today);
  get diagnostics n = row_count;
  raise notice 'future auto-delegations retargeted to Inayath: %', n;

  raise notice '--- Done. Review all notices above before committing. ---';
end $$;

-- Change to COMMIT when notices look correct.
rollback;
