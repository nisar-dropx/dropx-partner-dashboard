// Reuse the same synthetic database setup and lifecycle migrations as the legacy regression test.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
const co='00000000-0000-0000-0000-000000000001', person='00000000-0000-0000-0000-000000000002',station='00000000-0000-0000-0000-000000000003',actor='00000000-0000-0000-0000-000000000004';
const fixture=fs.readFileSync('scripts/test-workforce-lifecycle.mjs','utf8').split('await db.exec(`')[1].split('`);')[0];
await db.exec(fixture.replaceAll('${station}',station).replaceAll('${co}',co).replaceAll('${actor}',actor).replaceAll('${person}',person));
await db.exec(fs.readFileSync("supabase/migrations/20261108113505_workforce_lifecycle_control.sql","utf8"));
await db.exec('create table biometric_enrolments(profile_type text,worker_type text,account_id uuid,employee_id uuid,field_executive_id uuid)');
await db.exec(fs.readFileSync("supabase/migrations/20261108115834_workforce_lifecycle_review_safeguards.sql","utf8"));
await db.exec(`
alter table workforce add column date_of_join date, add column bank_account_no text, add column designation text;
alter table designations add column code text,add column name text,add column company_id uuid;
alter table profiles add column full_name text;
alter table attendance_daily add column employee_id uuid, add column enrolment_id text, add column in_time time, add column out_time time,add column work_minutes int;
alter table hr_leave_requests add column start_date date;
alter table workforce_payment_allocations add column station_id uuid,add column effective_to date,add column effective_from date;
alter table field_executive_provider_mappings add column contractor_id uuid,add column employee_id uuid,add column field_executive_id uuid,add column pay_type text,add column provider_id uuid;
alter table cps_shipment_daily add column total_delivery numeric,add column source_batch_id uuid,add column provider_employee_id text,add column provider_employee_name text,add column client text;
create table workforce_payout_attendance_overrides(company_id uuid,workforce_id uuid,work_date date,work_day_units numeric);
create table workforce_payout_attendance_values(company_id uuid,workforce_id uuid,effective_to date,quantity numeric);
create table workforce_payout_payment_items(company_id uuid,workforce_id uuid,status text);
create table user_roles(id uuid,company_id uuid,is_active boolean,product_code text,code text,location_access_mode text);
create table company_product_memberships(company_id uuid,role_id uuid,user_id uuid,is_active boolean,product_code text,has_all_location_access boolean,location_scope_ids uuid[]);
create table providers(id uuid,company_id uuid,code text,name text);
create table employees(company_id uuid,designation_id uuid,bank_account_no text);
create table contractors(company_id uuid,designation text,bank_account_no text);
create table payment_requests(id uuid,company_id uuid,location_id uuid,location_code text,request_no text,payment_head_id uuid,
  requested_by uuid,status text,approval_status text,approval_cycle int,work_date date,details jsonb,remarks text,bank_account_no text,
  payment_mode text,payment_reference text,payment_portal text,amount numeric,amount_requested numeric,amount_approved numeric,bank_paid_amount numeric,
  paid_at timestamptz,beneficiary_account_number text,beneficiary_account_no text,beneficiary_account_holder text,account_holder_name text,
  beneficiary_ifsc text,ifsc text,adhoc_reason_key text,adhoc_workforce_id uuid,delivery_performer_workforce_id uuid,delivery_work_date date,
  adhoc_work_date date,delivery_provider_employee_id text,adhoc_provider_employee_id text,delivery_shipment_id text,adhoc_shipment_id text,
  delivery_performer_name text,delivery_identity_confirmed boolean,supporting_document_path text,email text,payment_process_role_ids uuid[],source_id uuid);
create table payment_request_answers(id uuid,company_id uuid,payment_request_id uuid);
create table payment_heads(id uuid,company_id uuid,code text);
create table payment_adhoc_driver_rules(company_id uuid,is_active boolean,sort_order int);
create function payment_vehicle_service_options(uuid,uuid,date) returns jsonb language sql as 'select null::jsonb';
update workforce set onboarding_status='active',created_at=now()-interval '70 days';
update designations set company_id='${co}',code='DCD';
insert into user_roles values ('${actor}','${co}',true,'finance','FINANCE_ACE',null);
insert into company_product_memberships values ('${co}','${actor}','${actor}',true,'finance',false,array['${station}'::uuid]);
`);
const sql=fs.readFileSync("supabase/migrations/20261225133500_fin_review_and_da_controls.sql","utf8");
await db.exec(sql);await db.exec(sql);
const query=async s=>(await db.query(s)).rows[0]?.v;
const day="(now() at time zone 'Asia/Kolkata')::date";
const due=()=>query(`select fin_da_due('${co}',a) v from workforce_lifecycle_audit('${co}') a`);
const count=()=>query(`select jsonb_array_length(adhoc_driver_request_context('${co}','${station}',${day})->'people') v`);
assert.equal(await count(),0);
assert.equal(await due(),null);
await db.exec(`insert into cps_shipment_daily(company_id,station_code,work_date,total_activity,source_batch_id) select '${co}','TEST',${day}-i,0,'${co}' from generate_series(1,60) i`);
assert.equal(await due(),15);
await db.exec(`update cps_shipment_daily set dropx_emp_code='TEST1',total_delivery=5,total_activity=5 where work_date=${day}-15`);
assert.equal(await count(),1);
assert.equal(await due(),null);
await db.exec(`update cps_shipment_daily set total_delivery=0,total_activity=0;
 insert into hr_leave_requests(company_id,requested_profile_id,status,start_date,end_date) values('${co}','${person}','approved',${day}-1,${day})`);
