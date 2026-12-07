begin;
set local lock_timeout='5s';
alter table public.payment_requests add column if not exists adhoc_finance_payout_effect text check(adhoc_finance_payout_effect in ('none','full_day','base_only'));
create table if not exists public.payment_adhoc_finance_reviews (
 id uuid primary key default gen_random_uuid(), company_id uuid not null,
 request_id uuid not null references public.payment_requests(id),
 previous_effect text not null, effect text not null check(effect in ('none','full_day','base_only')),
 reason text not null check(length(btrim(reason)) between 10 and 1000), actor_user_id uuid not null,
 source_hash text not null, transaction_id bigint not null, created_at timestamptz not null default clock_timestamp()
);
create index if not exists adhoc_finance_review_request on public.payment_adhoc_finance_reviews(company_id,request_id,created_at desc);
alter table public.payment_adhoc_finance_reviews enable row level security;
revoke all on public.payment_adhoc_finance_reviews from public,anon,authenticated,service_role;
grant select on public.payment_adhoc_finance_reviews to service_role;
drop trigger if exists adhoc_finance_history_immutable on public.payment_adhoc_finance_reviews;
create trigger adhoc_finance_history_immutable before update or delete on public.payment_adhoc_finance_reviews for each row execute function public.guard_delivery_correction_history();
create or replace function public.guard_adhoc_finance_effect() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.adhoc_finance_payout_effect is not null then raise exception 'Finance review is required';end if;
 elsif new.adhoc_finance_payout_effect is distinct from old.adhoc_finance_payout_effect then
  if (to_jsonb(new)-array['adhoc_finance_payout_effect','updated_at','updated_by']) is distinct from (to_jsonb(old)-array['adhoc_finance_payout_effect','updated_at','updated_by']) or not exists(
   select 1 from public.payment_adhoc_finance_reviews h where h.company_id=old.company_id and h.request_id=old.id and h.transaction_id=txid_current()
   and h.source_hash=md5(to_jsonb(old)::text) and h.actor_user_id=new.updated_by and h.effect=new.adhoc_finance_payout_effect
  ) then raise exception 'Use the audited Finance payout review';end if;
 end if;
 return new;
end $$;
drop trigger if exists zz_adhoc_finance_effect_guard on public.payment_requests;
create trigger zz_adhoc_finance_effect_guard before insert or update on public.payment_requests for each row execute function public.guard_adhoc_finance_effect();
-- Preview and apply run the same checks under the same payment-allocation lock.
-- Preview writes nothing. Apply never changes the recorded performer or bank payment.
create or replace function public.review_adhoc_finance_payouts(p_company uuid,p_actor uuid,p_items jsonb,p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item jsonb;p public.payment_requests;worker uuid;day date;target uuid;old_effect text;results jsonb:='[]';
begin
 if p_company is null or p_actor is null or jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Invalid Finance review';end if;
 if jsonb_array_length(p_items) not between 1 and 100 then raise exception 'Select 1 to 100 requests';end if;
 if (select count(distinct x->>'id') from jsonb_array_elements(p_items) x)<>jsonb_array_length(p_items) then raise exception 'Duplicate request ID';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 for item in select value from jsonb_array_elements(p_items) order by value->>'id' loop
  select * into p from public.payment_requests where company_id=p_company and id=(item->>'id')::uuid for update;
  if not found then raise exception 'Request not found';end if;
  if item->>'updated_at' is null or p.updated_at is distinct from (item->>'updated_at')::timestamptz then raise exception '% changed. Download or refresh again.',p.request_no;end if;
  if coalesce(item->>'effect','') not in ('none','full_day','base_only') or length(btrim(coalesce(item->>'reason',''))) not between 10 and 1000 then raise exception '%: choose payout treatment and enter a reason (10–1000 characters)',p.request_no;end if;
  if lower(p.status) not in ('approved','processed','paid') then raise exception '%: request is not ready or is processing',p.request_no;end if;
  if not coalesce(p.delivery_identity_confirmed,false) and not (p.source_system='OPS_ADHOC_DA' and p.adhoc_payout_policy in ('work_day','retain_pay')) then raise exception '%: no supported DA day exclusion; use the relevant vendor or cash-recovery workflow',p.request_no;end if;
  if p.adhoc_adjustment_id is not null then raise exception '%: linked cash deduction requires separate reconciliation',p.request_no;end if;
  worker:=case when p.delivery_identity_confirmed then p.delivery_performer_workforce_id else p.adhoc_workforce_id end;
  day:=case when p.delivery_identity_confirmed then p.delivery_work_date else p.adhoc_work_date end;
  if worker is null or day is null then raise exception '%: DA identity or work date is missing',p.request_no;end if;
  if item->>'effect'='base_only' and p.delivery_performer_mode is distinct from 'existing_odcd' then raise exception '%: base-only exclusion is only valid for existing ODCD',p.request_no;end if;
  perform public.workforce_assert_payout_not_processing(p_company,worker,date_trunc('month',day)::date,(date_trunc('month',day)+interval '1 month - 1 day')::date);
  if exists(select 1 from public.worked_id_mapping_locks(p_company,array[worker],date_trunc('month',day)::date,(date_trunc('month',day)+interval '1 month - 1 day')::date)) then raise exception '%: mapping is locked for this payout month',p.request_no;end if;
  if exists(select 1 from public.workforce_payout_effective_paid_allocations a where a.company_id=p_company and a.credited_workforce_id=worker and day between a.period_start and a.period_end)
   or exists(select 1 from public.workforce_payroll_runs r join public.workforce_payroll_items i on i.payroll_run_id=r.id and i.company_id=r.company_id where r.company_id=p_company and i.workforce_id=worker and r.status in ('approved','paid') and i.status<>'excluded' and day between r.period_start and r.period_end) then raise exception '%: finalized payroll; use an approved outstanding-pay adjustment',p.request_no;end if;
  old_effect:=coalesce(p.adhoc_finance_payout_effect,case when p.delivery_identity_confirmed then p.adhoc_payout_effect when p.adhoc_payout_policy='work_day' then 'full_day' else 'none' end);
  if p_apply then
   insert into public.payment_adhoc_finance_reviews(company_id,request_id,previous_effect,effect,reason,actor_user_id,source_hash,transaction_id)
    values(p_company,p.id,old_effect,item->>'effect',btrim(item->>'reason'),p_actor,md5(to_jsonb(p)::text),txid_current());
   update public.payment_requests set adhoc_finance_payout_effect=item->>'effect',updated_at=clock_timestamp(),updated_by=p_actor where id=p.id and company_id=p_company;
   if old_effect is distinct from item->>'effect' then
    perform public.workforce_bump_payout_period_dependency_revision(p_company,day);
    foreach target in array case when p.delivery_identity_confirmed and cardinality(p.delivery_payout_station_ids)>0 then p.delivery_payout_station_ids else array[p.location_id] end loop
     perform public.enqueue_workforce_payout_dependency_refresh(p_company,worker,target,day,day,p_actor);
    end loop;
   end if;
  end if;
  results:=results||jsonb_build_array(jsonb_build_object('id',p.id,'request',p.request_no,'previous',old_effect,'effect',item->>'effect','applied',p_apply));
 end loop;
 return results;
end $$;
revoke all on function public.guard_adhoc_finance_effect(),public.review_adhoc_finance_payouts(uuid,uuid,jsonb,boolean) from public,anon,authenticated,service_role;
grant execute on function public.review_adhoc_finance_payouts(uuid,uuid,jsonb,boolean) to service_role;
notify pgrst,'reload schema';
commit;
