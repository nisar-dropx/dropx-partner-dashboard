import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {btree_gist} from '@electric-sql/pglite/contrib/btree_gist';
const db = new PGlite({extensions:{btree_gist}});
const company='10000000-0000-4000-8000-000000000001', station='20000000-0000-4000-8000-000000000001',
 helper='30000000-0000-4000-8000-000000000001', user='40000000-0000-4000-8000-000000000001', field='50000000-0000-4000-8000-000000000001', head='60000000-0000-4000-8000-000000000001';
await db.exec(`create schema auth;create role anon;create role authenticated;create role service_role bypassrls;
create table auth.users(id uuid primary key);create table companies(id uuid primary key);
create table helpers(id uuid primary key,company_id uuid,dropx_id text,location_id uuid,date_of_join date);
create table stations(id uuid primary key,company_id uuid);
create table workforce_additional_payment_fields(id uuid primary key,company_id uuid,code text,name text,calculation_type text,default_rate_value numeric,is_active boolean);
create table workforce_deduction_heads(id uuid primary key,company_id uuid,code text,name text,calculation_type text,is_system boolean,is_active boolean);
create table helper_payment_allocations(id uuid primary key,company_id uuid,helper_id uuid,station_id uuid,status text,effective_from date,effective_to date,payment_components jsonb);
create function lock_workforce_payment_allocation_company(uuid) returns void language sql as 'select';`);
const base=readFileSync('supabase/migrations/20261010190000_helper_payout_inputs.sql','utf8').replace(/create extension if not exists pgcrypto;/g,'');
await db.exec(base);
// Dependency revisions are covered by the existing Helper publication suite.
// This fixture changes the source version on each actual importer write.
await db.exec(`create function helper_payout_dependency_state(c uuid,ps date,pe date,rows jsonb)
returns table(helper_id uuid,station_id uuid,payout_source_change_id bigint,payout_dependency_hash text)
language sql as $$select distinct (value->>'helper_id')::uuid,(value->>'station_id')::uuid,
(select count(*) from public.helper_payout_import_batches where company_id=c),'shared-state' from jsonb_array_elements(rows)$$;
insert into companies values('${company}');insert into auth.users values('${user}');insert into stations values('${station}','${company}');
insert into helpers values('${helper}','${company}','KOZA5268','${station}','2026-01-01');
insert into workforce_additional_payment_fields values('${field}','${company}','BONUS','Bonus','units_x_rate',20,true);
insert into workforce_deduction_heads values('${head}','${company}','OTHER','Other Deduction','manual',false,true);
insert into helper_payment_allocations values(gen_random_uuid(),'${company}','${helper}','${station}','active','2026-01-01',null,'[{"pay_schedule":"per_day","calculation_source":"attendance_eligibility"}]');`);
const sql=readFileSync('supabase/migrations/20261205064653_helper_relative_input_actions.sql','utf8');
await db.exec(sql);await db.exec(sql);
const entry=(action,prior,delta,result,type='DEDUCTION')=>({row_number:2,action:'UPSERT',requested_action:action,previous_value:prior,entered_value:delta,numeric_value:result,
 helper_id:helper,station_id:station,dropx_id:'KOZA5268',input_type:type,field_code:type==='DEDUCTION'?'OTHER':type==='ATTENDANCE'?'WORK_DAYS':'BONUS',
 deduction_head_id:type==='DEDUCTION'?head:null,additional_payment_field_id:type==='ADDITIONAL_PAYMENT'?field:null,effective_from:'2026-11-01',effective_to:'2026-11-30',remark:'Saved test remark'});
const version=async(rows)=>(await db.query('select helper_payout_input_action_snapshot($1,$2,$3,$4) h',[company,'2026-11-01','2026-11-30',JSON.stringify(rows)])).rows[0].h;
const save=(n,rows,v,scope=[station])=>db.query('select helper_apply_relative_payout_import($1,$2,$3,$4,$5,$6,$7,$8,$9) id',[company,'2026-11-01','2026-11-30','helper.csv',n.toString(16).padStart(64,'0'),JSON.stringify(rows),user,scope,v]);
let rows=[entry('ADDITION',0,500,500)], v=await version(rows);
const first=await save(1,rows,v);
assert.equal((await save(1,rows,v)).rows[0].id,first.rows[0].id,'Retry does not add twice');
assert.equal(Number((await db.query('select amount from helper_payout_deduction_values')).rows[0].amount),500);
await assert.rejects(save(2,rows,v),/changed after validation/);
rows=[entry('REDUCTION',500,100,400)];await save(2,rows,await version(rows));
rows=[entry('ADDITION',0,2,2,'ADDITIONAL_PAYMENT')];rows[0].rate_value=30;
await save(3,rows,await version(rows));
let value=(await db.query('select * from helper_additional_payment_values')).rows[0];
assert.equal(Number(value.input_value),2);assert.equal(Number(value.rate_value),30);assert.equal(Number(value.final_amount),60);
rows=[entry('ADDITION',2,1,3,'ADDITIONAL_PAYMENT')];rows[0].rate_value=30;
await save(4,rows,await version(rows));
assert.equal(Number((await db.query('select final_amount from helper_additional_payment_values')).rows[0].final_amount),90);
rows=[entry('ADDITION',7,2,9,'ATTENDANCE')];await save(5,rows,await version(rows));
assert.equal(Number((await db.query('select quantity from helper_payout_attendance_values')).rows[0].quantity),9);
for (const [n,rows,scope,pattern] of [
 [6,[entry('REDUCTION',400,500,-100)],[station],/Invalid before/],
 [7,[entry('ADDITION',400,5,410)],[station],/Invalid before/],
 [8,[entry('ADDITION',400,5,405)],[],/scope/],
 [9,[entry('ADDITION',29,2,31,'ATTENDANCE')],[station],/capacity/]
]) await assert.rejects(save(n,rows,await version(rows),scope),pattern);
await db.exec(`create or replace function helper_payout_input_processing_locked(p_company_id uuid,p_helper_id uuid,p_station_id uuid,p_effective_from date,p_effective_to date) returns boolean language sql as 'select true';`);
rows=[entry('ADDITION',400,5,405)];await assert.rejects(save(10,rows,await version(rows)),/Payment Processing/);
assert.equal(Number((await db.query('select count(*) n from helper_payout_input_action_events')).rows[0].n),5);
assert.equal(Number((await db.query('select amount from helper_payout_deduction_values')).rows[0].amount),400);
assert.equal((await db.query("select has_function_privilege('authenticated','helper_apply_relative_payout_import(uuid,date,date,text,text,jsonb,uuid,uuid[],text)','execute') ok")).rows[0].ok,false);
assert.equal((await db.query("select has_table_privilege('service_role','helper_payout_input_action_events','UPDATE') ok")).rows[0].ok,false);
assert.equal((await db.query('select remark from helper_payout_import_rows where input_type=\'DEDUCTION\' order by created_at desc limit 1')).rows[0].remark,'Saved test remark');
await db.close();
console.log('Helper relative actions: repeatable migration, actual inputs, empty Addition, Reduction, units/rate, attendance, retry, stale state, scope, processing lock, audit and private access passed.');
