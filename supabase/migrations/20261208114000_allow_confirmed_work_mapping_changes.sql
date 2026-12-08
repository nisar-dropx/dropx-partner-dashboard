begin;
set local lock_timeout='5s';
-- Borrowed-ID reviews used a second mapping-only trigger. Source shipment and
-- attendance input triggers using the same function remain installed.
drop trigger if exists worked_id_mapping_guard on public.field_executive_provider_mappings;
-- Confirmed work reviews no longer prevent editing dated provider mappings.
-- Keep allocation serialization; other mapping/payment guards and audits remain.
create or replace function public.guard_confirmed_work_mapping() returns trigger
language plpgsql security definer set search_path='' as $$
declare v jsonb; before_json jsonb; company uuid;
begin
 v:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 before_json:=case when tg_op='INSERT' then v else to_jsonb(old) end;
 if tg_op='UPDATE' and (v-'updated_at'-'payment_values'-'production_threshold_config')=(before_json-'updated_at'-'payment_values'-'production_threshold_config') then return new;end if;
 company:=(v->>'company_id')::uuid;
 perform public.lock_workforce_payment_allocation_company(company);
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
revoke all on function public.guard_confirmed_work_mapping() from public,anon,authenticated;
comment on function public.guard_confirmed_work_mapping() is
 'Serializes mapping changes. Confirmed work reviews do not require reopening before mapping edits; independent payroll/bank locks and mapping audits still apply.';
notify pgrst,'reload schema';
commit;
