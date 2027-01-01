// Resubmitting a returned attendance correction keeps the last return note and date.
// Apply twice. Run from repo root.
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const db = new PGlite();
const C = "00000000-0000-4000-8000-000000000001";
const WORKER = "00000000-0000-4000-8000-0000000000aa";
const MANAGER = "00000000-0000-4000-8000-0000000000bb";
const D = "2026-12-18";

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table employees (id uuid primary key, company_id uuid, is_active boolean default true, deleted_at timestamptz);
  create table contractors (like employees including all);
  insert into employees values ('${WORKER}', '${C}', true, null);
  create table attendance_regularization_requests (
    id uuid primary key default gen_random_uuid(), company_id uuid, profile_type text, profile_id uuid, dropx_id text,
    biometric_id text, full_name text, attendance_date date, current_in_time text, current_out_time text,
    requested_in_time time not null, requested_out_time time, reason_code text, remarks text, attachment_path text,
    attachment_path_out text, status text, request_kind text, review_remarks text, reviewed_by uuid, reviewed_at timestamptz,
    created_at timestamptz default now(), updated_at timestamptz default now());
  create table attendance_regularization_approval_steps (
    id uuid primary key default gen_random_uuid(), company_id uuid, request_id uuid, step_order int, step_name text,
    approver_user_id uuid, approver_person_id uuid, status text, route_id uuid, resolved_via text,
    original_approver_person_id uuid, fallback_reason text, decision_note text, decided_at timestamptz, updated_at timestamptz);
  create function hr_regularization_window_open(uuid, date, date, text, uuid) returns boolean language sql as $$ select true $$;
  create function hr_regularization_day_missing_out(uuid) returns boolean language sql as $$ select true $$;
  create table hr_regularization_rule_assignments (company_id uuid, profile_type text, profile_id uuid, rule_set_id uuid);
  create table hr_regularization_rule_sets (id uuid, company_id uuid, is_active boolean, caps_count_from timestamptz);
  create function hr_regularization_rules(uuid, text, uuid, date)
    returns table (permission_max_per_month int, regularization_max_per_month int) language sql as $$ select 2, 10 $$;
`);

const next = readFileSync("supabase/migrations/20270101140000_regularization_keep_last_return.sql", "utf8");
await db.exec(next);
await db.exec(next);

const one = async (query, params = []) => (await db.query(query, params)).rows[0];
const steps = JSON.stringify([{ step_name: "Reporting manager approval", approver_user_id: MANAGER }]);

const created = await one(
  `select hr_create_attendance_regularization_with_steps($1,'employee',$2,null,null,'Test',$3,null,null,'09:00','18:00','missed_both','Need correction','proof',$4::jsonb,'proof-out') as id`,
  [C, WORKER, D, steps]
);
await db.query(
  `update attendance_regularization_requests
   set status = 'returned', review_remarks = 'Attach clearer CCTV', reviewed_by = $2, reviewed_at = '2026-12-19T04:30:00Z'
   where id = $1`,
  [created.id, MANAGER]
);

const resubmitted = await one(
  `select hr_create_attendance_regularization_with_steps($1,'employee',$2,null,null,'Test',$3,null,null,'09:05','18:05','missed_both','Corrected times','proof',$4::jsonb,'proof-out') as id`,
  [C, WORKER, D, steps]
);
assert.equal(resubmitted.id, created.id, "resubmit reuses the same request");

const row = await one(
  `select status, review_remarks, last_return_note, last_returned_by, to_char(last_returned_at at time zone 'UTC','YYYY-MM-DD HH24:MI') as returned_at
   from attendance_regularization_requests where id = $1`,
  [created.id]
);
assert.equal(row.status, "pending_manager");
assert.equal(row.review_remarks, null, "current-cycle review remarks are cleared");
assert.equal(row.last_return_note, "Attach clearer CCTV");
assert.equal(row.last_returned_by, MANAGER);
assert.equal(row.returned_at, "2026-12-19 04:30");

await db.query(
  `update attendance_regularization_requests
   set status = 'returned', review_remarks = 'Wrong OUT time', reviewed_by = $2, reviewed_at = '2026-12-20T06:00:00Z'
   where id = $1`,
  [created.id, MANAGER]
);
await db.query(
  `select hr_create_attendance_regularization_with_steps($1,'employee',$2,null,null,'Test',$3,null,null,'09:10','18:10','missed_both','Second correction','proof',$4::jsonb,'proof-out')`,
  [C, WORKER, D, steps]
);
const latest = await one(`select last_return_note from attendance_regularization_requests where id = $1`, [created.id]);
assert.equal(latest.last_return_note, "Wrong OUT time", "a later return replaces the previous note");

console.log("PASS regularization resubmit keeps the last return note");
