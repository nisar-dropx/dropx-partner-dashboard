-- Offboard Ramesh (Regional Manager, Amazon Now / Dark Store).
-- Today (2026-12-01) is his last day.
--
-- What this does:
--   1. Redirect all Dark Store City Manager solid-line reports currently pointing
--      at Ramesh's assignment to point at Abdul (National Head) instead.
--      This matches the existing DS fallback: City → NH when no RM sits between them.
--   2. Strip Ramesh's NOW station scope from his OpsPulse memberships so he no longer
--      appears as a valid scoped RM on any active routing lookup.
--   3. Reroute pending hr_roster_plans currently in Ramesh's approval box to Abdul.
--   4. Reroute open payment_requests currently sitting with Ramesh to Abdul.
--
-- Does NOT touch:
--   - Last Mile (CLM/AOM/HLM) reporting lines or approval steps.
--   - Ujjal/Inayath fleet approvals (already handled 2026-10-31).
--   - Any completed, rejected, paid or cancelled records.
--   - Historical approval rows (preserved for audit).
--
-- Dry-run: wrap in a transaction and rollback to verify notices.
-- Apply:   commit.
begin;

do $$
declare
  company       uuid := '43866344-b550-4e8a-9a2d-9d23f3d8a997';
  today         date := (timezone('Asia/Kolkata', now()))::date;

  ramesh_person uuid;
  ramesh_user   uuid;
  ramesh_assign uuid;

  abdul_person  uuid;
  abdul_user    uuid;
  abdul_assign  uuid;

  now_ids       uuid[];
  city_rec      record;
  n             int;
