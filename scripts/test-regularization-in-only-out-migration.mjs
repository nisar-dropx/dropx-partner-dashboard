// An approved IN-only correction keeps the real OUT, before or after approval. Apply twice. Run from repo root.
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const db = new PGlite();
const C = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-0000000000ff";
const HR = "00000000-0000-4000-8000-0000000000aa";
const D = "2026-12-18";

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table hr_company_settings (company_id uuid primary key, maximum_daily_minutes int, regularization_close_day int);
  insert into hr_company_settings values ('${C}', 600, 6);
  create table stations (id uuid primary key, station_code text);
  create table employees (id uuid primary key, company_id uuid, is_active boolean default true, deleted_at timestamptz);
  create table contractors (like employees including all);
  create table biometric_enrolments (
    id uuid primary key default gen_random_uuid(), company_id uuid, enrolment_id text, account_id uuid, profile_type text,
    employee_id uuid, contractor_id uuid, worker_type text, location_id uuid,
    effective_from date default '2026-01-01', effective_to date, created_at timestamptz default now());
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
  create table attendance_daily (
    id uuid primary key default gen_random_uuid(), company_id uuid, enrolment_id text, employee_id uuid, employee_code text,
    station_code text, punch_date date, in_time timestamptz, out_time timestamptz, punch_count int default 0,
    work_minutes int default 0, status text, remark text, updated_at timestamptz, worker_type text, field_executive_id uuid,
    contractor_id uuid, location_id uuid, worker_name text, in_source text, out_source text,
    manual_in_request_id uuid, manual_out_request_id uuid, manual_in_approved_by uuid, manual_out_approved_by uuid,
    manual_in_approver_name text, manual_out_approver_name text, manual_in_approved_at timestamptz, manual_out_approved_at timestamptz,
    unique (enrolment_id, punch_date));
  create table attendance_punches (
    id uuid primary key default gen_random_uuid(), company_id uuid, enrolment_id text, punch_time timestamptz, punch_date date,
    calculated boolean default true, punch_order int, account_id uuid, employee_id uuid, contractor_id uuid, field_executive_id uuid);
  create function hr_accrue_comp_off_for_date(date, uuid, text, uuid) returns void language sql as $$ select $$;
  create function hr_regularization_window_open(uuid, date, date, text, uuid) returns boolean language sql as $$ select true $$;
  create table hr_regularization_rule_assignments (company_id uuid, profile_type text, profile_id uuid, rule_set_id uuid);
  create table hr_regularization_rule_sets (id uuid, company_id uuid, is_active boolean, caps_count_from timestamptz);
  create function hr_regularization_rules(uuid, text, uuid, date)
    returns table (permission_max_per_month int, regularization_max_per_month int) language sql as $$ select 2, 1 $$;
