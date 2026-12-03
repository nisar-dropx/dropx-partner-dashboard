import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('bulk recovery-month scheduling preserves paid money, history, scope and payroll locks',async()=>{
 const db=new PGlite();const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
 const [company,actor,worker,station,other]=[1,2,3,4,5].map(id);
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
   create table profiles(id uuid primary key,is_active boolean);
   create table pay_advances(id uuid primary key,company_id uuid,worker_type text,worker_id uuid,amount numeric,paid_at timestamptz,first_due_period date,installments int,provenance jsonb,unique(company_id,id));
   create table pay_advance_deductions(id uuid default gen_random_uuid(),company_id uuid,advance_id uuid,amount numeric,status text,target_kind text,target_key text,period_start date);
   create table workforce(id uuid,company_id uuid,location_id uuid);create table employees(like workforce);create table contractors(like workforce);
   create table workforce_payout_payment_items(company_id uuid,workforce_id uuid,status text);
   create table workforce_payout_publications(company_id uuid,workforce_id uuid,station_id uuid,period_end date);
   create table hr_payroll_runs(id uuid,company_id uuid,status text,period_start date);
   create table hr_payroll_run_people(company_id uuid,run_id uuid,worker_type text,worker_id uuid);
   create table refresh_calls(company_id uuid);
   create function lock_workforce_payment_allocation_company(uuid) returns void language sql as $$select$$;
   create function workforce_bump_payout_dependency_revision(uuid,boolean) returns void language sql as $$insert into public.refresh_calls values($1)$$;
   create function enqueue_workforce_payout_dependency_refresh(uuid,uuid,uuid,date,date,date) returns void language sql as $$select$$;
   grant select,insert,update on all tables in schema public to service_role;
  `);
  await db.query('insert into profiles values($1,true)',[actor]);
  for(const t of ['workforce','employees']) await db.query(`insert into ${t} values($1,$2,$3)`,[worker,company,station]);
  for(const [n,type,amount,installments]of [[10,'workforce',300,3],[11,'employee',1000,1],[12,'workforce',100,1],[14,'workforce',300,3]])
   await db.query("insert into pay_advances values($1,$2,$3,$4,$5,'2026-11-01','2027-01-01',$6,'{}')",[id(n),company,type,worker,amount,installments]);
  await db.query("insert into pay_advance_deductions(company_id,advance_id,amount,status,target_kind,target_key,period_start) values($1,$2,100,'confirmed','workforce','old','2026-11-01'),($1,$3,100,'confirmed','workforce','done','2026-11-01')",[company,id(10),id(12)]);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261203064522_paid_advance_bulk_recovery_month.sql',import.meta.url),'utf8'));
  async function schedule(ids,month='2026-12-01',expected='2027-01-01',scope=[station]){
   await db.exec('set role service_role');
   try{return (await db.query('select schedule_paid_advance_recovery_month($1,$2,$3,$4,$5::uuid[]) result',[company,actor,month,JSON.stringify(ids.map(n=>({id:id(n),expected_month:expected}))),scope])).rows[0].result;}
   finally{await db.exec('reset role');}
  }
  assert.equal((await schedule([10,11])).updated,2);
  const due=async(type,date,kind=null,key=null)=>(await db.query('select * from pay_advance_due($1,$2,$3,$4,$5,$6)',[company,type,worker,date,kind,key])).rows;
  assert.equal((await due('workforce','2026-12-01')).find(r=>r.advance_id===id(10)).amount,'200');
  assert.equal((await due('employee','2026-12-01'))[0].amount,'1000');
  assert.equal((await due('employee','2027-01-01'))[0].amount,'1000','explicit scheduled balance carries forward if the first month has no recovery');
  assert.equal((await due('workforce','2026-11-01')).length,0);
  assert.equal(Number((await due('workforce','2027-01-01')).find(r=>r.advance_id===id(14)).amount),100,'untouched advances retain their installment plan');
  assert.equal((await due('workforce','2027-04-01')).some(r=>r.advance_id===id(14)),false,'untouched installments do not silently carry forward');
  assert.equal((await due('workforce','2026-11-01','workforce','old')).find(r=>r.advance_id===id(10)).amount,'100','confirmed historical recovery stays intact');
  assert.deepEqual((await db.query('select amount::text,first_due_period::text,installments from pay_advances where id=$1',[id(10)])).rows[0],{amount:'300',first_due_period:'2027-01-01',installments:3});
  assert.equal((await schedule([10],'2026-12-01','2027-01-01')).updated,0,'retrying the original request is idempotent');
  await assert.rejects(schedule([10],'2027-02-01','2027-01-01'),/schedule changed/);
  await assert.rejects(schedule([10],'2027-02-01','2026-12-01',[other]),/allocated locations/);
  await assert.rejects(schedule([12]),/fully deducted/);
  await assert.rejects(schedule([10,12],'2027-02-01','2026-12-01'),/fully deducted|schedule changed/);
  assert.equal((await db.query('select recovery_month::text from pay_advance_recovery_months where advance_id=$1',[id(10)])).rows[0].recovery_month,'2026-12-01','whole bulk request rolls back');
  await db.query("insert into pay_advance_deductions(company_id,advance_id,amount,status,target_kind,target_key) values($1,$2,10,'reserved','workforce','draft')",[company,id(10)]);
  await assert.rejects(schedule([10],'2027-02-01','2026-12-01'),/reservation/);
  await db.query("delete from pay_advance_deductions where status='reserved'");
  await db.query("insert into workforce_payout_payment_items values($1,$2,'processing')",[company,worker]);
  await assert.rejects(schedule([10],'2027-02-01','2026-12-01'),/processing bank/);
  await db.query('delete from workforce_payout_payment_items');
  await db.query("insert into hr_payroll_runs values($1,$2,'locked','2026-12-01')",[id(20),company]);
  await db.query("insert into hr_payroll_run_people values($1,$2,'employee',$3)",[company,id(20),worker]);
  await assert.rejects(schedule([11],'2027-02-01','2026-12-01'),/locked payroll/);
  assert.equal((await db.query('select count(*)::int n from pay_advance_recovery_month_events')).rows[0].n,2);
  assert.equal((await db.query("select has_function_privilege('authenticated','schedule_paid_advance_recovery_month(uuid,uuid,date,jsonb,uuid[])','execute') allowed")).rows[0].allowed,false);

  await db.exec(`alter table pay_advance_deductions add column updated_at timestamptz;alter table workforce_payout_payment_items add column period_start date;
   create table hr_payroll_bank_lines(company_id uuid,run_id uuid,status text);grant select on hr_payroll_bank_lines to service_role;`);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261203080244_advance_recovery_reallocation.sql',import.meta.url),'utf8'));
  await db.query("insert into pay_advances values($1,$2,'workforce',$3,300,'2026-11-01','2026-12-01',1,'{}')",[id(15),company,worker]);
  await db.query("insert into pay_advance_deductions(company_id,advance_id,amount,status,target_kind,target_key,period_start) values($1,$2,100,'reserved','workforce','december','2026-12-01'),($1,$2,50,'confirmed','workforce','october','2026-10-01')",[company,id(15)]);
  const state=async n=>(await db.query("select coalesce(string_agg(id::text||'|'||coalesce(period_start::text,'')||'|'||(amount::numeric(14,2))::text||'|'||status,';' order by id),'') value from pay_advance_deductions where advance_id=$1",[id(n)])).rows[0].value;
  async function move(n,kind='workforce',signature=null,month='2026-11-01',expected='2026-12-01'){
   const observed=signature??await state(n);await db.exec('set role service_role');
   try{return (await db.query('select schedule_paid_advance_recovery_month($1,$2,$3,$4,$5::uuid[],true) result',[company,actor,month,JSON.stringify([{id:id(n),expected_month:expected,expected_state:observed}]),[station]])).rows[0].result;}
   finally{await db.exec('reset role');}
  }
  await assert.rejects(move(15,'workforce','stale'),/deductions changed/);
  await db.query("insert into workforce_payout_payment_items values($1,$2,'paid','2026-11-01')",[company,worker]);
  await assert.rejects(move(15),/paid or processing bank file/);
  await db.query('delete from workforce_payout_payment_items');
  assert.equal((await move(15)).updated,1);
  assert.equal((await db.query("select status from pay_advance_deductions where advance_id=$1 and target_key='december'",[id(15)])).rows[0].status,'reversed');
  assert.equal((await db.query("select status from pay_advance_deductions where advance_id=$1 and target_key='october'",[id(15)])).rows[0].status,'confirmed');
  assert.equal(Number((await due('workforce','2026-11-01')).find(r=>r.advance_id===id(15)).amount),250);
  assert.equal((await due('workforce','2026-12-01')).some(r=>r.advance_id===id(15)),false,'old month cannot take the moved advance again');
  assert.equal((await db.query("select jsonb_array_length(reallocation_details->'released_reservations') n from pay_advance_recovery_month_events where advance_id=$1",[id(15)])).rows[0].n,1,'original reservation evidence retained in audit');
  assert.equal((await schedule([15],'2026-12-01','2026-11-01')).updated,1,'normal rescheduling can restore a formerly excluded destination month');
  assert.equal(Number((await due('workforce','2026-12-01')).find(r=>r.advance_id===id(15)).amount),250);
  await db.query('delete from hr_payroll_runs');await db.query('delete from hr_payroll_run_people');
  await db.query("insert into pay_advances values($1,$2,'employee',$3,500,'2026-11-01','2026-12-01',1,'{}')",[id(16),company,worker]);
  await db.query("insert into hr_payroll_runs values($1,$2,'calculated','2026-12-01')",[id(21),company]);
  await db.query("insert into hr_payroll_run_people values($1,$2,'employee',$3)",[company,id(21),worker]);
  await db.query("insert into pay_advance_deductions(company_id,advance_id,amount,status,target_kind,target_key,period_start) values($1,$2,500,'reserved','people',$3,'2026-12-01')",[company,id(16),id(21)+':employee:'+worker]);
  assert.equal((await move(16,'employee')).updated,1);
  assert.equal(Number((await due('employee','2026-11-01')).find(r=>r.advance_id===id(16)).amount),500);
  assert.equal((await due('employee','2026-12-01')).some(r=>r.advance_id===id(16)),false);
 }finally{await db.close();}
});
