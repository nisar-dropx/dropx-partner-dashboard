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
create table contractors(company_id uuid,designation text,bank_account_no text,id uuid,ifsc_code text);
alter table employees add column id uuid,add column ifsc text;
alter table workforce add column ifsc_code text;

alter table workforce_payout_payment_items add column location_id_snapshot uuid,add column period_start date,add column period_end date,add column settled_amount numeric,add column reversed_amount numeric,add column reversed_at timestamptz;
create table hr_pay_advance_requests(company_id uuid,id uuid,worker_id uuid,worker_type text);
create table payment_requests(id uuid,company_id uuid,location_id uuid,location_code text,request_no text,payment_head_id uuid,
  requested_by uuid,status text,approval_status text,approval_cycle int,work_date date,details jsonb,remarks text,bank_account_no text,
  payment_mode text,payment_reference text,payment_portal text,amount numeric,amount_requested numeric,amount_approved numeric,bank_paid_amount numeric,
  paid_at timestamptz,beneficiary_account_number text,beneficiary_account_no text,beneficiary_account_holder text,account_holder_name text,
  beneficiary_ifsc text,ifsc text,adhoc_reason_key text,adhoc_workforce_id uuid,delivery_performer_workforce_id uuid,delivery_work_date date,
  adhoc_work_date date,delivery_provider_employee_id text,adhoc_provider_employee_id text,delivery_shipment_id text,adhoc_shipment_id text,
  delivery_performer_name text,delivery_identity_confirmed boolean,supporting_document_path text,email text,payment_process_role_ids uuid[],source_id uuid);
