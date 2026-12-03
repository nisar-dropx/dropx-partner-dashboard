import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const db=new PGlite();
const C='00000000-0000-0000-0000-000000000001',S='00000000-0000-0000-0000-000000000002';
const E='00000000-0000-0000-0000-000000000003',W='00000000-0000-0000-0000-000000000004';
const ACT='00000000-0000-0000-0000-000000000005',OTHER='00000000-0000-0000-0000-000000000006';
try {
 // Shared financial schema fixture; execute the complete deployed writer below.
 const base=readFileSync('scripts/test-loss-recovery-payroll-migration.mjs','utf8').match(/await db.exec\(`([\s\S]*?)`\);/)[1];
 await db.exec(base);
 for(const file of ['20261015130000_loss_recovery_payroll_deductions.sql','20261016161000_loss_recovery_installments.sql','20261022120000_nl_slp_loss_lifecycle.sql'])
  await db.exec(readFileSync('supabase/migrations/'+file,'utf8'));
 await db.exec(`
 create table contractors(id uuid,company_id uuid,last_working_date date);
 alter table nl_recovery_payables add column if not exists gross numeric, add column if not exists bank_paid numeric;
 create table nl_case_response_windows(company_id uuid,month text,case_key text,enabled boolean,workflow_status text,recovery_month text);
 create table workforce_payout_payment_items(company_id uuid,workforce_id uuid,status text,period_start date,period_end date);
 create table windows(company_id uuid,employee_ref text,salary_month text,payroll_open boolean,payable numeric,paid numeric,processing boolean);
 create table closed(case_key text);
 create function nl_loss_assert_period_open(uuid,text,text) returns void language plpgsql as $$
 begin if exists(select 1 from closed where case_key=$3) then raise exception 'Loss period closed'; end if; end $$;
 create function nl_loss_exception_allowed(uuid,text,text,text,text) returns boolean language sql as $$ select false $$;
 create function loss_recovery_payroll_windows(p_company uuid,p_refs text[])
 returns table(employee_ref text,salary_month text,payroll_open boolean,payable numeric,paid numeric,processing boolean)
 language sql stable as $$ select employee_ref,salary_month,payroll_open,payable,paid,processing from windows where company_id=p_company and employee_ref=any(p_refs) $$;
 create function loss_recovery_prefetch_payroll_windows(p_company uuid,p_refs text[])
 returns void language plpgsql as $$ begin
 create temp table if not exists _lrpw_cache(employee_ref text,salary_month text,payroll_open boolean,payable numeric,paid numeric,processing boolean) on commit drop;
 truncate _lrpw_cache;
 insert into _lrpw_cache select * from loss_recovery_payroll_windows(p_company,p_refs);
 end $$;
 create function loss_recovery_open_payroll_cached(p_ref text,p_month text)
 returns boolean language plpgsql as $$ begin return exists(select 1 from _lrpw_cache where employee_ref=p_ref and salary_month=p_month and payroll_open and not processing and payable>0); end $$;
 create or replace function loss_recovery_people(p_company uuid,p_station uuid)
 returns table(ref text,employee_code text,full_name text,designation text,is_active boolean)
 language sql stable as $$ select * from station_audit_employee_directory(p_company,p_station) $$;
 insert into companies values('${C}','TEST'),('${OTHER}','OTHER');
 insert into stations values('${S}','${C}','TEST');
 insert into nl_loss_sources(account_key,company_id,recovery_policy)
 values('test','${C}','{"payroll_start_month":"2026-01","reserve_other_recoveries":true,"attachment_max_count":5}');
 insert into employees(id,company_id,employee_code,full_name,location_id,is_active,last_working_date)
 values('${E}','${C}','E1','Departed employee','${S}',false,'2026-10-31');
 insert into workforce(id,company_id,dropx_id,full_name,location_id,is_active,last_working_date)
 values('${W}','${C}','W1','Departed DA','${S}',false,'2026-10-31');
 insert into nl_recovery_outcomes(company_id,code,label,allocation_required,deduction_timing)
 values('${C}','recover','Recover',true,'current_month'),('${C}','already_recovered','Bank receipt',false,'none');
 `);
 await db.exec(readFileSync('scripts/fixtures/save-nl-recovery-before-departure-review.sql','utf8'));
 const month=(await db.query("select nl_recovery_deduction_month('nl','2026-09',now(),null,'current_month',5) m")).rows[0].m;
 await db.query("insert into windows select $1,r,$2,true,100000,0,false from unnest($3::text[]) r",[C,month,['employee:'+E,'workforce:'+W]]);
 await db.query("insert into nl_recovery_payables(company_id,employee_ref,salary_month,eligible,payable,gross,bank_paid,source,policy_updated_at) select $1,r,$2,true,100000,100000,null,'fixture',(select updated_at from nl_loss_sources where company_id=$1) from unnest($3::text[])r",[C,month,['employee:'+E,'workforce:'+W]]);
 const add=key=>db.query("insert into nl_loss_month_cases(company_id,report,month,case_key,station_code,amount,source_status) values($1,'nl','2026-09',$2,'TEST',100,'Recoverable')",[C,key]);
 const save=(key,version=0,refs=['employee:'+E])=>db.query(
 "select save_nl_recovery($1,'2026-09',$2,$3,'recover','equal',$4,'Recover from unpaid balance',$5,'Tester','{}',$6) result",
 [C,key,version,JSON.stringify(refs.map(employee_ref=>({employee_ref}))),ACT,JSON.stringify({mode:'full',deduction_month:month})]).then(r=>r.rows[0].result);
 for(const key of ['old','source','closed','processing','receipt']) {await add(key);await save(key);}
 assert.equal((await db.query("select approval_status from nl_loss_recoveries where case_key='old'")).rows[0].approval_status,'proposed');
 const before=(await db.query("select allocations,deduction_month,assigned_at,version from nl_loss_recoveries where case_key='old'")).rows[0];
 await db.exec("update nl_loss_month_cases set amount=200 where case_key='source'; insert into closed values('closed'); update nl_loss_recoveries set outcome_code='already_recovered',approval_note='Verify receipt before closing the balance.' where case_key='receipt'");
 // Give one old case a separate locked month, leaving the other cases unaffected.
 await db.query("update nl_loss_recoveries set deduction_month='2026-01',allocations=jsonb_set(allocations,'{0,salary_month}','\"2026-01\"') where case_key='processing'");
 await db.query("insert into windows values($1,$2,'2026-01',false,100000,0,true)",[C,'employee:'+E]);
 const migration=readFileSync('supabase/migrations/20261203082549_loss_unpaid_balance_without_departure_review.sql','utf8');
 await db.exec(migration); await db.exec(migration);
 await add('new'); assert.equal((await save('new')).approval_status,'approved');
 await add('wf'); assert.equal((await save('wf',0,['workforce:'+W])).approval_status,'approved');
 // New writes still reject processing payments, even with bank_paid=null.
 await db.query("update windows set processing=true,payroll_open=false where employee_ref=$1 and salary_month=$2",['workforce:'+W,month]);
 await add('wf-lock'); await assert.rejects(save('wf-lock',0,['workforce:'+W]),/disabled|closed|bank file|processing/i);
 await db.query("update windows set processing=false,payroll_open=true where employee_ref=$1 and salary_month=$2",['workforce:'+W,month]);
 await db.exec("update nl_recovery_payables set payable=0");
 await add('no-balance'); await assert.rejects(save('no-balance'),/maximum available recovery/i);
 await db.exec("update nl_recovery_payables set payable=100000");
 const reconcile=apply=>db.query('select nl_recovery_release_eligibility_reviews($1,$2,$3,$4) result',[C,ACT,'Policy reconciliation',apply]).then(r=>r.rows[0].result);
 const preview=await reconcile(false);
 assert.deepEqual(preview.filter(x=>x.status==='eligible').map(x=>x.case_key),['old']);
 assert.match(preview.find(x=>x.case_key==='source').reason,/Source amount/);
 assert.match(preview.find(x=>x.case_key==='closed').reason,/closed/);
 assert.match(preview.find(x=>x.case_key==='processing').reason,/processing/);
 assert.equal(preview.some(x=>x.case_key==='receipt'),false);
 const applied=await reconcile(true);
 assert.equal(applied.filter(x=>x.status==='released').length,1);
 assert.match((await db.query("select approval_note from nl_loss_recoveries where case_key='source'")).rows[0].approval_note,/Source amount or response changed/);
 const after=(await db.query("select allocations,deduction_month,assigned_at,version,approval_status from nl_loss_recoveries where case_key='old'")).rows[0];
 assert.deepEqual(after.allocations,before.allocations); assert.equal(after.deduction_month,before.deduction_month);
 assert.equal(after.assigned_at.getTime(),before.assigned_at.getTime());
 assert.equal(after.version,before.version+1);assert.equal(after.approval_status,'approved');
 assert.equal((await reconcile(true)).some(x=>x.status==='released'),false);
 assert.equal((await db.query("select count(*)::int n from nl_loss_recovery_events where case_key='old' and actor_name='Policy reconciliation'")).rows[0].n,1);
 assert.equal((await db.query("select count(*)::int n from nl_loss_lifecycle_events where case_key='old' and actor_name='Policy reconciliation'")).rows[0].n,1);
 assert.deepEqual((await db.query('select nl_recovery_release_eligibility_reviews($1,$2,$3,true) result',[OTHER,ACT,'Other company'])).rows[0].result,[]);
 const access=(await db.query("select has_function_privilege('anon','nl_recovery_release_eligibility_reviews(uuid,uuid,text,boolean)','execute') anon,has_function_privilege('authenticated','nl_recovery_release_eligibility_reviews(uuid,uuid,text,boolean)','execute') authenticated")).rows[0];
 assert.deepEqual(access,{anon:false,authenticated:false});
 console.log('PASS full deployed writer: departed People/DA automatically accepted; zero balance and processing blocked; reconciliation preview/replay/audit/company/source/period/receipt guards preserved.');
} catch(error) {console.error(error.message, error.where || ''); process.exitCode=1;}
finally {await db.close();}
