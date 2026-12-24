process.on('uncaughtException',e=>{console.error(e.stack,e.code,e.position,e.where);process.exit(1)});
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role;
create table nl_loss_month_cases(company_id uuid,month text,case_key text,report text,source_status text,final_seen_at timestamptz,lifecycle_status text default 'recovery_approved_scheduled',source_present boolean default true,amount numeric default 100);
create table nl_case_response_windows(company_id uuid,month text,case_key text,enabled boolean default false,version integer default 0,workflow_status text,activated_by uuid,submitted_by uuid,reviewed_by uuid,response_details jsonb,followup_status text,tt_reference text,tt_url text,followup_on date,recovery_month text,updated_by uuid,updated_by_name text,updated_at timestamptz,unique(company_id,month,case_key));
create table nl_case_response_events(company_id uuid,month text,case_key text,action text,note text,evidence_url text,actor_id uuid,actor_name text,tracking jsonb);
create table nl_loss_recoveries(company_id uuid,month text,case_key text,is_deleted boolean default false,allocations jsonb,deduction_month text,cap_override boolean default false,deduction_timing text default 'current_month',approval_status text default 'approved',source_amount numeric default 100);
create table nl_loss_sources(company_id uuid,recovery_policy jsonb);
create table nl_recovery_waivers(company_id uuid,month text,case_key text,employee_ref text);
create table workforce_payout_publications(id uuid default gen_random_uuid(),company_id uuid,workforce_id uuid,station_id uuid,period_start date,period_end date,revision integer,snapshot jsonb);
create table test_payroll(employee_ref text,salary_month text,payroll_open boolean,payable numeric,paid numeric default 0,processing boolean default false);
create table test_applied(recovery_key text,salary_month text);
create function nl_loss_assert_period_open(uuid,text,text) returns void language plpgsql as $$ begin if $3='closed' then raise exception 'Period closed';end if;end $$;
create function nl_case_recoverable(uuid,text,text) returns boolean language sql as $$ select $3='Recoverable' $$;
create function workforce_bump_payout_period_dependency_revision(uuid,date) returns void language sql as $$ select $$;
create function nl_recovery_bump_payout_months(uuid,text[]) returns void language sql as $$ select $$;
create function nl_recovery_person_exit(uuid,text) returns date language sql as $$ select null::date $$;
create function nl_dispute_recovery_amount(uuid,text,numeric) returns numeric language sql as $$ select $3 $$;
create function nl_recovery_line_applied(uuid,text,uuid default null,date default null,boolean default false) returns text language sql as $$ select min(salary_month) from test_applied where recovery_key=$2 and salary_month is distinct from to_char($4,'YYYY-MM') $$;
create function loss_recovery_payroll_windows(uuid,text[]) returns table(employee_ref text,salary_month text,payroll_open boolean,payable numeric,paid numeric,processing boolean) language sql as $$ select * from test_payroll where employee_ref=any($2) $$;`);
await db.exec(fs.readFileSync('scripts/fixtures/redispute-allocation-keys.sql','utf8'));
await db.exec(fs.readFileSync('scripts/fixtures/redispute-recovery-due-before.sql','utf8'));
const company='00000000-0000-0000-0000-000000000001',actor='00000000-0000-0000-0000-000000000002',person='00000000-0000-0000-0000-000000000003',ref='employee:'+person,wref='workforce:'+person;
const dates=(await db.query("select to_char(now() at time zone 'Asia/Kolkata','YYYY-MM') current,to_char(date_trunc('month',now() at time zone 'Asia/Kolkata')-interval '2 months','YYYY-MM') loss,to_char(date_trunc('month',now() at time zone 'Asia/Kolkata')-interval '1 month','YYYY-MM') prior")).rows[0];
await db.query('insert into nl_loss_sources values($1,$2)',[company,{payroll_start_month:dates.loss}]);
async function seed(key,allocationRef=ref,installments=null){await db.query("insert into nl_loss_month_cases(company_id,month,case_key,report,source_status) values($1,$2,$3,'nl','Recoverable')",[company,dates.loss,key]);await db.query('insert into nl_loss_recoveries(company_id,month,case_key,allocations,deduction_month) values($1,$2,$3,$4,$5)',[company,dates.loss,key,[{ref:allocationRef,amount:100,...(installments?{installments}: {})}],dates.prior]);await db.query("insert into nl_case_response_windows(company_id,month,case_key,enabled,workflow_status,tt_reference) values($1,$2,$3,true,'with_vendor','LSC-ONE')",[company,dates.loss,key]);}
async function act(key,action,extra={}){return (await db.query('select nl_redispute_transition($1,$2,$3,0,$4,$5,$6,\'Reviewer\') w',[company,dates.loss,key,action,{note:'Vendor final response confirms liability',tt_reference:'LSC-ONE',recovery_month:dates.current,...extra},actor])).rows[0].w;}
const due=async(month=dates.current,target='hrms')=>(await db.query('select * from nl_loss_recovery_due($1,$2,$3)',[company,month,target])).rows;
await seed('resume');await db.query('insert into test_payroll(employee_ref,salary_month,payroll_open,payable) values($1,$2,true,1000),($1,$3,true,1000)',[ref,dates.prior,dates.current]);
await db.query("update nl_case_response_windows set enabled=false,workflow_status='lost',recovery_month=$1 where case_key='resume'",[dates.current]);
assert.equal((await due()).length,0,'Reproduce old open-month blockage');
const migration=fs.readFileSync('supabase/migrations/20261130045938_redispute_recovery_followup.sql','utf8');await db.exec(migration);await db.exec(migration);
const ticketMigration=fs.readFileSync('supabase/migrations/20261130051156_preserve_lsc_link_on_final_outcome.sql','utf8');await db.exec(ticketMigration);await db.exec(ticketMigration);
assert.equal((await due()).length,1,'Unpaid line resumes in chosen payroll despite old open payroll');assert.equal((await due())[0].month,dates.loss);assert.equal((await due())[0].deduction_month,dates.current);assert.equal((await due(dates.prior)).length,0,'Never send resumed recovery back to old month');
await db.query('insert into test_applied values($1,$2)',[`${dates.loss}|resume|${ref}`,dates.prior]);assert.equal((await due()).length,0,'Already deducted keys do not repeat');
await seed('closed');await db.exec("update nl_case_response_windows set tt_url='https://example.com/lsc/one' where case_key='closed'");const closed=await act('closed','lost');assert.equal(closed.tt_url,'https://example.com/lsc/one','Final outcome preserves the original LSC URL');assert.equal(closed.recovery_month,dates.current);assert.equal(closed.final_note,'Vendor final response confirms liability');assert.ok(closed.outcome_on);assert.ok(closed.final_recorded_at);
await assert.rejects(()=>act('closed','activate'),/Period closed/);assert.equal((await db.query('select deduction_month from nl_loss_recoveries where case_key=\'closed\'')).rows[0].deduction_month,dates.prior,'Original plan stays unchanged');
await seed('stale');await assert.rejects(()=>act('stale','lost',{tt_reference:'WRONG'}),/recorded LSC/);
await db.exec("update test_payroll set payroll_open=false");await assert.rejects(()=>act('stale','lost'),/closed, paid or processing/);await db.exec('update test_payroll set payroll_open=true');
await db.exec('update test_payroll set processing=true');await assert.rejects(()=>act('stale','lost'),/closed, paid or processing/);await db.exec('update test_payroll set processing=false');
await seed('win');await db.exec("update nl_loss_month_cases set source_status='Non-recoverable' where case_key='win'");assert.equal((await act('win','won')).workflow_status,'won');
await seed('unassigned');await db.exec("delete from nl_loss_recoveries where case_key='unassigned'");assert.equal((await act('unassigned','lost')).workflow_status,'lost');assert.equal((await due()).some(r=>r.case_key==='unassigned'),false,'No invented allocation or debit');
await seed('instalments',ref,[{n:1,amount:40},{n:2,amount:60}]);await db.query('insert into test_applied values($1,$2)',[`${dates.loss}|instalments|${ref}|1`,dates.prior]);await act('instalments','lost');const partial=(await due()).filter(r=>r.case_key==='instalments');assert.equal(partial.length,1);assert.equal(Number(partial[0].amount),60);assert.equal(partial[0].installment_no,2);
await seed('workforce',wref,[{n:1,amount:40},{n:2,amount:60}]);await act('workforce','lost');await db.query('insert into workforce_payout_publications(company_id,workforce_id,period_start,period_end,revision,snapshot) values($1,$2,$3,$3,1,$4)',[company,person,dates.prior+'-01',{worksheet:{deduction_breakdown:[{recoveryKey:`${dates.loss}|workforce|${wref}|1`}]}}]);const wd=(await due(dates.current,'workforce')).filter(r=>r.case_key==='workforce');assert.equal(wd.length,1);assert.equal(Number(wd[0].amount),60);
assert.equal((await db.query("select has_function_privilege('authenticated','nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text)','execute') allowed")).rows[0].allowed,false);
assert.equal((await db.query("select has_function_privilege('service_role','nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text)','execute') allowed")).rows[0].allowed,true);
// Unified final decisions: ticket is optional, payroll selection is automatic.
const unified=fs.readFileSync('supabase/migrations/20261201094744_unified_redispute_outcomes.sql','utf8');
await db.exec(unified);await db.exec(unified);
await seed('no-ticket');await db.exec("update nl_case_response_windows set workflow_status='approved',tt_reference=null where case_key='no-ticket'");
const direct=await act('no-ticket','lost',{tt_reference:'',recovery_month:''});assert.equal(direct.recovery_month,dates.current);assert.equal(direct.tt_reference,null);
await seed('prior-open');await db.query('update test_payroll set payroll_open=false where salary_month=$1',[dates.current]);
const prior=await act('prior-open','lost',{recovery_month:''});assert.equal(prior.recovery_month,dates.prior,'Latest eligible open payroll may be a prior calendar month');
assert.ok((await due(dates.prior)).some(r=>r.case_key==='prior-open'),'Resumed line is due in actual open prior payroll');
await seed('no-open');await db.exec('update test_payroll set payroll_open=false');
const pending=await act('no-open','lost',{recovery_month:''});assert.equal(pending.recovery_month,null);assert.equal(pending.workflow_status,'lost');
assert.equal((await due()).some(r=>r.case_key==='no-open'),false,'No eligible payroll means no deduction');
await db.query('update test_payroll set payroll_open=true where salary_month=$1',[dates.current]);
assert.ok((await due()).some(r=>r.case_key==='no-open'),'Pending final outcome resumes when an eligible payroll opens');
assert.equal((await db.query("select recovery_month from nl_redispute_pending_targets($1) where case_key='no-open'",[company])).rows[0].recovery_month,dates.current);
await seed('unapproved');await db.exec("update nl_case_response_windows set workflow_status='awaiting_review' where case_key='unapproved'");
await assert.rejects(()=>act('unapproved','won',{tt_reference:''}),/Approve the station evidence/);
await seed('without-ticket-win');await db.exec("update nl_case_response_windows set workflow_status='approved',tt_reference=null where case_key='without-ticket-win'");
const win=await act('without-ticket-win','won',{tt_reference:''});assert.equal(win.workflow_status,'won');assert.equal(win.recovery_month,null);assert.equal((await due()).some(r=>r.case_key==='without-ticket-win'),false);
await seed('preserve-ticket');const keep=await act('preserve-ticket','won',{tt_reference:''});assert.equal(keep.tt_reference,'LSC-ONE');
await seed('mixed-refs');await db.query("update nl_loss_recoveries set allocations=$1 where case_key='mixed-refs'",[[{ref,amount:50},{ref:wref,amount:50}]]);
await db.query('insert into test_payroll(employee_ref,salary_month,payroll_open,payable) values($1,$2,true,500)',[wref,dates.prior]);
assert.equal((await act('mixed-refs','lost',{recovery_month:''})).recovery_month,null,'No common eligible month keeps outcome pending');
await db.query('update test_payroll set payroll_open=true where salary_month=$1',[dates.prior]);
assert.equal((await db.query("select nl_redispute_recovery_target($1,$2,'mixed-refs') m",[company,dates.loss])).rows[0].m,dates.prior);
for(const fn of ['nl_redispute_recovery_target(uuid,text,text)','nl_redispute_pending_targets(uuid)'])assert.equal((await db.query("select has_function_privilege('authenticated',$1,'execute') allowed",[fn])).rows[0].allowed,false);

// Operational NL period is independent of payroll, including unallocated cases.
await db.exec("alter table nl_loss_month_cases add column station_code text default 'A';alter table nl_loss_month_cases add column details jsonb default '{}';create table nl_loss_period_closures(company_id uuid,report text,period text,station_code text);");
await db.exec("create or replace function nl_loss_assert_period_open(p_company uuid,p_month text,p_case text) returns void language plpgsql as $$ begin if p_case in ('closed','locked-proof') then raise exception 'Period closed';end if;end $$;");
const cycle=fs.readFileSync('supabase/migrations/20261201160000_redispute_nl_recovery_cycle.sql','utf8');await db.exec(cycle);await db.exec(cycle);
await db.query("insert into nl_loss_month_cases(company_id,month,case_key,report,source_status,station_code) values($1,$2,'oct-final','nl','Recoverable','B')",[company,dates.prior]);
await db.query("insert into nl_loss_month_cases(company_id,month,case_key,report,source_status,station_code,details) values($1,$2,'new-initial','nl','Recoverable','A',$3)",[company,dates.current,{extra:{current_sla_stage:'NL1'},case_status:'pending'}]);
await seed('nl-cycle');await db.exec("delete from nl_loss_recoveries where case_key='nl-cycle'");
const cycled=await act('nl-cycle','lost',{tt_reference:'',recovery_month:''});assert.equal(cycled.recovery_cycle_month,dates.prior,'Use newest published final NL month, even without an allocation');assert.equal(cycled.month,dates.loss,'Original loss key stays unchanged');assert.equal(cycled.recovery_month,null,'NL routing does not invent payroll');
const event=(await db.query("select tracking from nl_case_response_events where case_key='nl-cycle' order by action limit 1")).rows[0].tracking;assert.equal(event.after.recovery_cycle_month,dates.prior,'Final audit includes the NL cycle');
await db.query("insert into nl_loss_period_closures values($1,'nl',$2,'A'),($1,'nl',$3,'A')",[company,dates.prior,dates.loss]);
await assert.rejects(()=>db.query("select nl_loss_assert_period_open($1,$2,'nl-cycle')",[company,dates.loss]),/NL recovery period.*closed/);
await seed('nl-no-open');const noCycle=await act('nl-no-open','lost',{tt_reference:''});assert.equal(noCycle.recovery_cycle_month,null,'Never route into a closed NL period');
await db.exec("update nl_loss_month_cases set details='{\"case_status\":\"resolved\"}' where case_key='new-initial'");
assert.equal((await db.query("select recovery_cycle_month from nl_redispute_cycle_targets($1) where case_key='nl-no-open'",[company])).rows[0].recovery_cycle_month,dates.current,'Pending case becomes visible when a final NL month opens');
assert.equal((await db.query("select recovery_cycle_month from nl_redispute_cycle_targets($1) where case_key='nl-cycle'",[company])).rows[0].recovery_cycle_month,dates.prior,'Recorded cycle stays auditable');
await seed('cycle-win');assert.equal((await act('cycle-win','won',{tt_reference:''})).recovery_cycle_month,null);
for(const fn of ['nl_redispute_cycle_target(uuid,text,text)','nl_redispute_cycle_targets(uuid)','nl_redispute_set_cycle()'])assert.equal((await db.query("select has_function_privilege('authenticated',$1,'execute') allowed",[fn])).rows[0].allowed,false);
// Direct final decisions use one version and a single auditable event.
const directSql=fs.readFileSync('supabase/migrations/20261216153620_direct_redispute_outcomes.sql','utf8');
await db.exec(directSql);await db.exec(directSql);
const evidence={reason:'Item shipped',note:'The item was shipped correctly',tt_reference:'CLOAK1',evidence_url:'https://example.com/file',cctv_not_required:true};
const finalDetails={tt_reference:'',recovery_month:''};
async function submitted(key,owner=person,details=evidence,status='awaiting_review'){
 await seed(key);await db.query('update nl_case_response_windows set workflow_status=$2,tt_reference=null,submitted_by=$3,response_details=$4 where case_key=$1',[key,status,owner,details]);
}
await db.exec("delete from nl_loss_period_closures");
for(const action of ['won','lost']){
 const tid='direct-'+action;
 await submitted(tid);
 const w=await act(tid,action,finalDetails);
 assert.equal(w.workflow_status,action);assert.equal(w.enabled,false);assert.equal(w.version,1);
 assert.equal(w.reviewed_by,actor);assert.equal(w.submitted_by,person);assert.deepEqual(w.response_details,evidence);
 assert.equal(w.recovery_cycle_month,action==='lost'?dates.current:null);
 const events=(await db.query('select * from nl_case_response_events where case_key=$1',[tid])).rows;
 assert.equal(events.length,1);assert.equal(events[0].action,action);
 assert.equal(events[0].tracking.before.workflow_status,'awaiting_review');
 assert.equal(events[0].tracking.after.reviewed_by,actor);
 await assert.rejects(()=>act(tid,action,finalDetails),/shipment changed/);
}
await submitted('own-proof',actor);await assert.rejects(()=>act('own-proof','lost',finalDetails),/Another authorised/);
await submitted('no-proof',person,{});await assert.rejects(()=>act('no-proof','won',finalDetails),/Complete the station evidence/);
await submitted('no-camera',person,{...evidence,cctv_not_required:false});await assert.rejects(()=>act('no-camera','won',finalDetails),/Complete the station evidence/);
await submitted('tracking-review');await assert.rejects(()=>act('tracking-review','tracking'),/Approve the station response/);
for(const state of ['returned','awaiting_station','cancelled']){
 await submitted('blocked-'+state,person,evidence,state);
 await assert.rejects(()=>act('blocked-'+state,'lost',finalDetails),/submitted station response/);
}
await submitted('future');await assert.rejects(()=>act('future','lost',{...finalDetails,outcome_on:'2099-01-01'}),/future/);
assert.equal((await db.query("select count(*)::int n from nl_case_response_windows where workflow_status='awaiting_review' and reviewed_by is not null")).rows[0].n,0);
await submitted('locked-proof');
await assert.rejects(()=>act('locked-proof','won',finalDetails),/closed/);
// A later approval never reopens the case or changes an existing recovery.
await db.exec('create table nl_loss_recovery_events(company_id uuid,month text,case_key text)');
const correctionSql=fs.readFileSync('supabase/migrations/20261224105539_redispute_later_approval.sql','utf8');
await db.exec(correctionSql);await db.exec(correctionSql);
const oldDate=dates.prior+'-01',newDate=dates.current+'-01';
await submitted('later');
await act('later','lost',{...finalDetails,outcome_on:oldDate});
const correct=async(extra={},who=actor,version=1,action='won')=>(await db.query(
 "select nl_redispute_transition($1,$2,'later',$3,$4,$5,$6,'Reviewer') w",
 [company,dates.loss,version,action,{note:'Amazon approved the appeal',station:'A',outcome_on:newDate,later_approval:true,...extra},who])).rows[0].w;
await assert.rejects(()=>correct({later_approval:false}),/not active/);
await assert.rejects(()=>correct({}),/Recovery record/);
await db.exec("delete from nl_loss_recoveries where case_key='later'; update nl_case_response_windows set recovery_month=null where case_key='later'");
await assert.rejects(()=>correct({outcome_on:oldDate}),/approval date/);
await assert.rejects(()=>correct({outcome_on:'2099-01-01'}),/future/);
await assert.rejects(()=>correct({station:'B'}),/station/);
await assert.rejects(()=>correct({},person),/Another authorised/);
await assert.rejects(()=>correct({},actor,1,'lost'),/Only a reviewed/);
await assert.rejects(()=>correct({},actor,0),/changed/);
await db.query("insert into nl_loss_recovery_events values ($1,$2,'later')",[company,dates.loss]);
await assert.rejects(()=>correct(),/Recovery record/);
await db.exec("delete from nl_loss_recovery_events");
const amended=await correct();
assert.equal(amended.workflow_status,'won');assert.equal(amended.enabled,false);
assert.equal(amended.version,2);assert.equal(amended.recovery_cycle_month,null);
assert.equal(amended.recovery_month,null);assert.equal(amended.outcome_on,newDate);
assert.deepEqual(amended.response_details,evidence);
await assert.rejects(()=>correct(),/changed/);
await assert.rejects(()=>correct({},actor,2),/Only a reviewed/);
const log=(await db.query("select action,tracking from nl_case_response_events where case_key='later' order by action")).rows;
assert.deepEqual(log.map(e=>e.action),['lost','won']);
assert.equal(log[1].tracking.before.outcome_on,oldDate);
assert.equal(log[1].tracking.after.outcome_on,newDate);
assert.equal(log[1].tracking.details.later_approval,true);
for(const role of ['anon','authenticated','service_role']){
 assert.equal((await db.query("select has_function_privilege($1,'nl_redispute_transition(uuid,text,text,integer,text,jsonb,uuid,text)','execute') allowed",[role])).rows[0].allowed,role==='service_role');
}
await db.close();console.log('PASS: unified ticket-free outcomes, latest open prior month, pending without payroll, later resumption, mixed allocations, approval gates, idempotency and access');