begin

  -- ── Resolve Ramesh ────────────────────────────────────────────────────────
  select p.id into ramesh_person
  from public.hr_people p
  join public.hr_engagements e
    on e.person_id = p.id and e.company_id = company
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  join public.designations d on d.id = a.designation_id and d.company_id = company
  where p.company_id = company
    and p.status = 'active'
    and upper(p.display_name) like 'RAMESH%'
    and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
      ~ '(^| )(RM|REGIONAL MANAGER|REGIONAL HEAD)( |$)'
    and e.status = 'active'
    and e.start_date <= today and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)
  order by p.display_name
  limit 1;
  if ramesh_person is null then
    raise exception 'Active Regional Manager People record for Ramesh not found';
  end if;

  select l.user_id into ramesh_user
  from public.hr_user_person_links l
  join public.profiles pr on pr.id = l.user_id and pr.company_id = company and pr.is_active
  where l.company_id = company and l.person_id = ramesh_person and l.status = 'active'
  order by l.created_at limit 1;

  select a.id into ramesh_assign
  from public.hr_engagements e
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  join public.designations d on d.id = a.designation_id
  where e.company_id = company and e.person_id = ramesh_person and e.status = 'active'
    and e.start_date <= today and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)
    and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
      ~ '(^| )(RM|REGIONAL MANAGER|REGIONAL HEAD)( |$)'
  order by a.effective_from desc limit 1;
  if ramesh_assign is null then
    raise exception 'Active RM work assignment for Ramesh not found';
  end if;

  raise notice 'Ramesh: person=% user=% assignment=%', ramesh_person, ramesh_user, ramesh_assign;

  -- ── Resolve Abdul (National Head) ─────────────────────────────────────────
  select p.id into abdul_person
  from public.hr_people p
  join public.hr_engagements e
    on e.person_id = p.id and e.company_id = company
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  join public.designations d on d.id = a.designation_id and d.company_id = company
  where p.company_id = company
    and p.status = 'active'
    and upper(p.display_name) like '%ABDUL%'
    and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
      ~ '(^| )(NH|NATIONAL HEAD)( |$)'
    and e.status = 'active'
    and e.start_date <= today and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)
  order by p.display_name
  limit 1;
  if abdul_person is null then
    raise exception 'Active National Head People record for Abdul not found';
  end if;

  select l.user_id into abdul_user
  from public.hr_user_person_links l
  join public.profiles pr on pr.id = l.user_id and pr.company_id = company and pr.is_active
  where l.company_id = company and l.person_id = abdul_person and l.status = 'active'
  order by l.created_at limit 1;
  if abdul_user is null then
    raise exception 'Abdul has no active OpsPulse user link';
  end if;

  select a.id into abdul_assign
  from public.hr_engagements e
  join public.hr_work_assignments a
    on a.engagement_id = e.id and a.company_id = company and a.is_primary
  join public.designations d on d.id = a.designation_id
  where e.company_id = company and e.person_id = abdul_person and e.status = 'active'
    and e.start_date <= today and (e.end_date is null or e.end_date >= today)
    and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)
    and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
      ~ '(^| )(NH|NATIONAL HEAD)( |$)'
  order by a.effective_from desc limit 1;
  if abdul_assign is null then
    raise exception 'Active NH work assignment for Abdul not found';
  end if;

  raise notice 'Abdul: person=% user=% assignment=%', abdul_person, abdul_user, abdul_assign;

  -- ── All Amazon Now / Dark Store station ids ────────────────────────────────
  select array_agg(s.id order by s.station_code)
  into now_ids
  from public.stations s
  left join public.location_models m on m.id = s.location_model_id
  left join public.providers pr on pr.id = s.provider_id
  where s.company_id = company
    and s.is_active
    and coalesce(s.hide_from_location_list, false) is not true
    and coalesce(s.is_ho, false) is not true
    and (
      upper(coalesce(m.code, '')) in ('NOW', 'AMAZON NOW')
      or upper(coalesce(m.name, '')) like '%AMAZON NOW%'
      or (upper(coalesce(pr.name, pr.code, '')) like '%AMAZON%'
          and upper(coalesce(m.code, '')) = 'NOW')
    );

  if now_ids is null or cardinality(now_ids) = 0 then
    raise exception 'No Amazon Now / Dark Store stations found';
  end if;
  raise notice 'NOW stations found: %', cardinality(now_ids);

  -- ── 1) Redirect Dark Store City Manager reporting lines ───────────────────
  -- Any active CTM whose solid-line primary manager is Ramesh's assignment
  -- gets redirected to Abdul's assignment instead.
  -- Last Mile CLM/AOM lines are unaffected (they don't have CTM designation).
  for city_rec in
    select distinct p.display_name, a.id as assignment_id
    from public.hr_work_assignments a
    join public.hr_engagements e
      on e.id = a.engagement_id and e.company_id = company and e.status = 'active'
     and e.start_date <= today and (e.end_date is null or e.end_date >= today)
    join public.hr_people p on p.id = e.person_id and p.company_id = company and p.status = 'active'
    join public.designations d on d.id = a.designation_id and d.company_id = company
    join public.hr_reporting_relationships r
      on r.subject_assignment_id = a.id
     and r.company_id = company
     and r.is_primary
     and r.relationship_type = 'solid_line'
     and r.effective_from <= today
     and (r.effective_to is null or r.effective_to >= today)
     and r.manager_assignment_id = ramesh_assign
    where a.company_id = company
      and a.is_primary
      and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)
      and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
        ~ '(^| )(CITY MANAGER|CITY HEAD|CTM|CM)( |$)'
      and upper(regexp_replace(concat_ws(' ', d.code, d.name), '[^A-Za-z0-9]+', ' ', 'g'))
        !~ '(^| )(CLM|CLUSTER)( |$)'
  loop
    update public.hr_reporting_relationships
    set manager_assignment_id = abdul_assign,
        updated_at = now()
    where company_id = company
      and subject_assignment_id = city_rec.assignment_id
      and is_primary
      and relationship_type = 'solid_line'
      and effective_from <= today
      and (effective_to is null or effective_to >= today)
      and manager_assignment_id = ramesh_assign;
    get diagnostics n = row_count;
    raise notice 'City Manager % → Abdul (NH): % row(s)', city_rec.display_name, n;
  end loop;

  -- ── 2) Strip Ramesh's NOW station scope ───────────────────────────────────
  -- Remove all NOW station ids from his OpsPulse memberships so no routing
  -- lookup resolves him as a valid scoped RM going forward.
  update public.company_product_memberships m
  set location_scope_ids = (
        select coalesce(array_agg(loc order by loc), '{}'::uuid[])
        from unnest(coalesce(m.location_scope_ids, '{}'::uuid[])) as loc
        where loc != all(now_ids)
      ),
      updated_at = now()
  where m.company_id = company
    and m.user_id = ramesh_user
    and m.product_code = 'operations'
    and m.is_active
    and m.has_all_location_access is not true
    and m.location_scope_ids && now_ids;
  get diagnostics n = row_count;
  raise notice 'Ramesh OpsPulse memberships NOW scope cleared: %', n;

  -- ── 3) Pending roster plans in Ramesh's approval box ─────────────────────
  -- Covers plans currently awaiting Ramesh as the designated approver.
  -- Only Dark Store stations (now_ids) to avoid touching Last Mile plans.
  update public.hr_roster_plans
  set approver_user_id = abdul_user,
      updated_at = now()
  where company_id = company
    and status = 'pending_approval'
    and approver_user_id = ramesh_user
    and location_id = any(now_ids);
  get diagnostics n = row_count;
  raise notice 'hr_roster_plans remapped to Abdul: %', n;

  -- Also redirect any approval step rows still pointing at Ramesh for these plans.
  update public.hr_roster_approval_steps s
  set approver_user_id = abdul_user,
      updated_at = now()
  from public.hr_roster_plans p
  where p.id = s.plan_id
    and p.company_id = company
    and p.location_id = any(now_ids)
    and p.status = 'pending_approval'
    and s.approver_user_id = ramesh_user
    and s.status in ('pending', 'waiting');
  get diagnostics n = row_count;
  raise notice 'hr_roster_approval_steps remapped to Abdul: %', n;

  -- ── 4) Open payment_requests currently with Ramesh (DS scope only) ────────
  -- Only requests whose station is an Amazon Now station to avoid touching LM.
  -- Keeps historical approval records intact; updates only the live routing fields.
  update public.payment_requests r
  set current_approver_user_id = abdul_user,
      approval_routing_reason = case
        when coalesce(r.approval_routing_reason, '') = '' then
          'Ramesh offboarded 2026-12-01; DS approvals remapped to Abdul (NH)'
        else
          r.approval_routing_reason || ' · Ramesh offboarded 2026-12-01; DS approvals remapped to Abdul (NH)'
      end,
      updated_at = now()
  where r.company_id = company
    and r.current_approver_user_id = ramesh_user
    and r.location_id = any(now_ids)
    and lower(coalesce(r.status, '')) not in ('paid', 'rejected', 'cancelled', 'processed')
    and upper(coalesce(r.approval_status, '')) not in ('REJECTED', 'CANCELLED', 'PROCESSED', 'PAID', 'FINAL_APPROVED');
  get diagnostics n = row_count;
  raise notice 'payment_requests (DS) remapped to Abdul: %', n;

  raise notice 'Done. Verify notices above before committing.';
end $$;

-- Change to COMMIT when satisfied with the notices.
rollback;
