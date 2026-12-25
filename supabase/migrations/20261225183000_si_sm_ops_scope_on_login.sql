-- Newly added Shift Incharges and Store Managers get a People posting first,
-- then a DropX One login. Membership refresh copies People managed locations,
-- which are empty until HR saves them, so OpsPulse opened with 0 locations.
-- The posted-store sync ran only on assignment changes and never again after
-- that later login. Re-apply the SI/SM store scope whenever the portal identity,
-- People managed locations, or operations membership appears, and backfill
-- anyone currently sitting at 0 locations.

begin;

create or replace function public.ops_si_sm_kind(p_code text, p_name text)
returns text
language sql
immutable
as $$
  select case
    when upper(regexp_replace(concat_ws(' ', coalesce(p_code, ''), coalesce(p_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))
      ~ '(^| )(CITY MANAGER|CITY HEAD|CTM|CLUSTER MANAGER|CLUSTER HEAD|AREA OPERATIONS MANAGER|AREA MANAGER|AOM|RM|REGIONAL MANAGER|REGIONAL HEAD|NH|NATIONAL HEAD|PGM|PROGRAM MANAGER|PROGRAM HEAD)( |$)'
      or coalesce(p_code, '') in (
        'OPERATIONS_CTM', 'OPERATIONS_CM', 'OPERATIONS_CLM', 'OPERATIONS_CLUSTER_HEAD',
        'OPERATIONS_AOM', 'OPERATIONS_RM', 'OPERATIONS_REGIONAL_HEAD',
        'OPERATIONS_NH', 'OPERATIONS_NATIONAL_HEAD',
        'OPERATIONS_PGM', 'OPERATIONS_PROGRAM_HEAD',
        'PROGRAM_HEAD', 'CLUSTER_HEAD', 'REGIONAL_HEAD', 'NATIONAL_HEAD'
      )
      then null
    when coalesce(p_code, '') in ('OPERATIONS_SIC', 'SIC', 'SI', 'SHIFT_INCHARGE')
      or upper(regexp_replace(concat_ws(' ', coalesce(p_code, ''), coalesce(p_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))
        ~ '(^| )(SHIFT INCHARGE|SHIFT IN CHARGE|SIC)( |$)'
      then 'si'
    when coalesce(p_code, '') in ('OPERATIONS_SM', 'OPERATIONS_SRSM', 'OPERATIONS_STM', 'SM', 'SRSM', 'STM', 'STORE_MANAGER')
      or upper(regexp_replace(concat_ws(' ', coalesce(p_code, ''), coalesce(p_name, '')), '[^A-Za-z0-9]+', ' ', 'g'))
        ~ '(^| )(STORE MANAGER|SENIOR STORE MANAGER|SRSM|STORE INCHARGE|STORE IN CHARGE)( |$)'
      then 'sm'
    else null
  end;
$$;

-- Posted NOW store(s) only. Store Manager city-cover stays an OpsPulse
-- membership rule and is not copied into People managed locations.
create or replace function public.ops_si_sm_posted_now_for_person(
  p_company_id uuid,
  p_person_id uuid
)
returns uuid[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (timezone('Asia/Kolkata', now()))::date;
  v_now_station_ids uuid[];
  v_posted uuid[];
  v_kind text;
begin
  if p_company_id is null or p_person_id is null then
    return '{}'::uuid[];
  end if;

  select public.ops_si_sm_kind(d.code, d.name)
  into v_kind
  from public.hr_engagements e
  join public.hr_work_assignments a
    on a.engagement_id = e.id
   and a.company_id = p_company_id
   and a.is_primary
   and a.effective_from <= v_today
   and (a.effective_to is null or a.effective_to >= v_today)
  join public.designations d
    on d.company_id = a.company_id
   and d.id = a.designation_id
  where e.company_id = p_company_id
    and e.person_id = p_person_id
    and e.status = 'active'
    and e.start_date <= v_today
    and (e.end_date is null or e.end_date >= v_today)
  order by a.effective_from desc, a.created_at desc
  limit 1;

  if v_kind is null then
    return '{}'::uuid[];
  end if;

  select coalesce(array_agg(s.id), '{}'::uuid[])
  into v_now_station_ids
  from public.stations s
  join public.location_models lm on lm.id = s.location_model_id
  where s.company_id = p_company_id
    and coalesce(s.is_active, true)
    and coalesce(s.hide_from_location_list, false) = false
    and coalesce(s.is_ho, false) = false
    and (
      upper(coalesce(lm.code, '')) in ('NOW', 'AMAZON NOW')
      or upper(coalesce(lm.name, '')) like '%AMAZON NOW%'
    );

  select coalesce(array_agg(distinct a.location_id), '{}'::uuid[])
  into v_posted
  from public.hr_engagements e
  join public.hr_work_assignments a
    on a.engagement_id = e.id
   and a.company_id = p_company_id
   and a.is_primary
   and a.effective_from <= v_today
   and (a.effective_to is null or a.effective_to >= v_today)
   and a.location_id = any(v_now_station_ids)
  where e.company_id = p_company_id
    and e.person_id = p_person_id
    and e.status = 'active'
    and e.start_date <= v_today
    and (e.end_date is null or e.end_date >= v_today);

  return coalesce(v_posted, '{}'::uuid[]);
end;
$$;

create or replace function public.ensure_ops_si_sm_posted_scope_for_person(
  p_company_id uuid,
  p_person_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope uuid[];
  v_existing uuid[];
  v_all boolean;
begin
  if p_company_id is null or p_person_id is null then
    return;
  end if;
  if to_regprocedure('public.sync_ops_si_sm_scope_for_person(uuid, uuid)') is null then
    return;
  end if;

  v_scope := public.ops_si_sm_posted_now_for_person(p_company_id, p_person_id);

  select s.location_scope_ids, coalesce(s.has_all_location_access, false)
  into v_existing, v_all
  from public.people_person_access_scopes s
  where s.company_id = p_company_id
    and s.person_id = p_person_id;

  if v_all is true then
    perform public.sync_ops_si_sm_scope_for_person(p_company_id, p_person_id);
    return;
  end if;

  -- Seed People managed locations only when none have been saved yet.
  -- An explicit non-empty grant stays HR-owned; SI/SM membership sync still
  -- applies the posted-store / same-city cover rule on OpsPulse.
  if cardinality(coalesce(v_scope, '{}'::uuid[])) > 0
     and cardinality(coalesce(v_existing, '{}'::uuid[])) = 0 then
    insert into public.people_person_access_scopes (
      company_id, person_id, location_scope_ids, has_all_location_access, updated_at
    ) values (
      p_company_id, p_person_id, v_scope, false, now()
    )
    on conflict (company_id, person_id) do update
    set location_scope_ids = excluded.location_scope_ids,
        updated_at = now()
    where public.people_person_access_scopes.has_all_location_access is not true
      and cardinality(coalesce(public.people_person_access_scopes.location_scope_ids, '{}'::uuid[])) = 0;
  end if;

  perform public.sync_ops_si_sm_scope_for_person(p_company_id, p_person_id);
end;
$$;

revoke all on function public.ops_si_sm_kind(text, text) from public;
revoke all on function public.ops_si_sm_posted_now_for_person(uuid, uuid) from public;
revoke all on function public.ensure_ops_si_sm_posted_scope_for_person(uuid, uuid) from public;
grant execute on function public.ops_si_sm_kind(text, text) to service_role;
grant execute on function public.ops_si_sm_posted_now_for_person(uuid, uuid) to service_role;
grant execute on function public.ensure_ops_si_sm_posted_scope_for_person(uuid, uuid) to service_role;

create or replace function public.trg_sync_ops_scope_from_work_assignment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_person_id uuid;
  v_company_id uuid;
  v_engagement_id uuid;
begin
  if tg_op = 'DELETE' then
    v_company_id := old.company_id;
    v_engagement_id := old.engagement_id;
  else
    v_company_id := new.company_id;
    v_engagement_id := new.engagement_id;
  end if;

  if tg_op = 'UPDATE' then
    if new.location_id is not distinct from old.location_id
      and new.is_primary is not distinct from old.is_primary
      and new.effective_from is not distinct from old.effective_from
      and new.effective_to is not distinct from old.effective_to
      and new.designation_id is not distinct from old.designation_id
    then
      return new;
    end if;
  end if;

  select e.person_id
  into v_person_id
  from public.hr_engagements e
  where e.id = v_engagement_id
    and e.company_id = v_company_id;

  if v_person_id is not null then
    perform public.ensure_ops_si_sm_posted_scope_for_person(v_company_id, v_person_id);
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_ops_scope_from_work_assignment on public.hr_work_assignments;
create trigger trg_sync_ops_scope_from_work_assignment
after insert or update of location_id, is_primary, effective_from, effective_to, designation_id
or delete
on public.hr_work_assignments
for each row
execute function public.trg_sync_ops_scope_from_work_assignment();

create or replace function public.trg_ensure_ops_si_sm_scope_from_person_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.status = 'active' and new.person_id is not null then
    perform public.ensure_ops_si_sm_posted_scope_for_person(new.company_id, new.person_id);
  end if;
  return new;
end;
$$;

drop trigger if exists zz_ensure_ops_si_sm_scope_from_person_link on public.hr_user_person_links;
create trigger zz_ensure_ops_si_sm_scope_from_person_link
after insert or update of user_id, person_id, status
on public.hr_user_person_links
for each row
execute function public.trg_ensure_ops_si_sm_scope_from_person_link();

create or replace function public.trg_ensure_ops_si_sm_scope_from_person_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.ensure_ops_si_sm_posted_scope_for_person(old.company_id, old.person_id);
    return old;
  end if;
  perform public.ensure_ops_si_sm_posted_scope_for_person(new.company_id, new.person_id);
  return new;
end;
$$;

drop trigger if exists zz_ensure_ops_si_sm_scope_from_person_scope on public.people_person_access_scopes;
create trigger zz_ensure_ops_si_sm_scope_from_person_scope
after insert or update of location_scope_ids, has_all_location_access
on public.people_person_access_scopes
for each row
execute function public.trg_ensure_ops_si_sm_scope_from_person_scope();

create or replace function public.trg_ensure_ops_si_sm_scope_from_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_person_id uuid;
begin
  if pg_trigger_depth() > 8 then
    return new;
  end if;
  if new.product_code is distinct from 'operations' or new.is_active is not true then
    return new;
  end if;

  select l.person_id
  into v_person_id
  from public.hr_user_person_links l
  where l.company_id = new.company_id
    and l.user_id = new.user_id
    and l.status = 'active'
  limit 1;

  if v_person_id is not null then
    perform public.ensure_ops_si_sm_posted_scope_for_person(new.company_id, v_person_id);
  end if;
  return new;
end;
$$;

drop trigger if exists zz_ensure_ops_si_sm_scope_from_membership on public.company_product_memberships;
create trigger zz_ensure_ops_si_sm_scope_from_membership
after insert or update of role_id, is_active, product_code, user_id, location_scope_ids, has_all_location_access
on public.company_product_memberships
for each row
execute function public.trg_ensure_ops_si_sm_scope_from_membership();

-- Backfill current Shift Incharge / Store Manager identities, including people
-- whose DropX One login was created after the People posting.
do $$
declare
  rec record;
begin
  for rec in
    select distinct e.company_id, e.person_id
    from public.hr_engagements e
    join public.hr_work_assignments a
      on a.engagement_id = e.id
     and a.company_id = e.company_id
     and a.is_primary
    join public.designations d
      on d.company_id = a.company_id
     and d.id = a.designation_id
    where e.status = 'active'
      and public.ops_si_sm_kind(d.code, d.name) is not null
  loop
    perform public.ensure_ops_si_sm_posted_scope_for_person(rec.company_id, rec.person_id);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
