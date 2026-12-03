process.on('uncaughtException', e => { console.error(e.message, e.where ?? '', e.internalQuery ?? ''); process.exit(1); });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create table companies(id uuid primary key);
create table payment_heads(id uuid primary key,company_id uuid,code text);
create table stations(id uuid primary key,company_id uuid,station_code text,is_active boolean default true,unique(company_id,id));
create table designations(id uuid primary key,company_id uuid,code text);
create table workforce(id uuid primary key,company_id uuid,full_name text,dropx_id text,designation_id uuid,location_id uuid,deleted_at timestamptz,is_active boolean,date_of_join date,last_working_date date,biometric_id text,source_profile_id uuid,unique(company_id,id));
create table profiles(id uuid primary key,company_id uuid,full_name text);
create table fleet_vehicle_status_history(id uuid primary key,company_id uuid,vehicle_id uuid,vehicle_no text,status_key text,status_label text,status_reason_label text,comment text,expected_operational_date date,started_at timestamptz,ended_at timestamptz,created_at timestamptz default now(),changed_by uuid);
create table fleet_vehicles(id uuid primary key,company_id uuid,vehicle_no text,station_code text,status text);
create table payment_requests(id uuid primary key,company_id uuid,payment_head_id uuid,location_id uuid,location_code text,details jsonb,status text,request_no text,updated_by uuid,requested_by uuid);
create table workforce_payment_allocations(company_id uuid,workforce_id uuid,station_id uuid,status text,effective_from date,effective_to date);
create table field_executive_provider_mappings(company_id uuid,workforce_id uuid,contractor_id uuid,employee_id uuid,field_executive_id uuid,station_id uuid,status text,effective_from date,effective_to date,provider_id uuid,provider_member_id text);
create table attendance_daily(id uuid primary key default gen_random_uuid(),company_id uuid,enrolment_id text,punch_date date,workforce_id uuid,employee_id uuid,contractor_id uuid,field_executive_id uuid,in_time timestamptz,out_time timestamptz,work_minutes int,punch_count int,status text,remark text,worker_type text,worker_name text,location_id uuid,station_code text,updated_at timestamptz,unique(enrolment_id,punch_date));
create table workforce_payout_attendance_overrides(company_id uuid,workforce_id uuid,work_date date,work_day_units numeric);
create table workforce_payout_attendance_values(company_id uuid,workforce_id uuid,effective_from date,effective_to date,quantity numeric);
create table cps_shipment_daily(company_id uuid,work_date date,provider_employee_id text,station_code text,client text,total_activity int,total_delivery int,c_return int);
create table providers(id uuid primary key,company_id uuid,code text,name text);
create table workforce_payout_payment_items(company_id uuid,workforce_id uuid,period_start date,period_end date,status text);
create table workforce_payout_effective_paid_allocations(company_id uuid,credited_workforce_id uuid,period_start date,period_end date);
create table workforce_payroll_runs(id uuid primary key,company_id uuid,status text,period_start date,period_end date);
create table workforce_payroll_items(company_id uuid,payroll_run_id uuid,workforce_id uuid,status text);
create table workforce_payout_publications(company_id uuid,workforce_id uuid,station_id uuid,period_start date,period_end date);
create table test_revisions(company_id uuid,day date);
create table test_refreshes(company_id uuid,workforce_id uuid,station_id uuid);
create function lock_workforce_payment_allocation_company(uuid) returns void language sql as 'select';
create function workforce_bump_payout_period_dependency_revision(uuid,date) returns void language sql as 'insert into public.test_revisions values ($1,$2)';
create function enqueue_workforce_payout_dependency_refresh(uuid,uuid,uuid,date,date,uuid) returns void language sql as 'insert into public.test_refreshes values ($1,$2,$3)';
`);
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const C=id(1),S=id(2),H=id(3),W=id(4),D=id(5),V=id(6),R=id(7),W2=id(8),D2=id(9),W3=id(10),D3=id(11);
await db.exec(`insert into companies values('${C}');insert into stations(id,company_id,station_code) values('${S}','${C}','TEST');insert into payment_heads values('${H}','${C}','ADHOC_DRIVER');
insert into designations values('${D}','${C}','DR'),('${D2}','${C}','DCD'),('${D3}','${C}','ODCD');
insert into workforce(id,company_id,full_name,dropx_id,designation_id,location_id,is_active) values('${W}','${C}','Test Driver','TEST1','${D}','${S}',true),('${W2}','${C}','Test DCD','TEST2','${D2}','${S}',true),('${W3}','${C}','Test ODCD','TEST3','${D3}','${S}',true);
insert into fleet_vehicles values('${V}','${C}','TEST-VAN','TEST','under_service');`);
const migration=readFileSync(new URL('../supabase/migrations/20261104080244_adhoc_driver_reasons_and_absence.sql',import.meta.url),'utf8');
await db.exec(migration);await db.exec(migration);
const day=(await db.query(`select (now() at time zone 'Asia/Kolkata')::date::text as day`)).rows[0].day;
const details=(key='driver_leave',worker=W)=>({reason_key:key,work_date:day,workforce_id:worker});
const validate=async(d,request=null)=>db.query('select validate_adhoc_driver_request($1,$2,$3,$4) value',[C,'TEST',JSON.stringify(d),request]);
const count=async(table,where='true')=>Number((await db.query(`select count(*) n from ${table} where ${where}`)).rows[0].n);
const insert=async(d,status='draft',rid=R)=>db.query(`insert into payment_requests(id,company_id,payment_head_id,location_id,location_code,details,status,request_no) values($1,$2,$3,$4,'TEST',$5,$6,'TEST-REQUEST')`,[rid,C,H,S,JSON.stringify({adhoc_driver:d}),status]);
const status=async(s)=>db.query('update payment_requests set status=$1 where id=$2',[s,R]);

const serviceMigration=readFileSync(new URL('../supabase/migrations/20261203101214_adhoc_vehicle_service_episode.sql',import.meta.url),'utf8');
await db.exec(serviceMigration);await db.exec(serviceMigration);
const yesterday=(await db.query(`select ((now() at time zone 'Asia/Kolkata')::date-1)::text as day`)).rows[0].day;
const before=(await db.query(`select ((now() at time zone 'Asia/Kolkata')::date-2)::text as day`)).rows[0].day;
const tomorrow=(await db.query(`select ((now() at time zone 'Asia/Kolkata')::date+1)::text as day`)).rows[0].day;
const at=(d,h='00:00')=>`${d}T${h}:00+05:30`;
const service=(date=day,episode)=>({reason_key:'vehicle_service',work_date:date,vehicle_id:V,...(episode?{service_episode_id:episode}:{})});
const history=async(n,start,end=null,key='breakdown',vehicle=V)=>db.query(`insert into fleet_vehicle_status_history(id,company_id,vehicle_id,status_key,status_label,status_reason_label,comment,expected_operational_date,started_at,ended_at,changed_by) values($1,$2,$3,$4,$4,'Engine failure','Workshop inspection',$5,$6,$7,$8)`,[id(n),C,vehicle,key,tomorrow,start,end,id(90)]);
const options=async date=>(await db.query('select adhoc_driver_request_context($1,$2,$3) value',[C,S,date])).rows[0].value.vehicles;
await db.query('insert into profiles values($1,$2,$3)',[id(90),C,'Fleet Manager']);
// Present status alone cannot prove either day.
await assert.rejects(validate(service()),/recorded service/);
assert.equal((await options(day)).length,0);
await history(100,at(yesterday,'06:00'),at(day,'09:00'));
await history(101,at(day,'09:00'),null,'under_service');
const result=(await validate(service(yesterday))).rows[0].value;
assert.equal(result.service_episode_id,id(100));
assert.equal(result.service_evidence.timeline.length,2);
assert.equal(result.service_evidence.timeline[0].actor,'Fleet Manager');
assert.equal(result.service_evidence.timeline[0].reason,'Engine failure');
assert.equal(result.service_evidence.timeline[1].expected_operational_date,tomorrow);
assert.equal((await options(day)).length,1);
await validate(service());
for(const invalid of [before,tomorrow]) {
 await assert.rejects(validate(service(invalid)),/today or yesterday/);
 assert.equal((await options(invalid)).length,0);
}
await assert.rejects(validate({...service(),service_episode_id:id(999)}),/recorded service/);
await assert.rejects(db.query('select validate_adhoc_driver_request($1,$2,$3,null)',[id(999),'TEST',JSON.stringify(service())]),/active station/);
await db.exec(`update fleet_vehicles set station_code='OTHER'`);
await assert.rejects(validate(service()),/at this station/);
await db.exec(`update fleet_vehicles set station_code='TEST',status='active'`);
// A repaired vehicle remains valid for the day with recorded downtime.
await db.query('update fleet_vehicle_status_history set ended_at=$1 where id=$2',[at(day,'12:00'),id(101)]);
await validate(service(yesterday));await validate(service());
// A new operational interval starts a distinct service, even on the same day.
await history(102,at(day,'12:00'),at(day,'14:00'),'active');
await history(103,at(day,'14:00'));
assert.equal((await options(day)).length,2);
await assert.rejects(validate(service()),/recorded service/);
await validate(service(day,id(103)));
await insert(service(yesterday,id(100)),'draft');
assert.equal(await count('payment_vehicle_service_claims'),1);
await assert.rejects(insert(service(day,id(100)),'pending',id(20)),/Only one request/);
await status('pending');await status('returned');await status('pending');
await status('rejected');
await assert.rejects(validate(service(yesterday,id(100))),/Only one request/);
await validate(service(yesterday,id(100)),R);
await status('cancelled');
await assert.rejects(insert(service(yesterday,id(100)),'draft',id(21)),/Only one request/);
// Correcting the original request to another service keeps the old reservation.
await db.exec(`update payment_requests set status='returned' where id='${R}'`);
await db.query('update payment_requests set details=$1 where id=$2',[JSON.stringify({adhoc_driver:service(day,id(103))}),R]);
assert.equal(await count('payment_vehicle_service_claims'),2);
await assert.rejects(validate(service(yesterday,id(100))),/Only one request/);
// Unique reservation also blocks any competing claimant at the DB invariant.
await assert.rejects(db.exec(`insert into payment_vehicle_service_claims values('${C}','${id(100)}','${R}',now())`),/duplicate key/);
// Approval is still allowed later; resubmission is not a new backdated claim.
await db.exec('alter table payment_requests disable trigger payment_adhoc_driver_guard');
await db.query(`update payment_requests set status='pending',details=jsonb_set(details,'{adhoc_driver,work_date}',to_jsonb($1::text)) where id=$2`,[before,R]);
await db.exec('alter table payment_requests enable trigger payment_adhoc_driver_guard');
await status('approved');await status('returned');
await assert.rejects(status('pending'),/today or yesterday/);
await assert.rejects(validate(service(before,id(103)),R),/today or yesterday/);
await db.exec(`alter table payment_requests disable trigger payment_adhoc_driver_guard;update payment_requests set status='draft' where id='${R}';alter table payment_requests enable trigger payment_adhoc_driver_guard;`);
await assert.rejects(status('pending'),/today or yesterday/);
// Midnight boundaries, including a future episode and an old closed episode.
const V2=id(60);
await db.exec(`insert into fleet_vehicles values('${V2}','${C}','BOUNDARY-VAN','TEST','breakdown')`);
await history(200,at(before),at(yesterday),'breakdown',V2);
await history(201,at(tomorrow),null,'breakdown',V2);
assert.equal((await options(day)).filter(x=>x.id===V2).length,0);
assert.equal((await options(yesterday)).filter(x=>x.id===V2).length,0);
await assert.rejects(validate({...service(),vehicle_id:V2}),/recorded service/);
await db.query('update fleet_vehicle_status_history set started_at=$1 where id=$2',[at(day),id(201)]);
await validate({...service(),vehicle_id:V2});
// Existing legacy request blocks another claim without rewriting historic records.
await db.exec('alter table payment_requests disable trigger payment_adhoc_driver_guard');
await insert({...service(),vehicle_id:V2},'processed',id(61));
await db.exec('alter table payment_requests enable trigger payment_adhoc_driver_guard');
await assert.rejects(validate({...service(),vehicle_id:V2}),/Only one request/);
// Leave rules and access restrictions are unchanged.
await validate(details());
await assert.rejects(validate({...details(),work_date:yesterday}),/Use today/);
await db.exec('set role authenticated');
await assert.rejects(db.exec('select * from payment_vehicle_service_claims'),/permission denied/);
await assert.rejects(db.query('select payment_vehicle_service_episodes($1,$2)',[C,V]),/permission denied/);
await db.exec('reset role');
console.log('PASS: repeatable migration; IST dates, exact-day evidence, service grouping, duplicate reservations, corrections, legacy claims, stale submissions, approval continuity and access isolation');
await db.close();
