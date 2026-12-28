import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const company = id(1);
const migration = readFileSync(new URL("../supabase/migrations/20261228120000_people_report_handover_and_store_routes.sql", import.meta.url), "utf8");

await db.exec(`
create role anon; create role authenticated; create role service_role;
create table designations (id uuid primary key, company_id uuid, code text, name text, is_active boolean default true);
create table hr_designation_mappings (company_id uuid, designation_id uuid, can_be_reporting_manager boolean);
create table hr_people (id uuid primary key, company_id uuid, status text default 'active');
create table hr_engagements (id uuid primary key, company_id uuid, person_id uuid, status text default 'active');
create table hr_work_assignments (
  id uuid primary key, company_id uuid, engagement_id uuid, designation_id uuid, location_id uuid,
  is_primary boolean default true, is_top_level boolean default false,
  effective_from date, effective_to date, updated_by uuid, updated_at timestamptz
);
create table hr_reporting_relationships (
  id uuid primary key default gen_random_uuid(), company_id uuid, subject_assignment_id uuid, manager_assignment_id uuid,
  relationship_type text default 'solid_line', is_primary boolean default true, effective_from date, effective_to date,
  created_by uuid, updated_by uuid, updated_at timestamptz
);
create table hr_audit_log (id uuid primary key default gen_random_uuid(), company_id uuid, actor_user_id uuid, entity_type text, entity_id uuid, action text, before_data jsonb, after_data jsonb);
create table hr_approval_workflow_routes (
  id uuid primary key default gen_random_uuid(), company_id uuid, workflow_code text, requester_designation_id uuid, location_id uuid, requester_person_id uuid,
  route_name text, level_1_designation_id uuid, level_1_search_scope text, level_1_fallback_mode text, level_1_fallback_person_id uuid,
  level_2_required boolean, level_2_designation_id uuid, level_2_search_scope text, level_2_fallback_mode text, level_2_fallback_person_id uuid,
  hr_final_required boolean, hr_final_designation_id uuid, hr_final_search_scope text, hr_final_fallback_mode text, hr_final_fallback_person_id uuid,
  skip_managing_partner_after_senior_head boolean, priority integer, is_active boolean
);
-- Minimal copy of the live RPC: close the old link, open the new one, audit it.
create function hr_apply_reporting_manager_changes(p_company_id uuid, p_actor_user_id uuid, p_effective_from date, p_changes jsonb)
returns integer language plpgsql as $$
begin
  if exists (select 1 from jsonb_array_elements(p_changes) c where c->>'manager_assignment_id' = '${id(666)}') then raise exception 'forced failure'; end if;
  update hr_reporting_relationships r set effective_to = p_effective_from - 1
    from jsonb_array_elements(p_changes) c
    where r.subject_assignment_id = (c->>'subject_assignment_id')::uuid and r.effective_from < p_effective_from and (r.effective_to is null or r.effective_to >= p_effective_from);
  insert into hr_reporting_relationships(company_id, subject_assignment_id, manager_assignment_id, effective_from)
    select p_company_id, (c->>'subject_assignment_id')::uuid, (c->>'manager_assignment_id')::uuid, p_effective_from from jsonb_array_elements(p_changes) c;
  insert into hr_audit_log(company_id, entity_type, action, after_data)
    values (p_company_id, 'reporting_relationship', 'manager_reassigned', jsonb_build_object('source', current_setting('app.people_tree_source', true)));
  return jsonb_array_length(p_changes);
end $$;
create function hr_guard_reporting_fan_in() returns trigger language plpgsql as $$ begin return null; end $$;
create trigger hr_reporting_relationship_fan_in_guard after insert on hr_reporting_relationships
  referencing new table as new_reporting_relationships for each statement execute function hr_guard_reporting_fan_in();
`);

const today = (await db.query("select ((now() at time zone 'Asia/Kolkata')::date)::text d")).rows[0].d;
const day = (offset) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const codes = { SM: 10, SRSM: 11, SIC: 12, SI: 13, PE: 14, HK_P: 15, PC: 16 };
for (const [code, n] of Object.entries(codes)) {
  await db.query("insert into designations values ($1,$2,$3,$4,true)", [id(n), company, code, `${code} name`]);
  await db.query("insert into hr_designation_mappings values ($1,$2,$3)", [company, id(n), code === "SM" || code === "SRSM"]);
}
const person = async (n, status = "active") => {
  await db.query("insert into hr_people values ($1,$2,'active')", [id(n), company]);
  await db.query("insert into hr_engagements values ($1,$2,$3,$4)", [id(n), company, id(n), status]);
};
const assign = (n, engagement, code, location, from, to = null) => db.query(
  "insert into hr_work_assignments(id,company_id,engagement_id,designation_id,location_id,effective_from,effective_to) values ($1,$2,$3,$4,$5,$6,$7)",
  [id(n), company, id(engagement), id(codes[code]), id(location), from, to]);