create table payment_request_answers(id uuid,company_id uuid,payment_request_id uuid);
create table payment_contacts(company_id uuid,upi_id text,bank_account_no text);
alter table payment_requests add column source_type text,add column requested_for_name text,add column contact_no text;
create table payment_heads(id uuid,company_id uuid,code text);
create table payment_adhoc_driver_rules(company_id uuid,is_active boolean,sort_order int);
create function payment_vehicle_service_options(uuid,uuid,date) returns jsonb language sql as 'select null::jsonb';
alter table workforce add column vehicle_reg_no text;
alter table payment_adhoc_driver_rules add column reason_key text,add column designation_codes text[];
alter table payment_requests add column adhoc_vehicle_id uuid,add column adhoc_deployment_date date;
alter table field_executive_provider_mappings add column payment_method_id uuid,add column payment_values jsonb;
create table payment_methods(id uuid,company_id uuid,code text,is_active boolean);
create table fleet_vehicles(id uuid,company_id uuid,vehicle_no text,source_id uuid,station_code text,deployment_status text,deployment_date date);
create table fleet_vehicle_sources(id uuid,company_id uuid,designation_id uuid,is_active boolean);
create table fleet_da_default_periods(company_id uuid,vehicle_id uuid,station_code text,effective_from date,effective_to date,provider_employee_id text);
insert into payment_adhoc_driver_rules values('${co}',true,1,'dcd_leave',array['DCD','ODCD']);
update workforce set onboarding_status='active',created_at=now()-interval '70 days';
update designations set company_id='${co}',code='DCD';
insert into user_roles values ('${actor}','${co}',true,'finance','FINANCE_ACE',null);
insert into company_product_memberships values ('${co}','${actor}','${actor}',true,'finance',false,array['${station}'::uuid]);
`);
const sql=fs.readFileSync("supabase/migrations/20261225133500_fin_review_and_da_controls.sql","utf8");
await db.exec(sql);await db.exec(sql);
for(const file of ["supabase/migrations/20261226113000_fin_tl_warning_and_batch.sql","supabase/migrations/20261226113100_fin_allow_flagged_destinations.sql","supabase/migrations/20261226113200_fin_absence_detail.sql"]){
 const migration=fs.readFileSync(file,"utf8");
 await db.exec(migration); await db.exec(migration);
}
const query=async s=>(await db.query(s)).rows[0]?.v;
const day="(now() at time zone 'Asia/Kolkata')::date";
const due=()=>query(`select fin_da_due('${co}',a) v from workforce_lifecycle_audit('${co}') a`);
const count=()=>query(`select jsonb_array_length(adhoc_driver_request_context('${co}','${station}',${day})->'people') v`);
assert.equal(await count(),0);
assert.equal(await due(),null);
await db.exec(`insert into cps_shipment_daily(company_id,station_code,work_date,total_activity,source_batch_id) select '${co}','TEST',${day}-i,0,'${co}' from generate_series(1,60) i`);
assert.equal(await due(),15);
await db.exec(`update cps_shipment_daily set dropx_emp_code='TEST1',total_delivery=5,total_activity=5 where work_date=${day}-15`);
assert.equal(await count(),0);
await db.exec(`update cps_shipment_daily set total_activity=3,total_delivery=3,dropx_emp_code='TEST1' where work_date=${day}-8`);
assert.equal(await count(),0);
await db.exec(`update cps_shipment_daily set total_activity=3,total_delivery=3,dropx_emp_code='TEST1' where work_date=${day}-7`);
assert.equal(await count(),1);
await db.exec("update designations set code='ODCD'");
assert.equal(await count(),0);
await db.exec(`update designations set code='DA';
insert into designations(id,company_id,code) values('${actor}','${co}','ODCD');
insert into fleet_vehicle_sources values('${actor}','${co}','${actor}',true);
insert into fleet_vehicles values('${station}','${co}','TESTVAN','${actor}','TEST','deployed',${day}-50);
insert into payment_methods values('${actor}','${co}','PER_PACKET_VAN_RENT_PER_DAY',true);
insert into fleet_da_default_periods values('${co}','${station}','TEST',${day}-30,null,'van1');
insert into field_executive_provider_mappings(company_id,station_id,workforce_id,provider_member_id,payment_method_id,status,effective_from,pay_type,payment_values)
values('${co}','${station}','${person}','van1','${actor}','active',${day}-20,'PER_PACKET','{"DELIVERY":10,"VAN_RENT_PER_DAY":800}');`);
assert.equal(await count(),1);
assert.equal(await query("select 'DA'=any(designation_codes) v from payment_adhoc_driver_rules"),true);
const vans=()=>query(`select count(*)::int v from fin_odcd_people('${co}','TEST',${day})`);
assert.equal(await vans(),0);
await db.exec("update field_executive_provider_mappings set pay_type='PER_PACKET_VAN_RENT_PER_DAY'");
assert.equal(await vans(),1);
await db.exec(`update field_executive_provider_mappings set payment_values='{"DELIVERY":12,"VAN_RENT_PER_DAY":0}'`);
assert.equal(await vans(),0);
await db.exec('delete from field_executive_provider_mappings');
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
await assert.rejects(db.exec("update workforce set is_active=true"),/Finance reactivation/);
await assert.rejects(restore(person),/Only assigned Finance/);
await restore(actor);
assert.equal(await count(),0);
await db.exec(`insert into contractors values('${co}','Team Lead','100 200','${actor}','test');
 insert into payment_requests(id,company_id,location_id,request_no,amount,status,account_holder_name,bank_account_no,ifsc,payment_process_role_ids,requested_by)
 values('${co}','${co}','${station}','TEST',600,'approved','test','1234','test',array['${actor}'::uuid],'${person}')`);
await db.exec("update payment_requests set beneficiary_account_number='100200'");
const review=()=>query("select fin_review_state(p,null) v from payment_requests p");
assert.equal((await review()).teamLeadMatch,true);
assert.equal((await review()).block,null);
await assert.rejects(db.exec("update payment_requests set adhoc_reason_key='high_volume',remarks='ODCD absenteeism'"),/ODCD absent/);
await db.exec(`insert into payment_contacts values('${co}','example@upi','100200')`);
await db.exec("update payment_requests set beneficiary_account_number=null,payment_mode='upi_payment',payment_reference='Example@UPI'");
assert.equal((await review()).teamLeadMatch,true);
assert.equal((await review()).block,null);
await db.exec(`insert into hr_pay_advance_requests values('${co}','${person}','${actor}','contractor');
 update payment_requests set payment_mode='account_transfer',bank_account_no='100200',source_type='pay_advance',source_id='${person}'`);
assert.equal((await review()).teamLeadMatch,false);
await db.exec("update payment_requests set ifsc='wrong'");
assert.equal((await review()).teamLeadMatch,true);
await db.exec(`update payment_requests set source_type=null,ifsc='test',details=jsonb_build_object('adhoc_driver',jsonb_build_object('workforce_id','${person}','work_date',${day}))`);
assert.equal(await query(`select fin_absence_detail('${co}','${co}')->'info'->>'code' v`),'TEST1');
await db.exec("update payment_requests set details=null");
const processRow=()=>db.exec("update payment_requests set status='processing'");
await assert.rejects(processRow(),/Finance approval required/);
const approve=id=>db.exec(`select fin_approve('${co}','${id}','${co}',fin_review_state(p,'${id}')->>'token',null) from payment_requests p`);
await assert.rejects(approve(person),/independent Finance/);
await approve(actor);
await db.exec("update payment_requests set amount=800");
await assert.rejects(processRow(),/Finance approval required/);
await db.exec(`insert into payment_requests(id,company_id,location_id,request_no,amount,status,account_holder_name,bank_account_no,ifsc,payment_process_role_ids,requested_by)
 values('${station}','${co}','${station}','SECOND',200,'approved','test','100200','test',array['${actor}'::uuid],'${person}')`);
const rows=await query(`select jsonb_agg(jsonb_build_object('id',p.id,'token',fin_review_state(p,null)->>'token') order by p.id) v from payment_requests p`);
const batch=(items,id=actor)=>query(`select fin_approve_selected('${co}','${id}','${JSON.stringify(items)}'::jsonb) v`);
await assert.rejects(batch(rows,person),/independent Finance/);
await assert.rejects(batch([rows[0],rows[0]]),/different payments/);
await assert.rejects(batch([rows[0],{...rows[1],token:'stale'}]),/changed/);
assert.equal(await query('select count(*)::int v from fin_payment_reviews'),1);
assert.equal(await batch(rows),2);
await assert.rejects(batch(rows),/already reviewed/);
await processRow();
await assert.rejects(batch(rows),/already processing/);
// Advances approved in the DropX app skip the second Finance review.
const adv='00000000-0000-0000-0000-000000000011', pay='00000000-0000-0000-0000-000000000012', head='00000000-0000-0000-0000-000000000013';
await db.exec(`alter table contractors add column full_name text; alter table employees add column full_name text;
alter table payment_heads add column name text;
alter table payment_requests add column source_system text,add column source_record_id text,add column category text;
alter table hr_pay_advance_requests add column payment_request_id uuid,add column external_source text,add column status text,
 add column decided_by uuid,add column decided_at timestamptz,add column approved_amount numeric,add column worker_name text;
