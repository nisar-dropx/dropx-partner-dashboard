-- One approvals: keep requests with the current reporting manager.
-- 1. A promotion creates a new work assignment, but the team stayed linked to the
--    manager's ended one. Reimbursements then failed and routing skipped a level.
-- 2. Store Incharge, Process Expert and store housekeeping had no approval routes.
-- Safe to run more than once.

create or replace function public.hr_guard_reporting_fan_in()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_source text := coalesce(nullif(current_setting('app.people_tree_source', true), ''), 'people_tree_editor');
begin
  if v_source like 'people_tree_bulk_import:%'
     or v_source in ('inactive_manager_rollup', 'promotion_report_handover', 'people_routing_integrity_audit_20260924') then
    return null;
  end if;

  if exists (
    select 1
    from new_reporting_relationships inserted
    join public.hr_work_assignments subject
      on subject.company_id = inserted.company_id
     and subject.id = inserted.subject_assignment_id
    where inserted.relationship_type = 'solid_line'
      and inserted.is_primary = true
      and inserted.effective_from <= current_date
      and (inserted.effective_to is null or inserted.effective_to >= current_date)
    group by inserted.company_id, inserted.manager_assignment_id
    having count(*) >= 25
       and count(distinct subject.location_id) >= 4
  ) then
    raise exception 'Large cross-location reporting change blocked. Use the validated Bulk Org Chart import.';
  end if;

  return null;
end;
$function$;

