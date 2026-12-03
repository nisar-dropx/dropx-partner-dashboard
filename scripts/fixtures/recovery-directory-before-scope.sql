CREATE OR REPLACE FUNCTION public.loss_recovery_people_station(p_company uuid, p_station uuid)
 RETURNS TABLE(ref text, employee_code text, full_name text, designation text, is_active boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 with windows as (select * from loss_recovery_payroll_windows(p_company) where payroll_open and payable>0),
 former as (
  select distinct on(w.employee_ref) w.employee_ref ref,g.worker_code employee_code,
   p.display_name full_name,coalesce(d.name,a.position_title,'People') designation,false is_active
  from windows w join hr_engagements g on g.company_id=p_company
   and w.employee_ref=case when g.employee_id is not null then 'employee:'||g.employee_id else 'contractor:'||g.contractor_id end
  join hr_people p on p.company_id=p_company and p.id=g.person_id
  join hr_work_assignments a on a.company_id=p_company and a.engagement_id=g.id
  left join designations d on d.company_id=p_company and d.id=a.designation_id
  where (g.status<>'active' or p.status<>'active' or g.end_date<(now() at time zone 'Asia/Kolkata')::date)
   and a.effective_from<(to_date(w.salary_month,'YYYY-MM')+interval '1 month')::date
   and (a.effective_to is null or a.effective_to>=to_date(w.salary_month,'YYYY-MM'))
   and (a.location_id=p_station or exists(select 1 from station_responsibility_assignments s
     where s.company_id=p_company and s.station_id=p_station and s.assignment_id=a.id
      and s.effective_from<(to_date(w.salary_month,'YYYY-MM')+interval '1 month')::date
      and (s.effective_to is null or s.effective_to>=to_date(w.salary_month,'YYYY-MM'))))
   and not exists(select 1 from nl_loss_sources s where s.company_id=p_company
     and s.recovery_policy->'directory_excluded_designations' ? upper(coalesce(d.code,'')))
   and (exists(select 1 from employees e where e.company_id=p_company and e.id=g.employee_id and e.deleted_at is null)
     or exists(select 1 from contractors e where e.company_id=p_company and e.id=g.contractor_id and e.deleted_at is null))
  order by w.employee_ref,w.salary_month desc,a.is_primary desc,a.effective_from desc
 ), candidates as (
  select * from loss_recovery_people_active_station(p_company,p_station)
  union all select * from former
 ) select distinct on(c.ref) c.* from candidates c where nullif(trim(c.employee_code),'') is not null
 order by c.ref,c.is_active desc;
$function$;
