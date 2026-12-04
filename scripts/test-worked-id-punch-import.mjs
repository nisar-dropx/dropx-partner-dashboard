import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
export async function testPunchImport(db,{id,company,station,owner,actor,source}){
 const sql=readFileSync('supabase/migrations/20261204101213_worked_id_punch_bulk_import.sql','utf8');await db.exec(sql);await db.exec(sql);
 const recipient=id(5200),providerOwner=id(5201),days=['2026-11-26','2026-11-27'];
 for(const [i,w] of [recipient,providerOwner].entries()){
  await db.query("insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'dropx_id',$2::text))).* from workforce w where id=$3",[w,'PUNCH'+i,owner]);
  await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'workforce_id',$2::uuid,'provider_member_id',$3::text))).* from field_executive_provider_mappings m where workforce_id=$4 limit 1",[id(5202+i),w,'PUNCH'+i,owner]);
 }
 for(const day of days){
  await db.query("insert into attendance_punches(id,company_id,account_id,location_id,punch_date,source) values(gen_random_uuid(),$1,$2,$3,$4,'biometric')",[company,recipient,station,day]);
  await db.query("insert into attendance_daily(id,company_id,workforce_id,location_id,punch_date,status) values(gen_random_uuid(),$1,$2,$3,$4,'P')",[company,recipient,station,day]);
 }
 const entry=(date,decision,version=0)=>({workflow:'punch',workerId:recipient,stationId:station,date,decision,version,reason:'Verified actual work with station evidence',shares:[]});
 const save=(entries,preview=false)=>db.query('select save_worked_id_import_batch($1,$2,$3,$4)',[company,actor,JSON.stringify(entries),preview]);
 const count=async()=>Number((await db.query('select count(*) n from workforce_worked_id_reviews where workforce_id=$1',[recipient])).rows[0].n);
 await save(days.map(day=>entry(day,'not_worked')),true);assert.equal(await count(),0,'Preview makes no saved decisions');
 await assert.rejects(save([entry(days[0],'not_worked'),entry(days[1],'not_worked',99)]),/Update 2.*Another reviewer/);assert.equal(await count(),0,'Invalid later row rolls back all previous updates');
 await save(days.map(day=>entry(day,'not_worked')));
 assert.equal(await count(),2);
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=any($2::date[]) and status='P'",[recipient,days])).rows[0].n),0,'Bulk absence removes payable attendance');
 assert.equal(Number((await db.query('select count(*) n from attendance_punches where account_id=$1',[recipient])).rows[0].n),2,'Raw biometric punches preserved');
 await save(days.map(day=>entry(day,'reopened',1)));
 const sourceId=id(5205),counts={total_delivery:8,amazon_delivery:8,swa_delivery:0,c_return:4,mfn:12,mfn_return:0,assigned_count:24,delivery_assigned_count:8,pickup_assigned_count:16};
 await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||$1::jsonb)).* from cps_shipment_daily s where id=$2",[JSON.stringify({...counts,id:sourceId,work_date:days[0],provider_employee_id:'PUNCH1'}),source]);
 const worked={...entry(days[0],'worked',2),shares:[{source_shipment_id:sourceId,source_counts:counts,quantities:counts,owner_worked:false}]};
 await save([worked],true);assert.equal((await db.query('select decision from workforce_worked_id_reviews where workforce_id=$1 and work_date=$2',[recipient,days[0]])).rows[0].decision,'reopened');
 await assert.rejects(save([{...worked,shares:[{...worked.shares[0],source_counts:{...counts,total_delivery:99}}]}]),/changed|match|source/i);
 await save([worked]);
 const q=(await db.query('select quantities from workforce_worked_id_shares where review_id in(select id from workforce_worked_id_reviews where workforce_id=$1 and work_date=$2)',[recipient,days[0]])).rows[0].quantities;
 assert.deepEqual(q,counts,'Delivery, C-return and MFN work transferred exactly once');
 const facts=(await db.query("select provider_employee_id,total_delivery,c_return,mfn from workforce_payout_shipment_facts where work_date=$1 and provider_employee_id in ('PUNCH0','PUNCH1')",[days[0]])).rows;
 for(const [metric,total] of [['total_delivery',8],['c_return',4],['mfn',12]])assert.equal(facts.reduce((n,r)=>n+Number(r[metric]),0),total,'No duplicate '+metric+' payout');
 assert.equal(facts.filter(r=>r.provider_employee_id==='PUNCH0').reduce((n,r)=>n+Number(r.total_delivery),0),8,'Recipient receives the work under their own mapped ID');
 await assert.rejects(save([worked]),/Another reviewer/);
 await assert.rejects(save([entry(days[0],'not_worked',3),entry(days[0],'not_worked',3)]),/appears twice/);
 await assert.rejects(save([entry(days[0],'not_worked',3),entry('2026-12-01','not_worked')]),/one payout month/);
 await assert.rejects(save(Array(201).fill(entry(days[1],'not_worked',2))),/1–200/);
 assert.equal((await db.query("select has_function_privilege('authenticated','save_worked_id_import_batch(uuid,uuid,jsonb,boolean)','execute') ok")).rows[0].ok,false);
 console.log('Punch Excel SQL: preview rollback, later-row atomic failure, absence/reopen, preserved punches, dated source versions, all-metric conservation, duplicate/month limits and service-only access passed.');
}
