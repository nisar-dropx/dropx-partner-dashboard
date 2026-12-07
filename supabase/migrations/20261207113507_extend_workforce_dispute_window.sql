begin;
create table if not exists public.workforce_payout_dispute_window_extensions (
 company_id uuid not null references public.companies(id),
 operation_id uuid not null,
 publication_id uuid not null references public.workforce_payout_publications(id),
 actor_id uuid not null references public.profiles(id),
 additional_hours integer not null check(additional_hours between 1 and 720),
 previous_deadline timestamptz not null,
 new_deadline timestamptz not null check(new_deadline>previous_deadline),
 reason text not null check(length(btrim(reason)) between 1 and 1000),
 transaction_id bigint not null default txid_current(),
 created_at timestamptz not null default now(),
 primary key(company_id,operation_id,publication_id)
);
alter table public.workforce_payout_dispute_window_extensions enable row level security;
revoke all on public.workforce_payout_dispute_window_extensions from public,anon,authenticated,service_role;
grant select,insert on public.workforce_payout_dispute_window_extensions to service_role;

create or replace function public.guard_workforce_payout_publication_immutable()
returns trigger language plpgsql set search_path='' as $$
begin
 -- The only deadline mutation is an audited extension in the same transaction.
 -- Every other publication field must remain byte-for-byte equivalent.
 if new.review_until>old.review_until
 and (to_jsonb(new)-'review_until')=(to_jsonb(old)-'review_until')
 and exists(select 1 from public.workforce_payout_dispute_window_extensions e
   where e.company_id=old.company_id and e.publication_id=old.id
   and e.previous_deadline=old.review_until and e.new_deadline=new.review_until
   and e.transaction_id=txid_current()) then return new;end if;
 if (to_jsonb(new)-array['notification_status','notification_error','notification_reference','notification_attempted_at','notify_at']::text[])
 is distinct from (to_jsonb(old)-array['notification_status','notification_error','notification_reference','notification_attempted_at','notify_at']::text[])
 then raise exception 'A published Workforce payout snapshot is immutable. Publish a new revision instead.';end if;
 return new;
end $$;

create or replace function public.workforce_extend_payout_dispute_window(
 p_company uuid,p_actor uuid,p_operation uuid,p_publications uuid[],p_hours integer,p_reason text,p_locations uuid[]
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare pub public.workforce_payout_publications; deadline timestamptz;
 total integer; saved integer; earliest timestamptz; latest timestamptz;
begin
 if p_company is null or p_actor is null or p_operation is null or p_hours is null or p_hours not between 1 and 720
 or coalesce(cardinality(p_publications),0) not between 1 and 200 or array_position(p_publications,null) is not null
 or length(btrim(coalesce(p_reason,''))) not between 1 and 1000
 or cardinality(p_publications)<>(select count(distinct id) from unnest(p_publications) id)
 then raise exception 'Select 1–200 published payouts, enter 1–720 hours and a reason.';end if;
 if not exists(select 1 from public.profiles where id=p_actor and company_id=p_company and is_active)
 then raise exception 'An active company user is required.';end if;
 perform public.lock_workforce_payment_allocation_company(p_company);
 perform 1 from public.workforce_payout_publications where company_id=p_company and id=any(p_publications) order by id for update;
 select count(*) into total from public.workforce_payout_publications
 where company_id=p_company and id=any(p_publications) and publication_kind='worksheet'
 and (p_locations is null or station_id=any(p_locations));
 if total<>cardinality(p_publications) then raise exception 'A selected published payout is unavailable in your location scope.';end if;
 select count(*),min(new_deadline),max(new_deadline) into saved,earliest,latest
 from public.workforce_payout_dispute_window_extensions where company_id=p_company and operation_id=p_operation;
 if saved>0 then
  if saved<>cardinality(p_publications) or exists(select 1 from public.workforce_payout_dispute_window_extensions
    where company_id=p_company and operation_id=p_operation and (actor_id<>p_actor or additional_hours<>p_hours or reason<>btrim(p_reason) or not(publication_id=any(p_publications))))
  then raise exception 'This extension request was already used with different values.';end if;
  return jsonb_build_object('extended',saved,'earliestDeadline',earliest,'latestDeadline',latest,'replayed',true);
 end if;
 if (select count(distinct (period_start,period_end)) from public.workforce_payout_publications where company_id=p_company and id=any(p_publications))<>1
 then raise exception 'Extend one published payout period at a time.';end if;
 for pub in select * from public.workforce_payout_publications where company_id=p_company and id=any(p_publications) order by id loop
  if exists(select 1 from public.workforce_payout_publications newer where newer.company_id=pub.company_id and newer.workforce_id=pub.workforce_id
    and newer.station_id=pub.station_id and newer.period_start=pub.period_start and newer.period_end=pub.period_end
    and newer.publication_kind=pub.publication_kind and newer.revision>pub.revision)
  then raise exception 'A selected payout has a newer publication. Refresh and select its latest revision.';end if;
  if pub.review_until is null then raise exception 'A selected payout has no saved dispute deadline.';end if;
  deadline:=greatest(pub.review_until,statement_timestamp())+make_interval(hours=>p_hours);
  insert into public.workforce_payout_dispute_window_extensions(company_id,operation_id,publication_id,actor_id,additional_hours,previous_deadline,new_deadline,reason)
  values(p_company,p_operation,pub.id,p_actor,p_hours,pub.review_until,deadline,btrim(p_reason));
  update public.workforce_payout_publications set review_until=deadline where id=pub.id and company_id=p_company;
  earliest:=least(earliest,deadline);latest:=greatest(latest,deadline);
 end loop;
 return jsonb_build_object('extended',total,'earliestDeadline',earliest,'latestDeadline',latest,'replayed',false);
end $$;
revoke all on function public.workforce_extend_payout_dispute_window(uuid,uuid,uuid,uuid[],integer,text,uuid[]) from public,anon,authenticated;
grant execute on function public.workforce_extend_payout_dispute_window(uuid,uuid,uuid,uuid[],integer,text,uuid[]) to service_role;
commit;