create table hr_pay_advance_steps(company_id uuid,request_id uuid,step_type text,status text,approver_user_id uuid,approved_amount numeric);
update profiles set full_name='Final Approver' where id='${person}';
update contractors set full_name='Worker';
insert into payment_heads values('${head}','${co}','SALARY_ADVANCE','Salary advance');
insert into hr_pay_advance_requests values('${co}','${adv}','${actor}','contractor','${pay}','one_app','approved','${person}',now(),1000,'Worker');
insert into hr_pay_advance_steps values('${co}','${adv}','manager','approved','${actor}',1000),('${co}','${adv}','finance','approved','${person}',1000);
insert into payment_requests(id,company_id,location_id,request_no,payment_head_id,amount,amount_requested,status,approval_status,payment_mode,
 account_holder_name,bank_account_no,ifsc,payment_process_role_ids,requested_by,source_type,source_id,source_system,source_record_id,category)
 values('${pay}','${co}','${station}','PA1','${head}',1000,1000,'approved','APPROVED','account_transfer','Worker','100200','test',
 array['${actor}'::uuid],'${person}','pay_advance','${adv}','PEOPLE_HRMS_PAY_ADVANCE','${adv}','pay_advance');`);
const advState=()=>query(`select fin_review_state(p,'${actor}') v from payment_requests p where id='${pay}'`);
const release=()=>db.exec(`update payment_requests set status='processing',approval_status='PROCESSING' where id='${pay}'`);
await assert.rejects(release(),/Finance approval required/);
const appApproved=fs.readFileSync("supabase/migrations/20261230110000_fin_app_approved_advances_ready.sql","utf8");
await db.exec(appApproved); await db.exec(appApproved);
const ready=await advState();
assert.equal(ready.approved,true); assert.equal(ready.appApproved,true);
assert.equal(ready.reviewer,'Final Approver (DropX app)');
assert.equal(await query(`select count(*)::int v from fin_payment_reviews where request_id='${pay}'`),0);
await assert.rejects(db.exec(`select fin_approve('${co}','${actor}','${pay}','${ready.token}',null)`),/already reviewed/);
for(const change of [
 `update payment_requests set amount=1500 where id='${pay}'`,
 `update payment_requests set amount_requested=1500 where id='${pay}'`,
 `update payment_requests set amount_approved=1500 where id='${pay}'`,
 `update payment_requests set bank_account_no='999' where id='${pay}'`,
 `update payment_requests set beneficiary_account_number='999' where id='${pay}'`,
 `update payment_requests set ifsc='other' where id='${pay}'`,
 `update payment_requests set beneficiary_ifsc='test',ifsc='other' where id='${pay}'`,
 `update payment_requests set beneficiary_account_holder='Someone else' where id='${pay}'`,
 `update payment_requests set payment_mode='upi_payment',payment_reference='x@upi' where id='${pay}'`,
 `update payment_requests set source_system=null where id='${pay}'`,
 `update payment_requests set payment_head_id='${co}' where id='${pay}'`,
 `update hr_pay_advance_requests set payment_request_id='${co}' where id='${adv}'`,
 `update hr_pay_advance_requests set status='pending' where id='${adv}'`,
 `update hr_pay_advance_requests set company_id='${person}' where id='${adv}'`,
 `update hr_pay_advance_steps set status='skipped' where step_type='manager'`,
 `update hr_pay_advance_steps set status='pending' where step_type='finance'`,
 `update hr_pay_advance_steps set approved_amount=500 where step_type='finance'`]){
 await db.exec(`begin; ${change}`);
 assert.equal((await advState()).approved,false,change);
 await assert.rejects(release(),/Finance approval required/,change);
 await db.exec('rollback');
}
await db.exec(`begin; update payment_requests set status='returned',approval_status='RETURNED' where id='${pay}'`);
assert.equal((await advState()).approved,false);
await db.exec('rollback');
// Other payments still need review.
await db.exec(`insert into payment_requests(id,company_id,location_id,request_no,payment_head_id,amount,status,account_holder_name,bank_account_no,ifsc)
 values('${adv}','${co}','${station}','OTHER','${head}',1000,'approved','Worker','100200','test')`);
await assert.rejects(db.exec(`update payment_requests set status='processing' where id='${adv}'`),/Finance approval required/);
const releaseGuard=fs.readFileSync("supabase/migrations/20261230111500_fin_advance_release_from_approved.sql","utf8");
await db.exec(releaseGuard); await db.exec(releaseGuard);
const inTx=async(setup,check)=>{await db.exec(`begin; ${setup}`); await check(); await db.exec('rollback');};
const expectReady=async v=>assert.equal((await advState()).approved,v);
const setPay=s=>`update payment_requests set ${s} where id='${pay}';`;
// Every worker type, legacy rows, resubmission and partial balances.
await inTx(`insert into employees(company_id,id,bank_account_no,ifsc,full_name) values('${co}','${actor}','100200','TEST','Worker');
 update hr_pay_advance_requests set worker_type='employee' where id='${adv}';`,()=>expectReady(true));
await inTx(`update workforce set bank_account_no='100200',ifsc_code='test',full_name='Worker' where id='${person}';
 update hr_pay_advance_requests set worker_type='workforce',worker_id='${person}' where id='${adv}';`,()=>expectReady(true));
for(const ok of [
 `update hr_pay_advance_requests set external_source='payment_advance_requests' where id='${adv}'; update hr_pay_advance_steps set approved_amount=null;`,
 `insert into hr_pay_advance_steps values('${co}','${adv}','manager','skipped','${actor}',null);`,
 setPay(`beneficiary_account_no='100200',beneficiary_account_number='100200',beneficiary_ifsc='TEST',beneficiary_account_holder=' Worker ',amount_approved=1000`),
 setPay(`status='resubmitted',approval_status='RE_APPROVED'`),
 setPay(`status='owner_approved'`),
 setPay(`status='processing',bank_paid_amount=400`)]) await inTx(ok,()=>expectReady(true));
await inTx(`update profiles set full_name=' ' where id='${person}';`,async()=>assert.equal((await advState()).reviewer,'DropX app approval'));
for(const bad of [
 setPay(`amount=null`), setPay(`amount_requested=null`), setPay(`bank_account_no=null`), setPay(`ifsc=' '`),
 setPay(`account_holder_name=null`), setPay(`source_record_id='x'`), setPay(`source_id=null`), setPay(`category='expense'`),
 setPay(`company_id='${person}'`), setPay(`payment_portal='portal'`), setPay(`payment_reference='ref'`),
 setPay(`adhoc_workforce_id='${person}'`), setPay(`details='{"adhoc_driver":{"reason_key":"x"}}'`),
 setPay(`status='resubmitted',approval_status='RE_PENDING'`),
 `update hr_pay_advance_requests set external_source=null where id='${adv}'`,
 `update hr_pay_advance_requests set status='disbursed' where id='${adv}'`,
 `update hr_pay_advance_requests set decided_at=null where id='${adv}'`,
 `update hr_pay_advance_requests set approved_amount=null where id='${adv}'`,
 `update hr_pay_advance_steps set approver_user_id='${actor}' where step_type='finance'`,
 `insert into hr_pay_advance_steps values('${co}','${adv}','hr','queued','${actor}',null)`,
 `update contractors set bank_account_no=null`, `delete from contractors`]) await inTx(bad,()=>expectReady(false));
// A stale click cannot release a closed advance.
for(const closed of ['returned','rejected','cancelled'])
 await inTx(setPay(`status='${closed}',approval_status='${closed.toUpperCase()}'`),()=>assert.rejects(release(),/no longer approved/));
// A changed advance can still be cleared by an independent reviewer.
await inTx(setPay(`bank_account_no='999'`),async()=>{
 await db.exec(`select fin_approve('${co}','${actor}','${pay}','${(await advState()).token}',null)`);
 const s=await advState(); assert.equal(s.approved,true); assert.equal(s.appApproved,false);
 await release();
});
// Direct completion and bank reconciliation after the profile changed mid-flight.
await inTx(setPay(`status='processed',approval_status='PROCESSED'`),()=>expectReady(true));
await inTx(setPay(`status='processing'`)+`update contractors set bank_account_no='555'; select set_config('app.payment_request_bank_settlement','allowed',true);`
 +setPay(`status='processed',bank_paid_amount=1000`),async()=>{});
await db.exec(`select fin_require_review(p) from payment_requests p where id='${pay}'`);
await release();
await db.exec(`update payment_requests set status='processed',approval_status='PROCESSED' where id='${pay}'`);
// A real People Finance decision, not a label, is needed for a reimbursement.
const er='00000000-0000-0000-0000-000000000014';
await db.exec(`
alter table payment_heads add column payment_process_role_ids uuid[];
alter table payment_requests add column created_at timestamptz;
create table hr_expense_claims(company_id uuid,id uuid,claim_request_id uuid,payment_request_id uuid,
 payment_head_id uuid,location_id uuid,claimant_user_id uuid,employee_id uuid,contractor_id uuid,worker_type text,
 status text,claim_no text,purpose text,total_approved numeric,total_claimed numeric,decided_at timestamptz);
