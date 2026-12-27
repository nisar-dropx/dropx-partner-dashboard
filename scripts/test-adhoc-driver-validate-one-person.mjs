process.on('uncaughtException', e => { console.error(e.message, e.where ?? '', e.internalQuery ?? ''); process.exit(1); });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create table companies(id uuid primary key);
create table payment_heads(id uuid primary key,company_id uuid,code text);
create table stations(id uuid primary key,company_id uuid,station_code text,is_active boolean default true,unique(company_id,id));
create table designations(id uuid primary key,company_id uuid,code text);
create table workforce(
  id uuid primary key,company_id uuid,full_name text,dropx_id text,designation_id uuid,location_id uuid,
  deleted_at timestamptz,is_active boolean,date_of_join date,last_working_date date,biometric_id text,
  source_profile_id uuid,onboarding_status text,lifecycle_status text,unique(company_id,id)
);
create table fleet_vehicles(id uuid primary key,company_id uuid,vehicle_no text,station_code text,status text);
create table payment_requests(id uuid primary key,company_id uuid,payment_head_id uuid,location_id uuid,location_code text,details jsonb,status text,request_no text,updated_by uuid,requested_by uuid);
create table workforce_payment_allocations(company_id uuid,workforce_id uuid,station_id uuid,status text,effective_from date,effective_to date);
create table field_executive_provider_mappings(company_id uuid,workforce_id uuid,contractor_id uuid,employee_id uuid,field_executive_id uuid,station_id uuid,status text,effective_from date,effective_to date,provider_id uuid,provider_member_id text,pay_type text);
create table attendance_daily(id uuid primary key default gen_random_uuid(),company_id uuid,enrolment_id text,punch_date date,workforce_id uuid,employee_id uuid,contractor_id uuid,field_executive_id uuid,in_time timestamptz,out_time timestamptz,work_minutes int,punch_count int,status text,remark text,worker_type text,worker_name text,location_id uuid,station_code text,updated_at timestamptz,unique(enrolment_id,punch_date));
create table workforce_payout_attendance_overrides(company_id uuid,workforce_id uuid,work_date date,work_day_units numeric);
create table workforce_payout_attendance_values(company_id uuid,workforce_id uuid,effective_from date,effective_to date,quantity numeric);
create table cps_shipment_daily(company_id uuid,work_date date,provider_employee_id text,dropx_emp_code text,station_code text,client text,total_activity int,total_delivery int,c_return int);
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
create function payment_vehicle_service_options(uuid,uuid,date) returns jsonb language sql as $$ select '[]'::jsonb $$;
create function payment_vehicle_service_episodes(uuid,uuid) returns table(episode_id uuid,started_at timestamptz,ended_at timestamptz,evidence jsonb) language sql as $$ select null::uuid,null::timestamptz,null::timestamptz,null::jsonb where false $$;
create function payment_vehicle_service_existing_request(uuid,uuid,uuid,timestamptz,timestamptz,uuid) returns text language sql as $$ select null::text $$;
`);

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const C = id(1), S = id(2), H = id(3), D = id(4), DCD = id(5), DR = id(6), OTHER = id(7);
const eligible = id(10), stale = id(11), driver = id(12), outsider = id(13);
await db.exec(`
insert into companies values('${C}');
insert into stations(id,company_id,station_code) values('${S}','${C}','TEST'),('${OTHER}','${C}','HOME');
insert into payment_heads values('${H}','${C}','ADHOC_DRIVER');
insert into designations values('${D}','${C}','DA'),('${DCD}','${C}','DCD'),('${DR}','${C}','DR');
insert into workforce(id,company_id,full_name,dropx_id,designation_id,location_id,is_active,onboarding_status) values
 ('${eligible}','${C}','Eligible DCD','TLPA3174','${DCD}','${S}',true,'active'),
 ('${stale}','${C}','Stale DCD','TLPA0001','${DCD}','${S}',true,'active'),
 ('${driver}','${C}','Station Driver','DRV1','${DR}','${S}',true,'active'),
 ('${outsider}','${C}','Other Station','HOME1','${DCD}','${OTHER}',true,'active');
`);

const base = readFileSync(new URL('../supabase/migrations/20261104080244_adhoc_driver_reasons_and_absence.sql', import.meta.url), 'utf8');
await db.exec(base);
await db.exec(`
create or replace function public.fin_da_evidence(co uuid, wid uuid, site uuid, day_of_work date)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'active', true,
    'lastDay', case when wid = '${stale}'::uuid then day_of_work - 10 else day_of_work - 1 end
  );
$$;
create or replace function public.adhoc_driver_request_context(p_company uuid,p_station uuid,p_day date)
returns jsonb language sql stable as $$
  select jsonb_build_object('people','[]'::jsonb,'reasons','[]'::jsonb,'vehicles','[]'::jsonb);
$$;
`);

const migration = readFileSync(new URL('../supabase/migrations/20261227113000_adhoc_driver_validate_one_person.sql', import.meta.url), 'utf8');
await db.exec(migration);
await db.exec(migration);

const day = (await db.query(`select (now() at time zone 'Asia/Kolkata')::date::text as day`)).rows[0].day;
const validate = (details, request = null) => db.query(
  'select validate_adhoc_driver_request($1,$2,$3,$4) value',
  [C, 'TEST', JSON.stringify(details), request]
);

const ok = await validate({ reason_key: 'dcd_leave', work_date: day, workforce_id: eligible });
assert.equal(ok.rows[0].value.dropx_id, 'TLPA3174');
await assert.rejects(validate({ reason_key: 'dcd_leave', work_date: day, workforce_id: stale }), /eligible station/);
await assert.rejects(validate({ reason_key: 'dcd_leave', work_date: day, workforce_id: outsider }), /eligible station/);
await assert.rejects(validate({ reason_key: 'dcd_leave', work_date: day, workforce_id: driver }), /eligible station/);
const driverOk = await validate({ reason_key: 'driver_leave', work_date: day, workforce_id: driver });
assert.equal(driverOk.rows[0].value.dropx_id, 'DRV1');

await db.exec('set role authenticated');
await assert.rejects(db.query('select public.adhoc_driver_person_eligible($1,$2,$3,$4,$5)', [C, S, day, eligible, ['DCD']]), /permission denied/);
await db.exec('reset role');

console.log('PASS: one-person driver validation applied twice; live directory rules, stale evidence, station scope and grants');
await db.close();
