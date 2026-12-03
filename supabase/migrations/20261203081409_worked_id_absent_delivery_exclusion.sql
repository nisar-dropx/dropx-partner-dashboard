-- An explicit absence is a payroll decision. Keep raw reports available for
-- investigation/reallocation, but never pay their unallocated work to an absent owner.
create or replace view public.workforce_worked_id_absent_days with (security_invoker=true) as
 select company_id,workforce_id,work_date from public.workforce_worked_id_reviews where decision='not_worked'
 union
 select r.company_id,s.owner_workforce_id,r.work_date
 from public.workforce_worked_id_shares s join public.workforce_worked_id_reviews r on r.id=s.review_id
 where r.decision='worked' and not s.owner_worked and s.owner_absence_confirmed;
revoke all on public.workforce_worked_id_absent_days from public,anon,authenticated;
grant select on public.workforce_worked_id_absent_days to service_role;

do $migration$
declare body text; anchor text; replacement text;
begin
 body:=pg_get_viewdef('public.workforce_payout_shipment_facts'::regclass,true);
 if position('workforce_worked_id_absent_days' in body)=0 then
  if position('UNION ALL' in body)=0 or position('a.source_shipment_id = s.id' in body)=0 then raise exception 'Shipment facts view changed';end if;
  body:=regexp_replace(body,'UNION ALL', $filter$
 WHERE NOT EXISTS (
  SELECT 1 FROM public.workforce_worked_id_absent_days absent
  JOIN public.workforce w ON w.id=absent.workforce_id AND w.company_id=absent.company_id
  JOIN public.field_executive_provider_mappings pm ON pm.company_id=absent.company_id
   AND coalesce(pm.workforce_id,pm.contractor_id,pm.employee_id,pm.field_executive_id) IN (w.id,w.source_profile_id)
  JOIN public.providers pr ON pr.id=pm.provider_id AND pr.company_id=pm.company_id
  WHERE absent.company_id=s.company_id AND absent.work_date=s.work_date
   AND pm.status IN ('active','closed') AND s.work_date BETWEEN pm.effective_from AND coalesce(pm.effective_to,s.work_date)
   AND upper(btrim(pm.provider_member_id))=upper(btrim(s.provider_employee_id))
   AND upper(pr.code||' '||pr.name) LIKE '%'||upper(s.client)||'%'
 )
 UNION ALL$filter$);
  execute 'create or replace view public.workforce_payout_shipment_facts with (security_invoker=true) as '||body;
 end if;
 body:=pg_get_functiondef('public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure);
 anchor:=$old$if (p_decision='not_worked' or (p_decision='worked' and current_setting('app.daily_id_usage',true) is distinct from 'on')) and exists($old$;
 replacement:=$new$-- Explicit absence excludes raw delivery earnings; work can be reassigned separately.
 if p_decision='not_worked' and exists(
  select 1 from public.workforce_worked_id_shares sh join public.workforce_worked_id_reviews rr on rr.id=sh.review_id
  where rr.company_id=p_company and rr.work_date=p_date and rr.decision='worked' and sh.owner_workforce_id=p_worker and sh.owner_worked
 ) then raise exception 'Another review says this ID owner worked. Correct that review before marking absent.';end if;
 if (p_decision='worked' and current_setting('app.daily_id_usage',true) is distinct from 'on') and exists($new$;
 if position('-- Explicit absence excludes' in body)=0 then
  if position(anchor in body)=0 then raise exception 'Worked ID evidence guard changed';end if;
  execute replace(body,anchor,replacement);
 end if;
end $migration$;
notify pgrst,'reload schema';
