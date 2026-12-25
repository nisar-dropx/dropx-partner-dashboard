import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role;
create table location_models (id uuid primary key, code text, name text);
create table stations (
  id uuid primary key, company_id uuid, location_model_id uuid, city text,
  is_active boolean default true, hide_from_location_list boolean default false, is_ho boolean default false
);
create table designations (id uuid primary key, company_id uuid, code text, name text);
create table hr_engagements (
  id uuid primary key, company_id uuid, person_id uuid, status text,
  start_date date, end_date date
);
create table hr_work_assignments (
  id uuid primary key, company_id uuid, engagement_id uuid, designation_id uuid, location_id uuid,
  is_primary boolean, effective_from date, effective_to date, created_at timestamptz default now()
);
create table hr_user_person_links (
  company_id uuid, user_id uuid, person_id uuid, status text
);
create table user_roles (id uuid primary key, company_id uuid, code text, name text);
create table company_product_memberships (
  id uuid primary key default gen_random_uuid(),
  company_id uuid, user_id uuid, role_id uuid, product_code text,
  location_scope_ids uuid[] default '{}', has_all_location_access boolean default false,
  is_active boolean default true, source_system text default 'designation_policy',
  updated_at timestamptz default now()
);
create table people_person_access_scopes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid, person_id uuid, location_scope_ids uuid[] default '{}',
  has_all_location_access boolean default false, updated_at timestamptz default now(),
  unique (company_id, person_id)
);
create table profiles (
  id uuid primary key, company_id uuid, location_scope_ids uuid[] default '{}', updated_at timestamptz default now()
);
`);

await db.exec(`
create or replace function public.sync_ops_si_sm_scope_for_person(p_company_id uuid, p_person_id uuid)
returns void language plpgsql as $$
declare
  v_today date := (timezone('Asia/Kolkata', now()))::date;
  v_now_station_ids uuid[];
  v_posted uuid[];
  v_cover uuid[];
  v_membership record;
  v_role_hay text;
  v_is_si boolean;
  v_is_sm_cover boolean;
  v_non_now uuid[];
  v_next_scope uuid[];
  v_user_id uuid;