create table hr_expense_claim_requests(company_id uuid,id uuid,consumed_claim_id uuid,status text,
 claimant_user_id uuid,employee_id uuid,contractor_id uuid,worker_type text);
create table hr_expense_approval_steps(company_id uuid,claim_id uuid,stage_code text,status text,
 step_order int,decided_by uuid,approver_user_id uuid,decided_at timestamptz);
create table payment_request_approvals(company_id uuid,request_id uuid,payment_request_id uuid,approval_cycle int,
 role_code text,status text,action text,decided_by uuid,approver_user_id uuid,decided_at timestamptz);
create table hr_expense_events(company_id uuid,claim_id uuid,event_type text,actor_user_id uuid,metadata jsonb);
create table hr_expense_items(company_id uuid,claim_id uuid,amount numeric,approved_amount numeric);
insert into payment_heads values('${er}','${co}','EMPLOYEE_REIMBURSEMENT','Employee reimbursement',array['${actor}'::uuid]);
insert into hr_expense_claims values('${co}','${er}','${er}','${er}','${er}','${station}','${actor}',null,'${actor}','contractor',
 'approved_for_payment','C1','Travel',800,900,now());
insert into hr_expense_claim_requests values('${co}','${er}','${er}','approved','${actor}',null,'${actor}','contractor');
insert into hr_expense_approval_steps values('${co}','${er}','finance','approved',2,'${person}','${person}',now()),
 ('${co}','${er}','manager','approved',1,'${station}','${station}',now());
