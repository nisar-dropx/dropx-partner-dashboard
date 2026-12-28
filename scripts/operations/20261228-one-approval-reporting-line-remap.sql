-- One-time correction: dark-store requests go Store Manager, then the next manager.
-- Run after migration 20261228120000. Safe to re-run: only wrong rows change.
-- Old reporting lines stay in history (closed yesterday); request changes keep a
-- before/after record in hr_audit_log with source 'one_approval_remap_20261228'.
do $remap$
declare
  c_company constant uuid := '43866344-b550-4e8a-9a2d-9d23f3d8a997';
  c_source constant text := 'one_approval_remap_20261228';
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_changes jsonb;
  v_lines integer := 0;
  v_handover integer := 0;
  v_steps integer := 0;
  v_exits integer := 0;
  v_row record;
  v_exit_step uuid;
begin
  perform set_config('app.people_tree_source', c_source, true);

  create temporary table remap_store on commit drop as
  select seed.station_code, station.id as location_id, manager.id as manager_assignment_id,
         engagement.person_id as manager_person_id, profile.id as manager_user_id, designation.name as manager_title
  from (values
    ('TCC3', 'ecc6776a-f717-4982-909a-5efae3b8745a'::uuid), -- Arun Kumar M
    ('TCD4', '6d8089f5-c359-437f-a150-4c9788c0b518'::uuid), -- Pradeep Raj S
    ('TNH1', '39922de0-0df1-49e2-b027-6f77f43f3fc6'::uuid), -- Lucky Rai
    ('TTA5', '1dfb0f5d-775f-4e41-ab43-bb687e7f3015'::uuid), -- Nikhil Madipelli
    ('TTB3', '337bc04a-4ed3-466c-a913-e6807d172701'::uuid), -- J Shashank (Prasad's last day is 31 Dec)
    ('TTG9', 'c8daf74b-6200-4e6d-a035-4096e0ab17a9'::uuid), -- Govind Nagaraju
    ('TZC4', '1c7aaeca-ff4c-4d1e-81c4-3965fb9e6f1b'::uuid)  -- Mohd Shazaib
  ) seed(station_code, assignment_id)
  join public.stations station on station.company_id = c_company and station.station_code = seed.station_code
  join public.hr_work_assignments manager on manager.id = seed.assignment_id and manager.location_id = station.id
   and manager.is_primary and manager.effective_from <= v_today and (manager.effective_to is null or manager.effective_to >= v_today)
  join public.designations designation on designation.id = manager.designation_id and designation.code in ('SM', 'SRSM')
  join public.hr_engagements engagement on engagement.id = manager.engagement_id and engagement.status = 'active'
  join public.hr_user_person_links link on link.person_id = engagement.person_id and link.company_id = c_company and link.status = 'active'
  join public.profiles profile on profile.id = link.user_id and profile.is_active;
  if (select count(*) from remap_store) <> 7 then raise exception 'A Store Manager is no longer active; review before running.'; end if;

  create temporary table remap_staff on commit drop as
  select assignment.id as assignment_id, engagement.employee_id, engagement.contractor_id, store.*
  from public.hr_work_assignments assignment
  join remap_store store on store.location_id = assignment.location_id
  join public.designations designation on designation.id = assignment.designation_id
   and designation.code in ('PC', 'PTPC', 'QC', 'SIC', 'SI', 'PE', 'HK_P')
  join public.hr_engagements engagement on engagement.id = assignment.engagement_id and engagement.status = 'active'
  join public.hr_people person on person.id = engagement.person_id and person.status = 'active'
  where assignment.company_id = c_company and assignment.is_primary
    and assignment.effective_from <= v_today and (assignment.effective_to is null or assignment.effective_to >= v_today);

  -- 1. Store staff report to their Store Manager.
  select jsonb_agg(jsonb_build_object('subject_assignment_id', staff.assignment_id, 'manager_assignment_id', staff.manager_assignment_id, 'is_top_level', false))
    into v_changes
  from remap_staff staff
  where not exists (
    select 1 from public.hr_reporting_relationships line
    where line.company_id = c_company and line.subject_assignment_id = staff.assignment_id
      and line.manager_assignment_id = staff.manager_assignment_id
      and line.relationship_type = 'solid_line' and line.is_primary
      and line.effective_from <= v_today and (line.effective_to is null or line.effective_to >= v_today)
  );
  if v_changes is not null then
    v_lines := public.hr_apply_reporting_manager_changes(c_company, null, v_today, v_changes);
  end if;

  -- 2. Remaining teams still linked to a manager's ended assignment at the same location.
  for v_row in
    select distinct manager.engagement_id
    from public.hr_reporting_relationships line
    join public.hr_work_assignments manager on manager.id = line.manager_assignment_id
    where line.company_id = c_company and line.relationship_type = 'solid_line' and line.is_primary
      and line.effective_from <= v_today and (line.effective_to is null or line.effective_to >= v_today)
      and manager.effective_to < v_today
  loop
    v_handover := v_handover + public.hr_handover_reports_to_current_assignment(c_company, v_row.engagement_id, null);
  end loop;

  -- 3. Undecided leave and attendance steps follow the corrected line.
  create temporary table remap_next on commit drop as
  select store.location_id, engagement.person_id, profile.id as user_id, designation.name as title
  from remap_store store
  join public.hr_reporting_relationships line on line.subject_assignment_id = store.manager_assignment_id
   and line.relationship_type = 'solid_line' and line.is_primary
   and line.effective_from <= v_today and (line.effective_to is null or line.effective_to >= v_today)
  join public.hr_work_assignments assignment on assignment.id = line.manager_assignment_id
   and (assignment.effective_to is null or assignment.effective_to >= v_today)
  join public.designations designation on designation.id = assignment.designation_id
  join public.hr_engagements engagement on engagement.id = assignment.engagement_id and engagement.status = 'active'
  join public.hr_user_person_links link on link.person_id = engagement.person_id and link.company_id = c_company and link.status = 'active'
  join public.profiles profile on profile.id = link.user_id and profile.is_active;
  if (select count(*) from remap_next) <> 7 then raise exception 'A Store Manager has no active next manager; review before running.'; end if;

  create temporary table remap_step on commit drop as
  with step as (
    select 'leave' as kind, s.id, s.request_id, s.step_order, s.status, s.approver_user_id, s.step_name,
           coalesce(q.employee_id, q.contractor_id) as worker_id
    from public.hr_leave_approval_steps s
    join public.hr_leave_requests q on q.id = s.request_id and q.status = 'pending'
    where s.company_id = c_company
    union all
    select 'attendance', s.id, s.request_id, s.step_order, s.status, s.approver_user_id, s.step_name, q.profile_id
    from public.attendance_regularization_approval_steps s
    join public.attendance_regularization_requests q on q.id = s.request_id and q.status = 'pending_manager'
    where s.company_id = c_company
  ), planned as (
    select step.*, staff.manager_user_id,
      -- The Store Manager takes the first open step they have not already decided.
      case
        when step.step_order = 1 then true
        else first_step.status = 'approved' and first_step.approver_user_id <> staff.manager_user_id
      end as store_manager_step,
      staff.manager_person_id, staff.manager_title, next_manager.user_id as next_user_id,
      next_manager.person_id as next_person_id, next_manager.title as next_title
    from step
    join remap_staff staff on step.worker_id in (staff.employee_id, staff.contractor_id)
    join remap_next next_manager on next_manager.location_id = staff.location_id
    left join step first_step on first_step.kind = step.kind and first_step.request_id = step.request_id and first_step.step_order = 1
    where step.status in ('pending', 'queued') and step.step_order <= 2
      -- Only seats held by the managers being corrected; HR seats are never touched.
      and step.approver_user_id in (
        '0761aeb0-f109-4926-9018-f0998f25df3d', 'b1ffa307-2c29-4b8f-bc3c-17167ecc4874', 'd7ff83cd-64d9-4992-bfb5-2af5a4fa41cc',
        (select link.user_id from public.hr_work_assignments a join public.hr_engagements e on e.id = a.engagement_id
          join public.hr_user_person_links link on link.person_id = e.person_id and link.status = 'active'
          where a.id = '47d1964c-8cb8-4c19-9f3c-71a12f75ab5f' limit 1) -- Prithivraj K
      )
  )
  select kind, id, request_id, step_order, approver_user_id as old_user_id, step_name as old_name,
    case when store_manager_step then manager_user_id else next_user_id end as new_user_id,
    case when store_manager_step then manager_person_id else next_person_id end as new_person_id,
    case when store_manager_step then manager_title else next_title end || ' approval' as new_name
  from planned
  where approver_user_id is distinct from case when store_manager_step then manager_user_id else next_user_id end;

  update public.hr_leave_approval_steps s
  set approver_user_id = r.new_user_id, approver_person_id = r.new_person_id, step_name = r.new_name,
      resolved_via = 'fallback', fallback_reason = 'Corrected to the current People reporting line.'
  from remap_step r where r.kind = 'leave' and r.id = s.id and s.status in ('pending', 'queued');
  update public.attendance_regularization_approval_steps s
  set approver_user_id = r.new_user_id, approver_person_id = r.new_person_id, step_name = r.new_name,
      resolved_via = 'fallback', fallback_reason = 'Corrected to the current People reporting line.', updated_at = now()
  from remap_step r where r.kind = 'attendance' and r.id = s.id and s.status in ('pending', 'queued');
  insert into public.hr_audit_log(company_id, entity_type, entity_id, action, before_data, after_data)
  select c_company, kind || '_approval_step', id, 'approver_corrected',
    jsonb_build_object('approver_user_id', old_user_id, 'step_name', old_name),
    jsonb_build_object('approver_user_id', new_user_id, 'step_name', new_name, 'request_id', request_id, 'source', c_source)
  from remap_step;
  select count(*) into v_steps from remap_step;

  -- 4. Two resignations sent to Abdul first: direct manager, then Abdul, then HR.
  for v_row in
    select * from (values
      ('14a8b547-4685-4012-a149-b57fe48839e5'::uuid, 'ad6efb2e-b4a3-4f64-9c1c-4859a8c3c431'::uuid, 'd7ff83cd-64d9-4992-bfb5-2af5a4fa41cc'::uuid), -- Lucky Rai: Shazaib
      ('83f1cb25-74aa-4d1b-8360-5d2a92feee36'::uuid, '1395557a-8dd7-4f78-9109-3c3bdb9c1a66'::uuid, '2b2310ce-ffef-4b6c-8386-00a77dd724b7'::uuid)  -- Abhin Krishna: Inayath
    ) as item(case_id, approval_id, manager_user_id)
  loop
    if not exists (select 1 from public.profiles where id = v_row.manager_user_id and company_id = c_company and is_active) then
      raise exception 'The direct manager for exit % is not active.', v_row.case_id;
    end if;
    update public.hr_exit_approvals
    set assigned_user_id = v_row.manager_user_id
    where id = v_row.approval_id and case_id = v_row.case_id and status = 'pending'
      and assigned_user_id = '0761aeb0-f109-4926-9018-f0998f25df3d';
    continue when not found;
    insert into public.hr_exit_approvals(company_id, case_id, workflow_step_id, step_order, step_name, approver_role, approver_source, assigned_user_id, is_required, status)
    values (c_company, v_row.case_id, 'b825badf-13dc-499d-8e25-df2ac007cf95', 20, 'Second reporting manager review', 'REPORTING_MANAGER', 'reporting_manager', '0761aeb0-f109-4926-9018-f0998f25df3d', true, 'pending')
    returning id into v_exit_step;
    update public.hr_exit_cases set manager_user_id = v_row.manager_user_id where id = v_row.case_id and company_id = c_company;
    insert into public.hr_audit_log(company_id, entity_type, entity_id, action, before_data, after_data)
    values (c_company, 'exit_approval', v_row.approval_id, 'approver_corrected',
      jsonb_build_object('assigned_user_id', '0761aeb0-f109-4926-9018-f0998f25df3d'),
      jsonb_build_object('assigned_user_id', v_row.manager_user_id, 'second_step_id', v_exit_step, 'case_id', v_row.case_id, 'source', c_source));
    v_exits := v_exits + 1;
  end loop;

  perform set_config('app.one_approval_remap', format('lines=%s handover=%s steps=%s exits=%s', v_lines, v_handover, v_steps, v_exits), false);
end;
$remap$;

select current_setting('app.one_approval_remap') as result;