begin
  select coalesce(array_agg(s.id), '{}'::uuid[]) into v_now_station_ids
  from stations s join location_models lm on lm.id = s.location_model_id
  where s.company_id = p_company_id and coalesce(s.is_active, true)
    and coalesce(s.hide_from_location_list, false) = false and coalesce(s.is_ho, false) = false
    and (upper(coalesce(lm.code, '')) in ('NOW', 'AMAZON NOW') or upper(coalesce(lm.name, '')) like '%AMAZON NOW%');
  if cardinality(v_now_station_ids) = 0 then return; end if;
  select coalesce(array_agg(distinct a.location_id), '{}'::uuid[]) into v_posted
  from hr_engagements e
  join hr_work_assignments a on a.engagement_id = e.id and a.company_id = p_company_id and a.is_primary
    and a.effective_from <= v_today and (a.effective_to is null or a.effective_to >= v_today)
    and a.location_id = any(v_now_station_ids)
  where e.company_id = p_company_id and e.person_id = p_person_id and e.status = 'active'
    and e.start_date <= v_today and (e.end_date is null or e.end_date >= v_today);
  select coalesce(array_agg(distinct peer.id), '{}'::uuid[]) into v_cover
  from stations posted
  join stations peer on peer.company_id = posted.company_id and peer.id = any(v_now_station_ids)
    and nullif(btrim(lower(coalesce(peer.city, ''))), '') is not null
    and lower(btrim(peer.city)) = lower(btrim(posted.city))
  where posted.company_id = p_company_id and posted.id = any(coalesce(v_posted, '{}'::uuid[]));
  if cardinality(coalesce(v_cover, '{}'::uuid[])) = 0 then v_cover := coalesce(v_posted, '{}'::uuid[]); end if;
  for v_user_id in select l.user_id from hr_user_person_links l
    where l.company_id = p_company_id and l.person_id = p_person_id and l.status = 'active'
  loop
    for v_membership in
      select m.id as membership_id, m.location_scope_ids, ur.code as role_code, ur.name as role_name
      from company_product_memberships m
      left join user_roles ur on ur.id = m.role_id and ur.company_id = p_company_id
      where m.company_id = p_company_id and m.user_id = v_user_id and m.product_code = 'operations'
        and m.is_active and m.has_all_location_access is not true
    loop
      v_role_hay := upper(regexp_replace(concat_ws(' ', v_membership.role_code, v_membership.role_name), '[^A-Za-z0-9]+', ' ', 'g'));
      v_is_si := coalesce(v_membership.role_code, '') in ('OPERATIONS_SIC', 'SIC', 'SI', 'SHIFT_INCHARGE')
        or v_role_hay ~ '(^| )(SHIFT INCHARGE|SHIFT IN CHARGE|SIC)( |$)';
      v_is_sm_cover := coalesce(v_membership.role_code, '') in ('OPERATIONS_SM', 'OPERATIONS_SRSM', 'OPERATIONS_STM', 'SM', 'SRSM')
        or v_role_hay ~ '(^| )(STORE MANAGER|SENIOR STORE MANAGER|SRSM|STORE INCHARGE|STORE IN CHARGE)( |$)';
      if not v_is_si and not v_is_sm_cover then continue; end if;
      select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_non_now
      from unnest(coalesce(v_membership.location_scope_ids, '{}'::uuid[])) x
      where not (x = any(v_now_station_ids));
      if v_is_sm_cover then
        v_next_scope := (select array_agg(distinct x order by x) from unnest(coalesce(v_non_now, '{}'::uuid[]) || v_cover) as x);
      else
        v_next_scope := (select array_agg(distinct x order by x) from unnest(coalesce(v_non_now, '{}'::uuid[]) || v_posted) as x);
      end if;
      update company_product_memberships m
      set location_scope_ids = coalesce(v_next_scope, '{}'::uuid[]), updated_at = now()
      where m.id = v_membership.membership_id
        and m.location_scope_ids is distinct from coalesce(v_next_scope, '{}'::uuid[]);
    end loop;
  end loop;
end;
$$;

create or replace function public.sync_product_membership_scopes_from_person()
returns trigger language plpgsql as $$
begin
  update company_product_memberships membership
  set location_scope_ids = coalesce(new.location_scope_ids, '{}'::uuid[]),
      has_all_location_access = coalesce(new.has_all_location_access, false),
      updated_at = now()
  from hr_user_person_links link
  where link.company_id = new.company_id
    and link.person_id = new.person_id
    and link.status = 'active'
    and membership.company_id = new.company_id
    and membership.user_id = link.user_id
    and membership.is_active = true
    and membership.source_system in ('designation_policy', 'google_workspace', 'person_override');
  return new;
end;
$$;
create trigger trg_sync_membership_scopes_from_person
after insert or update of location_scope_ids, has_all_location_access
on public.people_person_access_scopes
for each row execute function public.sync_product_membership_scopes_from_person();
`);

const sql = readFileSync("supabase/migrations/20261225183000_si_sm_ops_scope_on_login.sql", "utf8");
await db.exec(sql);
await db.exec(sql);

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const company = id(1);
const nowModel = id(2);
const storeA = id(3);
const storeB = id(4);
const otherCity = id(5);
const siDesig = id(6);
const smDesig = id(7);
const siRole = id(8);
const smRole = id(9);
const siPerson = id(10);
const smPerson = id(11);
const siUser = id(12);
const smUser = id(13);
const siEng = id(14);
const smEng = id(15);
const hrPerson = id(18);
const hrUser = id(19);
const hrEng = id(20);

await db.exec(`
insert into location_models values ('${nowModel}', 'NOW', 'NOW');
insert into stations (id, company_id, location_model_id, city) values
  ('${storeA}', '${company}', '${nowModel}', 'Hyderabad'),
  ('${storeB}', '${company}', '${nowModel}', 'Hyderabad'),
  ('${otherCity}', '${company}', '${nowModel}', 'Chennai');