assert.equal(await due(),null);
await db.exec(`delete from hr_leave_requests;insert into field_executive_provider_mappings(company_id,workforce_id,provider_member_id,station_id,status,effective_from) values('${co}','${person}','example','${station}','active',${day}-70)`);
assert.equal(await due(),15);
await db.exec(`insert into workforce_lifecycle_automation_settings(company_id,enabled) values('${co}',true) on conflict(company_id) do update set enabled=true`);
const sweep=()=>query("select workforce_lifecycle_sweep() v");
const a=await sweep();assert.equal(a[0]?.status,'inactive',JSON.stringify(a));
assert.equal(await due(),60);
const b=await sweep();assert.equal(b[0]?.status,'offboarded',JSON.stringify(b));
const restore=id=>db.exec(`select workforce_lifecycle_transition('${co}','${person}','rejoin','${id}','verified return',(x->>'updated_at')::timestamptz,(x->>'version')::int,false) from workforce_lifecycle_audit('${co}') x`);
await db.exec(`insert into profiles(id,company_id,is_active) values('${person}','${co}',true)`);
await assert.rejects(restore(person),/Only assigned Finance/);
await restore(actor);
assert.equal(await count(),0);
await db.exec(`insert into contractors values('${co}','Team Lead','100 200');
 insert into payment_requests(id,company_id,location_id,request_no,amount,status,account_holder_name,bank_account_no,ifsc,payment_process_role_ids,requested_by)
 values('${co}','${co}','${station}','TEST',600,'approved','test','1234','test',array['${actor}'::uuid],'${person}')`);
await assert.rejects(db.exec("update payment_requests set beneficiary_account_number='100200'"),/Team Lead/);
await assert.rejects(db.exec("update payment_requests set adhoc_reason_key='high_volume',remarks='ODCD absenteeism'"),/ODCD absent/);
const processRow=()=>db.exec("update payment_requests set status='processing'");
await assert.rejects(processRow(),/Finance approval required/);
const approve=id=>db.exec(`select fin_approve('${co}','${id}','${co}',fin_review_state(p,'${id}')->>'token',null) from payment_requests p`);
await assert.rejects(approve(person),/independent Finance/);
await approve(actor);
await db.exec("update payment_requests set amount=800");
await assert.rejects(processRow(),/Finance approval required/);
await approve(actor);await processRow();
console.log("Finance review, protected inactivity, archive, restoration and picker checks passed.");
await db.close();
