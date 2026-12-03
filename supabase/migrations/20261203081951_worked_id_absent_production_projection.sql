-- Uploaded production counts must not override an explicit reviewed absence.
create or replace view public.workforce_payout_production_facts with (security_invoker=true) as
select p.* from public.workforce_custom_production_inputs p
where not exists(select 1 from public.workforce_worked_id_absent_days a
 where a.company_id=p.company_id and a.workforce_id=p.workforce_id and a.work_date=p.work_date);
revoke all on public.workforce_payout_production_facts from public,anon,authenticated;
grant select on public.workforce_payout_production_facts to service_role;
notify pgrst,'reload schema';