insert into payment_request_approvals values('${co}','${er}','${er}',1,'FINANCE','approved','approved','${person}','${person}',now());
insert into hr_expense_events values('${co}','${er}','sent_to_payment','${person}',
 '{"payment_request_id":"${er}","request_no":"ER1","policy_payable_total":800}');
insert into hr_expense_items values('${co}','${er}',500,400),('${co}','${er}',400,400);
insert into payment_requests(id,company_id,location_id,request_no,payment_head_id,amount,amount_requested,status,approval_status,payment_mode,
 account_holder_name,bank_account_no,ifsc,payment_process_role_ids,requested_by,source_type,source_id,source_system,source_record_id,category,
 approval_cycle,created_at,requested_for_name,remarks,details)
 values('${er}','${co}','${station}','ER1','${er}',800,900,'approved','APPROVED','account_transfer','Worker','100 200','test',
 array['${actor}'::uuid],'${actor}','employee_reimbursement','${er}','PEOPLE_HRMS_REIMBURSEMENT','${er}','employee_reimbursement',
 1,now(),'Worker','Finance-approved reimbursement C1: Travel',
 '{"purpose":"Travel","claim_no":"C1","released_by_finance_user_id":"${person}","policy_payable_total":800,"claimed_total":900,"worker_type":"contractor"}');`);
const erState=()=>query(`select fin_review_list('${co}',null,array['${er}'::uuid]) v`);
const erUpdate=fields=>`update payment_requests set ${fields} where id='${er}'`;
const startER=()=>db.exec(erUpdate("status='processing',approval_status='PROCESSING'"));
assert.equal((await erState()).approved,false);
const claimRule=fs.readFileSync('supabase/migrations/20261230180000_fin_verified_reimbursements.sql','utf8');
await db.exec(claimRule); await db.exec(claimRule);
assert.equal((await erState()).approved,true);
assert.equal((await erState()).reviewer,'Final Approver (People Finance)');
assert.equal((await advState()).appApproved,true);
assert.equal(await query(`select count(*)::int v from fin_payment_reviews where request_id='${er}'`),0);
for(const bad of [
 erUpdate(`source_type=null`), erUpdate(`payment_head_id='${head}'`), erUpdate(`amount=900`),
 erUpdate(`amount_requested=1200`),erUpdate(`amount_approved=900`),erUpdate(`approval_cycle=2`),
 erUpdate(`beneficiary_account_no='555'`),erUpdate(`beneficiary_account_holder='Other'`),
 erUpdate(`beneficiary_ifsc='other'`),erUpdate(`payment_mode='upi_payment',payment_reference='x@upi'`),
 erUpdate(`requested_by='${person}'`), erUpdate(`payment_reference='extra'`),
 `update contractors set bank_account_no='999'`, `delete from hr_expense_events`,
 `delete from payment_request_approvals`, `delete from hr_expense_approval_steps where stage_code='finance'`,
 `update hr_expense_claims set status='paid'`, `update hr_expense_claims set company_id='${actor}'`,
 `update hr_expense_claim_requests set status='cancelled'`, `update hr_expense_items set approved_amount=450`,
 `update hr_expense_approval_steps set status='pending' where stage_code='manager'`,
 `update hr_expense_approval_steps set decided_by='${actor}' where stage_code='finance'`,
 erUpdate(`status='returned'`), erUpdate(`status='cancelled'`), erUpdate(`status='rejected'`)
]) await inTx(bad,async()=>{
 assert.equal((await erState()).approved,false,bad);
 await assert.rejects(startER(),/Finance approval required|no longer approved/,bad);
});
await inTx(erUpdate("amount_requested=800"),async()=>assert.equal((await erState()).approved,true));
await startER();
await db.exec("update hr_expense_claims set status='payment_processing'");
await db.exec(erUpdate("status='processed',approval_status='PROCESSED',bank_paid_amount=800"));
console.log("Finance review, verified reimbursements, protected inactivity, archive, restoration and picker checks passed.");
await db.close();
