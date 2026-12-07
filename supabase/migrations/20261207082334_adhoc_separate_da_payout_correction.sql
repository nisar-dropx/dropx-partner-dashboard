begin;
set local lock_timeout='5s';
-- Controlled correction of an incorrectly recorded van driver. Bank settlement,
-- owner, date and all other payment fields remain frozen. No blanket backfill.
create table if not exists public.payment_delivery_payout_corrections (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 request_id uuid not null unique references public.payment_requests(id),
 original_mode text not null check(original_mode='van_driver'),
 original_effect text not null check(original_effect='full_day'),
 corrected_mode text not null default 'bike_da' check(corrected_mode='bike_da'),
 corrected_effect text not null default 'none' check(corrected_effect='none'),
 reason text not null check(length(btrim(reason)) between 10 and 1000),
 actor_user_id uuid not null,
 source_hash text not null,
 transaction_id bigint not null,
 created_at timestamptz not null default clock_timestamp()
);
alter table public.payment_delivery_payout_corrections enable row level security;
revoke all on public.payment_delivery_payout_corrections from public,anon,authenticated,service_role;
grant select on public.payment_delivery_payout_corrections to service_role;

-- The ledger is append-only, including for privileged service callers.
create or replace function public.guard_delivery_correction_history()
returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Delivery correction history is immutable'; end $$;
drop trigger if exists delivery_correction_history_immutable on public.payment_delivery_payout_corrections;
create trigger delivery_correction_history_immutable before update or delete on public.payment_delivery_payout_corrections
for each row execute function public.guard_delivery_correction_history();

create or replace function public.payment_delivery_correction_authorized(before_row public.payment_requests,after_row public.payment_requests)
returns boolean language sql stable security definer set search_path='' as $$
 select before_row.delivery_performer_mode='van_driver' and before_row.adhoc_payout_effect='full_day'
 and after_row.delivery_performer_mode='bike_da' and after_row.adhoc_payout_effect='none'
 and (to_jsonb(before_row)-array['delivery_performer_mode','adhoc_payout_effect','updated_at','updated_by'])
   = (to_jsonb(after_row)-array['delivery_performer_mode','adhoc_payout_effect','updated_at','updated_by'])
 and exists(select 1 from public.payment_delivery_payout_corrections c
   where c.company_id=before_row.company_id and c.request_id=before_row.id
   and c.transaction_id=txid_current() and c.source_hash=md5(to_jsonb(before_row)::text)
   and c.actor_user_id=after_row.updated_by)
$$;

do $patch$
declare body text; anchor text := '  if tg_op = ''UPDATE'' and old.delivery_identity_confirmed then';
begin
 body:=pg_get_functiondef('public.payment_delivery_identity_guard()'::regprocedure);
 if position('-- audited-separate-da-correction' in body)=0 then
  if position(anchor in body)=0 then raise exception 'Delivery identity guard anchor changed';end if;
  body:=replace(body,anchor,anchor||E'\n    -- audited-separate-da-correction\n    if public.payment_delivery_correction_authorized(old,new) then return new; end if;');
  execute body;
 end if;
end $patch$;

-- Only the trusted server may call this. It must check Finance edit permission
-- and station scope before submitting a confirmed batch. A stale/locked item
-- rolls back the entire batch. Existing paid payroll needs a separate adjustment.
create or replace function public.correct_separate_da_payouts(p_company uuid,p_actor uuid,p_requests jsonb,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item jsonb; p public.payment_requests; results jsonb:='[]'; target uuid;
begin
 if p_company is null or p_actor is null or length(btrim(coalesce(p_reason,''))) not between 10 and 1000
 or jsonb_typeof(p_requests) is distinct from 'array' then raise exception 'Company, actor, confirmed requests and reason are required';end if;
 if jsonb_array_length(p_requests) not between 1 and 100 then raise exception 'Select 1 to 100 confirmed requests';end if;
 if (select count(distinct x->>'id') from jsonb_array_elements(p_requests) x)<>jsonb_array_length(p_requests) then raise exception 'Duplicate or missing request ID';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 for item in select value from jsonb_array_elements(p_requests) order by value->>'id' loop
  select * into p from public.payment_requests where company_id=p_company and id=(item->>'id')::uuid for update;
  if not found then raise exception 'Request not found in this company';end if;
  if exists(select 1 from public.payment_delivery_payout_corrections c where c.company_id=p_company and c.request_id=p.id)
   and p.delivery_performer_mode='bike_da' and p.adhoc_payout_effect='none' then
   results:=results||jsonb_build_array(jsonb_build_object('id',p.id,'status','already corrected'));continue;
  end if;
  if item->>'updated_at' is null or p.updated_at is distinct from (item->>'updated_at')::timestamptz then raise exception 'Request changed; reload before correcting';end if;
  if p.delivery_identity_confirmed is not true or p.delivery_performer_mode is distinct from 'van_driver'
   or p.adhoc_payout_effect is distinct from 'full_day' or p.delivery_performer_workforce_id is null or p.delivery_work_date is null
   or lower(p.status) not in ('approved','processed','paid') then raise exception 'Only confirmed van-driver selections outside processing can be corrected';end if;
  if exists(select 1 from public.payment_heads h where h.id=p.payment_head_id and h.company_id=p_company and h.delivery_identity_policy='van_execution') is not true
   then raise exception 'Not a van delivery request';end if;
  perform public.workforce_assert_payout_not_processing(p_company,p.delivery_performer_workforce_id,date_trunc('month',p.delivery_work_date)::date,(date_trunc('month',p.delivery_work_date)+interval '1 month - 1 day')::date);
  if exists(select 1 from public.workforce_payout_effective_paid_allocations a where a.company_id=p_company
   and a.credited_workforce_id=p.delivery_performer_workforce_id and p.delivery_work_date between a.period_start and a.period_end)
  or exists(select 1 from public.workforce_payroll_runs r join public.workforce_payroll_items i on i.payroll_run_id=r.id and i.company_id=r.company_id
   where r.company_id=p_company and i.workforce_id=p.delivery_performer_workforce_id and r.status in ('approved','paid') and i.status<>'excluded'
   and p.delivery_work_date between r.period_start and r.period_end)
   then raise exception 'Finalized payroll exists; use a separately approved outstanding-pay adjustment';end if;
  insert into public.payment_delivery_payout_corrections(company_id,request_id,original_mode,original_effect,reason,actor_user_id,source_hash,transaction_id)
   values(p_company,p.id,p.delivery_performer_mode,p.adhoc_payout_effect,btrim(p_reason),p_actor,md5(to_jsonb(p)::text),txid_current());
  update public.payment_requests set delivery_performer_mode='bike_da',adhoc_payout_effect='none',updated_by=p_actor,updated_at=clock_timestamp() where id=p.id and company_id=p_company;
  perform public.workforce_bump_payout_period_dependency_revision(p_company,p.delivery_work_date);
  foreach target in array case when cardinality(p.delivery_payout_station_ids)>0 then p.delivery_payout_station_ids else array[p.location_id] end loop
   perform public.enqueue_workforce_payout_dependency_refresh(p_company,p.delivery_performer_workforce_id,target,p.delivery_work_date,p.delivery_work_date,p_actor);
  end loop;
  results:=results||jsonb_build_array(jsonb_build_object('id',p.id,'status','corrected','effect','none'));
 end loop;
 return results;
end $$;
revoke all on function public.guard_delivery_correction_history(),public.payment_delivery_correction_authorized(public.payment_requests,public.payment_requests),public.correct_separate_da_payouts(uuid,uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.correct_separate_da_payouts(uuid,uuid,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
