begin;
set local lock_timeout='5s';
alter table public.payment_requests drop constraint if exists payment_adhoc_payout_policy_check;
alter table public.payment_requests add constraint payment_adhoc_payout_policy_check check(adhoc_payout_policy in ('cash_recovery','work_day','retain_pay'));
alter table public.payment_delivery_payout_corrections drop constraint if exists payment_delivery_payout_corrections_original_mode_check;
alter table public.payment_delivery_payout_corrections add constraint payment_delivery_payout_corrections_original_mode_check check(original_mode in ('van_driver','legacy'));

create or replace function public.legacy_adhoc_correction_authorized(before_row public.payment_requests,after_row public.payment_requests)
returns boolean language sql stable security definer set search_path='' as $$
 select before_row.source_system='OPS_ADHOC_DA' and before_row.adhoc_payout_policy='work_day' and after_row.adhoc_payout_policy='retain_pay'
 and (to_jsonb(before_row)-array['adhoc_payout_policy','updated_at','updated_by'])=(to_jsonb(after_row)-array['adhoc_payout_policy','updated_at','updated_by'])
 and exists(select 1 from public.payment_delivery_payout_corrections c where c.company_id=before_row.company_id and c.request_id=before_row.id
  and c.original_mode='legacy' and c.transaction_id=txid_current() and c.source_hash=md5(to_jsonb(before_row)::text) and c.actor_user_id=after_row.updated_by)
$$;

do $patch$
declare body text; anchor text;
begin
 body:=pg_get_functiondef('public.payment_adhoc_da_guard()'::regprocedure);
 if position('-- audited-legacy-retained-pay' in body)=0 then
  anchor:=E'  if tg_op=''UPDATE'' then\n    captured';
  if position(anchor in body)=0 then raise exception 'Legacy correction anchor changed';end if;
  body:=replace(body,anchor,E'  if tg_op=''UPDATE'' then\n    -- audited-legacy-retained-pay\n    if public.legacy_adhoc_correction_authorized(old,new) then return new;end if;\n    captured');
  anchor:=E'  if new.adhoc_payout_policy=''work_day'' then\n    if new.adhoc_adjustment_id';
  if position(anchor in body)=0 then raise exception 'Legacy payout branch changed';end if;
  body:=replace(body,anchor,$retain$
  if new.adhoc_payout_policy='retain_pay' then
   if not captured or new.adhoc_adjustment_id is not null or not exists(
    select 1 from public.payment_delivery_payout_corrections c where c.company_id=new.company_id and c.request_id=new.id and c.original_mode='legacy')
    then raise exception 'Retained pay requires an audited correction of an existing paid request';end if;
   return new;
  end if;
  if new.adhoc_payout_policy='work_day' then
    if new.adhoc_adjustment_id$retain$);
  execute body;
 end if;
end $patch$;

create or replace function public.retain_confirmed_legacy_adhoc_pay(p_company uuid,p_actor uuid,p_request uuid,p_updated_at timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.payment_requests;
begin
 if p_company is null or p_actor is null or length(btrim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Company, actor and confirmation reason are required';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 select * into p from public.payment_requests where company_id=p_company and id=p_request for update;
 if not found then raise exception 'Request not found in this company';end if;
 if p.adhoc_payout_policy='retain_pay' and exists(select 1 from public.payment_delivery_payout_corrections c where c.request_id=p.id and c.company_id=p_company and c.original_mode='legacy') then return jsonb_build_object('id',p.id,'status','already corrected');end if;
 if p_updated_at is null or p.updated_at is distinct from p_updated_at then raise exception 'Request changed; reload before correcting';end if;
 if p.source_system is distinct from 'OPS_ADHOC_DA' or p.adhoc_payout_policy is distinct from 'work_day' or p.delivery_identity_confirmed is true
 or p.adhoc_adjustment_id is not null or p.adhoc_workforce_id is null or p.adhoc_work_date is null or lower(p.status) not in ('processed','paid') then raise exception 'Only a paid legacy work-day exclusion without cash deduction can be corrected';end if;
 perform public.workforce_assert_payout_not_processing(p_company,p.adhoc_workforce_id,date_trunc('month',p.adhoc_work_date)::date,(date_trunc('month',p.adhoc_work_date)+interval '1 month - 1 day')::date);
 if exists(select 1 from public.workforce_payout_effective_paid_allocations a where a.company_id=p_company and a.credited_workforce_id=p.adhoc_workforce_id and p.adhoc_work_date between a.period_start and a.period_end)
 or exists(select 1 from public.workforce_payroll_runs r join public.workforce_payroll_items i on i.payroll_run_id=r.id and i.company_id=r.company_id where r.company_id=p_company and i.workforce_id=p.adhoc_workforce_id and r.status in ('approved','paid') and i.status<>'excluded' and p.adhoc_work_date between r.period_start and r.period_end)
 then raise exception 'Finalized payroll exists; use a separately approved outstanding-pay adjustment';end if;
 insert into public.payment_delivery_payout_corrections(company_id,request_id,original_mode,original_effect,reason,actor_user_id,source_hash,transaction_id)
 values(p_company,p.id,'legacy','full_day',btrim(p_reason),p_actor,md5(to_jsonb(p)::text),txid_current());
 update public.payment_requests set adhoc_payout_policy='retain_pay',updated_by=p_actor,updated_at=clock_timestamp() where id=p.id and company_id=p_company;
 perform public.workforce_bump_payout_period_dependency_revision(p_company,p.adhoc_work_date);
 perform public.enqueue_workforce_payout_dependency_refresh(p_company,p.adhoc_workforce_id,p.location_id,p.adhoc_work_date,p.adhoc_work_date,p_actor);
 return jsonb_build_object('id',p.id,'status','corrected','effect','none');
end $$;
revoke all on function public.legacy_adhoc_correction_authorized(public.payment_requests,public.payment_requests),public.retain_confirmed_legacy_adhoc_pay(uuid,uuid,uuid,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.retain_confirmed_legacy_adhoc_pay(uuid,uuid,uuid,timestamptz,text) to service_role;
notify pgrst,'reload schema';
commit;