-- Same person, same location: the reports continue with the current assignment.
-- A move to another location is a transfer, where handover is an explicit choice.
create or replace function public.hr_handover_reports_to_current_assignment(
  p_company_id uuid,
  p_engagement_id uuid,
  p_actor_user_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_current public.hr_work_assignments%rowtype;
  v_previous_source text := coalesce(current_setting('app.people_tree_source', true), '');
  v_changes jsonb;
  v_total integer := 0;
begin
  select assignment.* into v_current
  from public.hr_work_assignments assignment
  join public.hr_engagements engagement
    on engagement.company_id = assignment.company_id
   and engagement.id = assignment.engagement_id
   and engagement.status = 'active'
  join public.hr_people person
    on person.company_id = engagement.company_id
   and person.id = engagement.person_id
   and person.status = 'active'
  where assignment.company_id = p_company_id
    and assignment.engagement_id = p_engagement_id
    and assignment.is_primary
    and assignment.effective_from <= v_today
    and (assignment.effective_to is null or assignment.effective_to >= v_today)
    and exists (
      select 1 from public.hr_designation_mappings mapping
      where mapping.company_id = assignment.company_id
        and mapping.designation_id = assignment.designation_id
        and mapping.can_be_reporting_manager
    )
  order by assignment.effective_from desc
  limit 1;
  if v_current.id is null then return 0; end if;

  loop
    select jsonb_agg(jsonb_build_object(
      'subject_assignment_id', report.subject_assignment_id,
      'manager_assignment_id', v_current.id,
      'is_top_level', false
    )) into v_changes
    from (
      select distinct relationship.subject_assignment_id
      from public.hr_reporting_relationships relationship
      join public.hr_work_assignments previous
        on previous.company_id = relationship.company_id
       and previous.id = relationship.manager_assignment_id
      join public.hr_work_assignments subject
        on subject.company_id = relationship.company_id
       and subject.id = relationship.subject_assignment_id
      join public.hr_engagements engagement
        on engagement.company_id = subject.company_id
       and engagement.id = subject.engagement_id
       and engagement.status = 'active'
      join public.hr_people person
        on person.company_id = engagement.company_id
       and person.id = engagement.person_id
       and person.status = 'active'
      where relationship.company_id = p_company_id
        and relationship.relationship_type = 'solid_line'
        and relationship.is_primary
        and relationship.effective_from <= v_today
        and (relationship.effective_to is null or relationship.effective_to >= v_today)
        and previous.engagement_id = p_engagement_id
        and previous.id <> v_current.id
        and previous.effective_to < v_today
        and previous.location_id is not distinct from v_current.location_id
        and subject.engagement_id <> p_engagement_id
        and subject.is_primary
        and subject.effective_from <= v_today
        and (subject.effective_to is null or subject.effective_to >= v_today)
      order by relationship.subject_assignment_id
      limit 200
    ) report;
    exit when v_changes is null;

    perform set_config('app.people_tree_source', 'promotion_report_handover', true);
    v_total := v_total + public.hr_apply_reporting_manager_changes(p_company_id, p_actor_user_id, v_today, v_changes);
    perform set_config('app.people_tree_source', v_previous_source, true);
  end loop;
  return v_total;
end;
$function$;

revoke all on function public.hr_handover_reports_to_current_assignment(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.hr_handover_reports_to_current_assignment(uuid, uuid, uuid) to service_role;

create or replace function public.hr_handover_reports_after_assignment_change()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if not new.is_primary then return null; end if;
  begin
    perform public.hr_handover_reports_to_current_assignment(new.company_id, new.engagement_id, new.updated_by);
  exception when others then
    -- Never block the promotion itself; leave a trace for People to correct.
    raise warning 'Reports were not handed over for assignment %: %', new.id, sqlerrm;
    insert into public.hr_audit_log(company_id, actor_user_id, entity_type, entity_id, action, after_data)
    values (new.company_id, new.updated_by, 'work_assignment', new.id, 'report_handover_failed', jsonb_build_object('error', sqlerrm));
  end;
  return null;
end;
$function$;

revoke all on function public.hr_handover_reports_after_assignment_change() from public, anon, authenticated;

-- Deferred, so an explicit handover in the same transaction always wins.
drop trigger if exists hr_work_assignments_report_handover on public.hr_work_assignments;
create constraint trigger hr_work_assignments_report_handover
after insert or update of effective_from, effective_to, is_primary, designation_id
on public.hr_work_assignments
deferrable initially deferred
for each row execute function public.hr_handover_reports_after_assignment_change();

-- Same Store Manager, next manager, and HR/Finance route as Shift Incharge.
insert into public.hr_approval_workflow_routes(
  company_id, workflow_code, requester_designation_id, location_id, requester_person_id, route_name,
  level_1_designation_id, level_1_search_scope, level_1_fallback_mode, level_1_fallback_person_id,
  level_2_required, level_2_designation_id, level_2_search_scope, level_2_fallback_mode, level_2_fallback_person_id,
  hr_final_required, hr_final_designation_id, hr_final_search_scope, hr_final_fallback_mode, hr_final_fallback_person_id,
  skip_managing_partner_after_senior_head, priority, is_active
)
select
  source.company_id, source.workflow_code, target.id, null, null,
  left(target.name || ' - ' || initcap(replace(source.workflow_code, '_', ' ')), 120),
  source.level_1_designation_id, source.level_1_search_scope, source.level_1_fallback_mode, source.level_1_fallback_person_id,
  source.level_2_required, source.level_2_designation_id, source.level_2_search_scope, source.level_2_fallback_mode, source.level_2_fallback_person_id,
  source.hr_final_required, source.hr_final_designation_id, source.hr_final_search_scope, source.hr_final_fallback_mode, source.hr_final_fallback_person_id,
  source.skip_managing_partner_after_senior_head, source.priority, true
from public.hr_approval_workflow_routes source
join public.designations shift_incharge
  on shift_incharge.id = source.requester_designation_id
 and shift_incharge.company_id = source.company_id
 and shift_incharge.code = 'SIC'
join public.designations target
  on target.company_id = source.company_id
 and target.code in ('SI', 'PE', 'HK_P')
 and target.is_active
where source.workflow_code in ('leave_request', 'attendance_regularization', 'reimbursement')
  and source.is_active
  and source.location_id is null
  and source.requester_person_id is null
  and not exists (
    select 1 from public.hr_approval_workflow_routes existing
    where existing.company_id = source.company_id
      and existing.workflow_code = source.workflow_code
      and existing.requester_designation_id = target.id
      and existing.location_id is null
      and existing.requester_person_id is null
  );
