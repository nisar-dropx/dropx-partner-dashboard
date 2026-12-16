import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function testReportDay(db,{id,company,station,owner,actor,source}) {
 const sql=readFileSync('supabase/migrations/20261216095900_worked_id_report_day_and_split.sql','utf8');
 await db.exec(sql);await db.exec(sql);
 const query=async (sql,args=[]) => (await db.query(sql,args)).rows;
 const [a,b,c,y]=[4501,4502,4503,4504].map(n=>id(n));
 await query("insert into stations(id,company_id,station_code) values($1,$2,'REPORT-B')",[y,company]);
 for(const [worker,code,st] of [[a,'OWN-A',station],[b,'WORK-B',y],[c,'WORK-C',y]]) {
  await query("insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'dropx_id',$2::text))).* from workforce w where id=$3",[worker,code,owner]);
  await query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',gen_random_uuid(),'workforce_id',$1::uuid,'provider_member_id',$2::text,'station_id',$3::uuid))).* from field_executive_provider_mappings m where workforce_id=$4 limit 1",[worker,code,st,owner]);
 }
 const days=['2026-11-25','2026-11-26','2026-11-27'];
 for(const date of days) await query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',gen_random_uuid(),'work_date',$1::date,'station_code','REPORT-B','provider_employee_id','OWN-A','total_delivery',10,'amazon_delivery',7,'swa_delivery',3,'c_return',2,'mfn',1,'delivery_assigned_count',13))).* from cps_shipment_daily s where id=$2",[date,source]);
 const save=(date,st=y,decision='not_worked',version=0)=>query('select save_worked_delivery_review_batch($1,$2,$3)',[company,actor,JSON.stringify([{stationId:st,workerId:a,decision,version,date,reason:'Checked the full day'}])]);
 await assert.rejects(save('2026-11-24'),/fixed|payment/);
 await assert.rejects(save(days[0],id(4203)),/fixed|payment/);
 const extra=id(4505);
 await query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'workforce_id',$2::uuid,'station_id',$3::uuid))).* from field_executive_provider_mappings m where workforce_id=$4 limit 1",[extra,c,y,a]);
 await assert.rejects(save(days[0]),/conflicting/);
 await query('delete from field_executive_provider_mappings where id=$1',[extra]);
 await save(days[0]);
 const [r]=await query('select decision,station_id,payroll_station_id from workforce_worked_id_reviews where workforce_id=$1 and work_date=$2',[a,days[0]]);
 assert.deepEqual(r,{decision:'not_worked',station_id:y,payroll_station_id:station});
 assert.equal((await query("select 1 from workforce_payout_shipment_facts where work_date=$1 and provider_employee_id='OWN-A'",[days[0]])).length,0);
 await assert.rejects(save(days[0]),/Another reviewer/);
 await save(days[0],y,'reopened',1);
 for(const [index,date] of days.slice(1).entries()) {
  const [s]=await query("select id,worked_id_counts(to_jsonb(d)) counts from cps_shipment_daily d where work_date=$1 and provider_employee_id='OWN-A'",[date]);
  const quantities={...s.counts,total_delivery:4,amazon_delivery:3,swa_delivery:1,c_return:1,mfn:0,delivery_assigned_count:5};
  const payload={id:s.id,providerId:'OWN-A',client:'Amazon',counts:s.counts,available:s.counts,quantities};
  const workers=[b,index?c:a].map(workerId=>({workerId,stationId:y,version:0}));
  const split=(over={},pair=workers,worked=!index)=>query('select split_worked_id_report($1,$2,$3,$4,$5,0,$6,$7,$8,$9) result',[company,actor,date,y,a,JSON.stringify({...payload,...over}),JSON.stringify(pair),'Supervisor verified split',worked]);
  await assert.rejects(split({},[workers[0],workers[0]]),/different/);
  await assert.rejects(split({providerId:'CHANGED'}),/changed/);
  await assert.rejects(split({counts:{...s.counts,total_delivery:9}}),/evidence changed/);
  await assert.rejects(split({available:{...s.counts,c_return:0}}),/available counts/);
  await assert.rejects(split({quantities:s.counts}),/Both workers/);
  await assert.rejects(split({quantities:{...quantities,mfn:2}}),/exceeds/);
  await assert.rejects(split({quantities:{...quantities,amazon_delivery:1}}),/Amazon plus/);
  await assert.rejects(split({},[workers[0],{...workers[1],version:9}]),/reviewer|confirm/);
  assert.equal((await query('select 1 from workforce_worked_id_shares where source_shipment_id=$1',[s.id])).length,0);
  const [{result}]=await split();
  assert.deepEqual(new Set(result.affected_workforce_ids),new Set(index?[a,b,c]:[a,b]));
  const facts=await query("select station_code,provider_employee_id id,total_delivery n,c_return,mfn,delivery_assigned_count assigned from workforce_payout_shipment_facts where work_date=$1 and provider_employee_id in ('OWN-A','WORK-B','WORK-C') and total_delivery>0",[date]);
  assert.equal(facts.length,2);
  for(const [key,expected] of Object.entries({n:10,c_return:2,mfn:1,assigned:13}))assert.equal(facts.reduce((n,row)=>n+Number(row[key]),0),expected);
  assert.equal(Number(facts.find(s=>s.id==='WORK-B').n),4);
  const attendance=await query('select workforce_id from workforce_payout_attendance_facts where punch_date=$1 and workforce_id=any($2::uuid[]) and status=\'P\'',[date,[a,b,c]]);
  assert.equal(attendance.length,2);
  assert.deepEqual(new Set(attendance.map(r=>r.workforce_id)),new Set([b,index?c:a]));
  assert.equal(facts.find(r=>r.id==='WORK-B').station_code,'REPORT-B');
  if(!index) assert.equal(facts.find(r=>r.id==='OWN-A').station_code,(await query('select station_code from stations where id=$1',[station]))[0].station_code);
  assert.equal((await query('select station_code from cps_shipment_daily where id=$1',[s.id]))[0].station_code,'REPORT-B');
  await assert.rejects(split(),/review|changed|overlap/);
  if(index){
   const pair=workers.map(w=>({...w,version:1}));
   const reopen=(entries,preview=false)=>query('select reopen_worked_id_split($1,$2,$3,$4,$5,$6,$7,$8)',[company,actor,date,y,s.id,JSON.stringify(entries),'Correct split',preview]);
   await assert.rejects(reopen([pair[0],{...pair[1],version:2}]),/changed/);
   await assert.rejects(reopen([pair[0],pair[0]]),/both/);
   await assert.rejects(query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([{...pair[0],decision:'reopened',date,reason:'One side'}])]),/unassigned|another ID/);
   await reopen(pair,true);
   assert.equal((await query("select 1 from workforce_worked_id_shares where source_shipment_id=$1",[s.id])).length,2);
   await reopen(pair);
   assert.equal((await query("select 1 from workforce_worked_id_shares where source_shipment_id=$1",[s.id])).length,0);
   assert.equal((await query("select 1 from workforce_worked_id_reviews where workforce_id=any($1::uuid[]) and work_date=$2 and decision='reopened'",[[b,c],date])).length,2);
   await assert.rejects(reopen(pair),/changed/);
  }
  assert.equal((await query("select 1 from attendance_punches where punch_date=$1 and account_id=any($2::uuid[])",[date,[a,b,c]])).length,0);
 }
 assert.equal((await query("select station_id from field_executive_provider_mappings where workforce_id=$1",[a]))[0].station_id,station);
 assert.equal((await query("select has_function_privilege('authenticated','split_worked_id_report(uuid,uuid,date,uuid,uuid,integer,jsonb,jsonb,text,boolean)','execute') ok"))[0].ok,false);
 assert.equal((await query("select has_function_privilege('authenticated','reopen_worked_id_split(uuid,uuid,date,uuid,uuid,jsonb,text,boolean)','execute') ok"))[0].ok,false);
 assert.ok((await query("select reloptions from pg_class where oid='workforce_payout_shipment_facts'::regclass"))[0].reloptions.includes('security_invoker=true'));
 console.log('Report-day absence, two-DA split with/without owner, rollback, conservation, stale data, unchanged raw attendance and restricted RPC passed.');
}