`);

const sql = readFileSync("supabase/migrations/20261228103000_regularization_in_only_keeps_actual_out.sql", "utf8");
await db.exec(sql);
await db.exec(sql);

let n = 0;
const one = async (query, params = []) => (await db.query(query, params)).rows[0];
async function person() {
  n += 1;
  const id = `00000000-0000-4000-8000-${String(1000 + n).padStart(12, "0")}`;
  const bio = String(500800 + n);
  await db.query("insert into contractors (id, company_id) values ($1, $2)", [id, C]);
  await db.query("insert into biometric_enrolments (company_id, enrolment_id, account_id, profile_type, contractor_id, worker_type) values ($1,$2,$3,'contractor',$3,'contractor')", [C, bio, id]);
  return { id, bio };
}
const punch = async (p, at, extra = {}) => (await one(
  "insert into attendance_punches (company_id, enrolment_id, punch_time, punch_date, calculated, account_id) values ($1,$2,$3,$4,$5,$6) returning id",
  [C, extra.bio ?? p.bio, `${extra.day ?? D}T${at}:00+05:30`, D, extra.calculated ?? true, extra.owner === undefined ? p.id : extra.owner])).id;
const request = async (p, reason, rin, rout = null) => (await one(
  `insert into attendance_regularization_requests (company_id, profile_type, profile_id, biometric_id, full_name, attendance_date, requested_in_time, requested_out_time, reason_code, status)
   values ($1,'contractor',$2,$3,'Test',$4,$5,$6,$7,'pending_hr') returning id`, [C, p.id, p.bio, D, rin, rout, reason])).id;
const approve = (id) => db.query("select hr_review_attendance_regularization($1,$2,'approved',null,$3,'HR')", [C, id, HR]);
const day = (p) => one(`select to_char(in_time at time zone 'Asia/Kolkata','HH24:MI') i, to_char(out_time at time zone 'Asia/Kolkata','HH24:MI') o,
  work_minutes m, punch_count c, out_source src, manual_in_request_id mi, manual_out_request_id mo from attendance_daily where ltrim(enrolment_id,'0') = $1`, [p.bio]);
const expectDay = async (name, p, i, o, m, c, src) => {
  const row = await day(p);
  assert.deepEqual([row.i, row.o, row.m, row.c, row.src], [i, o, m, c, src], name);
  console.log("PASS", name);
  return row;
};

// Hariprasad: raised before punching out, approved after the OUT was recorded.
let p = await person();
let id = await request(p, "missed_in", "09:00");
await punch(p, "18:15");
await approve(id);
let row = await expectDay("missed IN takes the OUT recorded before approval", p, "09:00", "18:15", 555, 2, "biometric");
assert.equal(row.mi, id); assert.equal(row.mo, null, "a biometric OUT must not claim manual approval");

p = await person();
await approve(await request(p, "missed_in", "09:00"));
await expectDay("no OUT yet: one punch, not a zero-minute pair", p, "09:00", null, 0, 1, null);
await punch(p, "13:00");
await expectDay("a punch after approval completes the day", p, "09:00", "13:00", 240, 2, "biometric");
const late = await punch(p, "18:15", { bio: `00${p.bio}` });
await expectDay("a later OUT extends it, padded ID included", p, "09:00", "18:15", 555, 2, "biometric");
await db.query("update attendance_punches set calculated = false where id = $1", [late]);
await expectDay("an OUT held for review is removed", p, "09:00", "13:00", 240, 2, "biometric");
await db.query("update attendance_punches set calculated = true where id = $1", [late]);
await expectDay("and returns when released", p, "09:00", "18:15", 555, 2, "biometric");
await db.query("update attendance_punches set punch_order = 2 where id = $1", [late]);

p = await person();
await punch(p, "13:35"); await punch(p, "20:25");
await approve(await request(p, "missed_in", "11:08", "13:35"));
await expectDay("the latest punch wins over an earlier one saved on the request", p, "11:08", "20:25", 557, 2, "biometric");

p = await person();
await punch(p, "18:00");
row = (await approve(id = await request(p, "missed_in", "09:00", "18:00")), await expectDay("OUT on the request stays as approved", p, "09:00", "18:00", 540, 2, "manual_regularization"));
assert.equal(row.mo, id);

for (const reason of ["incorrect_in", "late_in_permission"]) {
  p = await person();
  await punch(p, "12:07"); await punch(p, "12:07", { bio: `0${p.bio}` });
  await approve(await request(p, reason, "09:30"));
  await expectDay(`${reason}: the corrected IN punch is never used as OUT`, p, "09:30", null, 0, 1, null);
  await punch(p, "18:30");
  await expectDay(`${reason}: a real OUT still completes the day`, p, "09:30", "18:30", 540, 2, "biometric");
}

p = await person();
await punch(p, "23:55"); await punch(p, "07:09", { day: "2026-12-19" });
await approve(await request(p, "missed_in", "14:30", "23:55"));
await expectDay("a next-day punch beyond the longest shift is ignored", p, "14:30", "23:55", 565, 2, "manual_regularization");

p = await person();
await punch(p, "07:30", { day: "2026-12-19" });
await approve(await request(p, "missed_in", "21:54"));
await expectDay("a night shift closes on the next morning", p, "21:54", "07:30", 576, 2, "biometric");

p = await person();
await punch(p, "18:00", { owner: OTHER }); await punch(p, "17:00", { calculated: false });
await approve(await request(p, "missed_in", "09:00"));
await expectDay("another owner's punch and a held punch are ignored", p, "09:00", null, 0, 1, null);

p = await person();
await approve(await request(p, "missed_both", "09:00", "17:00"));
await punch(p, "20:00");
await expectDay("an approved OUT is never replaced by a punch", p, "09:00", "17:00", 480, 2, "manual_regularization");

p = await person();
await approve(await request(p, "missed_in", "09:00", "17:00"));
await db.query("update attendance_daily set out_time = $2, work_minutes = 486 where enrolment_id = $1", [p.bio, `${D}T17:06:00+05:30`]);
await punch(p, "20:00");
await expectDay("an OUT adjusted by hand is left alone", p, "09:00", "17:06", 486, 2, "manual_regularization");

// Follow-up requests.
const create = (who, reason, rin, rout) => db.query(
  "select hr_create_attendance_regularization_with_steps($1,'contractor',$2,null,$3,'Test',$4,null,null,$5,$6,$7,'explained','proof','[]'::jsonb)",
  [C, who.id, who.bio, D, rin, rout, reason]);
p = await person();
await approve(await request(p, "missed_in", "09:00"));
await create(p, "missed_out", "09:00", "18:00");
console.log("PASS an approved day without OUT accepts one follow-up, inside the monthly limit of 1");
await assert.rejects(create(p, "missed_out", "09:00", "18:00"), /already exists/);
await approve((await one("select id from attendance_regularization_requests where profile_id = $1 and status = 'pending_hr'", [p.id])).id);
await expectDay("the follow-up completes the day", p, "09:00", "18:00", 540, 2, "manual_regularization");
await assert.rejects(create(p, "missed_out", "09:00", "19:00"), /already exists/);
console.log("PASS a completed approved day still rejects another request");

// A payroll lock on the day must not lose the punch.
p = await person();
await approve(await request(p, "missed_in", "09:00"));
await db.exec(`create function lock_day() returns trigger language plpgsql as $$ begin raise exception 'payroll locked'; end $$;
  create trigger lock_day before update on attendance_daily for each row execute function lock_day();`);
await punch(p, "18:00");
assert.equal((await one("select count(*)::int n from attendance_punches where enrolment_id = $1", [p.bio])).n, 1);
await expectDay("a locked day keeps its values and the punch is still stored", p, "09:00", null, 0, 1, null);

const open = await one(`select has_function_privilege('authenticated','public.hr_refresh_regularized_out(uuid,text,date)','execute') a,
  has_function_privilege('anon','public.hr_regularization_actual_out(uuid,timestamptz)','execute') b`);
assert.deepEqual(open, { a: false, b: false });
console.log("All IN-only regularization OUT checks passed");