const report = (subject, manager) => db.query(
  "insert into hr_reporting_relationships(company_id,subject_assignment_id,manager_assignment_id,effective_from) values ($1,$2,$3,$4)",
  [company, id(subject), id(manager), day(-60)]);
const managerOf = async (subject) => (await db.query(
  "select manager_assignment_id m from hr_reporting_relationships where subject_assignment_id=$1 and effective_to is null", [id(subject)])).rows.map((row) => row.m);

for (const workflow of ["leave_request", "attendance_regularization", "reimbursement"]) {
  await db.query(`insert into hr_approval_workflow_routes(company_id,workflow_code,requester_designation_id,route_name,level_1_designation_id,level_2_required,hr_final_required,skip_managing_partner_after_senior_head,priority,is_active)
    values ($1,$2,$3,'SIC route',$4,false,false,true,100,true)`, [company, workflow, id(codes.SIC), id(codes.SM)]);
}

// Must be repeatable.
await db.exec(migration);
await db.exec(migration);
const routes = await db.query("select d.code, count(*)::int n from hr_approval_workflow_routes r join designations d on d.id=r.requester_designation_id group by 1 order by 1");
assert.deepEqual(routes.rows, [{ code: "HK_P", n: 3 }, { code: "PE", n: 3 }, { code: "SI", n: 3 }, { code: "SIC", n: 3 }]);

for (const n of [100, 200, 201, 300, 400, 500, 501]) await person(n);
await person(202, "inactive");

// Promotion at the same store: the active report follows, the exited one does not.
await assign(1000, 100, "SM", 50, day(-90));
await assign(2000, 200, "PC", 50, day(-90));
await assign(2020, 202, "PC", 50, day(-90));
await report(2000, 1000);
await report(2020, 1000);
await db.query("update hr_work_assignments set effective_to=$2 where id=$1", [id(1000), day(-1)]);
assert.deepEqual(await managerOf(2000), [id(1000)], "nothing moves before the new assignment exists");
await assign(1001, 100, "SRSM", 50, today);
assert.deepEqual(await managerOf(2000), [id(1001)]);
assert.deepEqual(await managerOf(2020), [id(1000)]);
const audit = await db.query("select after_data->>'source' s from hr_audit_log where action='manager_reassigned'");
assert.deepEqual(audit.rows, [{ s: "promotion_report_handover" }]);

// Transfer to another store: left for the explicit handover.
await assign(3000, 300, "SM", 51, day(-90));
await assign(2010, 201, "PC", 51, day(-90));
await report(2010, 3000);
await db.query("update hr_work_assignments set effective_to=$2 where id=$1", [id(3000), day(-1)]);
await assign(3001, 300, "SM", 52, today);
assert.deepEqual(await managerOf(2010), [id(3000)]);

// New record saved first, old one closed afterwards.
await assign(4000, 400, "SM", 53, day(-90));
await assign(5000, 500, "PC", 53, day(-90));
await report(5000, 4000);
await assign(4001, 400, "SRSM", 53, today);
assert.deepEqual(await managerOf(5000), [id(4000)]);
await db.query("update hr_work_assignments set effective_to=$2 where id=$1", [id(4000), day(-1)]);
assert.deepEqual(await managerOf(5000), [id(4001)]);

// A failed handover never blocks the promotion and leaves an audit record.
await person(600);
await assign(6000, 600, "SM", 54, day(-90), day(-1));
await assign(5010, 501, "PC", 54, day(-90));
await report(5010, 6000);
await assign(666, 600, "SRSM", 54, today);
assert.equal((await db.query("select count(*)::int n from hr_work_assignments where id=$1", [id(666)])).rows[0].n, 1);
assert.equal((await db.query("select count(*)::int n from hr_audit_log where action='report_handover_failed'")).rows[0].n, 1);

console.log("People report handover and store routes: ok");
await db.close();