insert into designations values
  ('${siDesig}', '${company}', 'SIC', 'Shift Incharge'),
  ('${smDesig}', '${company}', 'SM', 'Store Manager');
insert into user_roles values
  ('${siRole}', '${company}', 'OPERATIONS_SIC', 'Shift Incharge'),
  ('${smRole}', '${company}', 'OPERATIONS_SM', 'Store Manager');
insert into hr_engagements values
  ('${siEng}', '${company}', '${siPerson}', 'active', '2026-12-15', null),
  ('${smEng}', '${company}', '${smPerson}', 'active', '2026-12-17', null),
  ('${hrEng}', '${company}', '${hrPerson}', 'active', '2026-12-10', null);
insert into hr_work_assignments (id, company_id, engagement_id, designation_id, location_id, is_primary, effective_from) values
  ('${id(16)}', '${company}', '${siEng}', '${siDesig}', '${storeA}', true, '2026-12-15'),
  ('${id(17)}', '${company}', '${smEng}', '${smDesig}', '${storeA}', true, '2026-12-17'),
  ('${id(21)}', '${company}', '${hrEng}', '${siDesig}', '${storeA}', true, '2026-12-10');
`);

assert.equal((await db.query("select count(*)::int n from people_person_access_scopes")).rows[0].n, 3);
assert.deepEqual(
  (await db.query(`select location_scope_ids from people_person_access_scopes where person_id = '${siPerson}'`)).rows[0].location_scope_ids,
  [storeA]
);
assert.deepEqual(
  (await db.query(`select location_scope_ids from people_person_access_scopes where person_id = '${smPerson}'`)).rows[0].location_scope_ids,
  [storeA],
  "Store Manager People managed locations stay on the posted store"
);

await db.exec(`
insert into hr_user_person_links values
  ('${company}', '${siUser}', '${siPerson}', 'active'),
  ('${company}', '${smUser}', '${smPerson}', 'active'),
  ('${company}', '${hrUser}', '${hrPerson}', 'active');
insert into company_product_memberships (company_id, user_id, role_id, product_code, location_scope_ids) values
  ('${company}', '${siUser}', '${siRole}', 'operations', '{}'),
  ('${company}', '${smUser}', '${smRole}', 'operations', '{}'),
  ('${company}', '${hrUser}', '${siRole}', 'operations', '{}');
`);

const siScope = (await db.query(`select location_scope_ids from company_product_memberships where user_id = '${siUser}'`)).rows[0].location_scope_ids;
assert.deepEqual(siScope, [storeA], "Shift Incharge login after posting receives the posted NOW store");

const smScope = [...(await db.query(`select location_scope_ids from company_product_memberships where user_id = '${smUser}'`)).rows[0].location_scope_ids].sort();
assert.deepEqual(smScope, [storeA, storeB].sort(), "Store Manager login after posting receives same-city NOW cover stores");
assert.equal(smScope.includes(otherCity), false);

await db.query(
  `update people_person_access_scopes set location_scope_ids = $1 where person_id = $2`,
  [[storeB], hrPerson]
);
assert.deepEqual(
  (await db.query(`select location_scope_ids from people_person_access_scopes where person_id = '${hrPerson}'`)).rows[0].location_scope_ids,
  [storeB],
  "An explicit non-empty People grant is not overwritten"
);

await db.query(
  `update company_product_memberships set location_scope_ids = '{}' where user_id = $1`,
  [siUser]
);
assert.deepEqual(
  (await db.query(`select location_scope_ids from company_product_memberships where user_id = '${siUser}'`)).rows[0].location_scope_ids,
  [storeA],
  "Clearing an operations membership is repaired from the posted store"
);

await db.close();
console.log("PASS SI/SM OpsPulse scope is applied on login, twice-applied migration, posted store and city cover");
