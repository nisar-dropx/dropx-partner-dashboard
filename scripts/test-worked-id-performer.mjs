import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
export async function testPerformer(db,{id,company,station,worker,owner,actor,source}){
 await db.exec('create table if not exists location_models(id uuid primary key,code text)');
 const sql=readFileSync('supabase/migrations/20261203093333_worked_id_performer_assignment.sql','utf8');await db.exec(sql);await db.exec(sql);
 const y=id(2500),z=id(2501),model=id(2502),src=id(2503),own=id(2504),date='2026-11-14';
 await db.query("insert into location_models values($1,'XPT')",[model]);
 await db.query("insert into stations(id,company_id,station_code,parent_station_id,location_model_id) values($1,$3,'TESTY',$4,$5),($2,$3,'OTHER',null,null)",[y,z,company,station,model]);
 await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'station_id',$2::uuid,'provider_member_id','BORROWER-Y'))).* from field_executive_provider_mappings m where company_id=$3 and workforce_id=$4 limit 1",[id(2505),y,company,worker]);
 for(const [sid,member,count] of [[src,'OWNER',100],[own,'BORROWER-Y',5]])await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'station_code','TESTY','provider_employee_id',$3::text,'total_delivery',$4::numeric,'amazon_delivery',$4::numeric))).* from cps_shipment_daily s where id=$5",[sid,date,member,count,source]);
 const counts=(await db.query('select worked_id_counts(to_jsonb(s)) c from cps_shipment_daily s where id=$1',[src])).rows[0].c;
 const assign=(version,st=y,c=counts)=>db.query('select assign_worked_id_performer($1,$2,$3,$4,$5,$6,$7,$8)',[company,actor,worker,st,date,version,'Verified actual worker at Y with station team',JSON.stringify([{id:src,counts:c,ownerWorked:false}])]);
 assert.equal((await db.query('select worked_id_station_family($1,$2,$3) ok',[company,station,y])).rows[0].ok,true);
 assert.equal((await db.query('select worked_id_station_family($1,$2,$3) ok',[company,y,z])).rows[0].ok,false);
 await assert.rejects(assign(0,y,{...counts,total_delivery:99}),/evidence changed/);
 await assign(0);
 const facts=(await db.query('select station_code,provider_employee_id,total_delivery from workforce_payout_shipment_facts where work_date=$1',[date])).rows;
 assert.equal(facts.reduce((n,s)=>n+Number(s.total_delivery),0),105);
 assert.ok(facts.every(s=>s.station_code==='TESTY'&&s.provider_employee_id==='BORROWER-Y'),'Work reported at Y, mapped owner X: pay actual worker at Y once');
 const attendance=(await db.query('select status,location_id from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows;
 assert.equal(attendance.length,1);assert.equal(attendance[0].status,'P');assert.equal(attendance[0].location_id,y);
 await assert.rejects(assign(1),/already fully allocated/);
 await assert.rejects(db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([{workerId:owner,stationId:station,date,version:0,decision:'confirmed_work',reason:'Owner also says worked'}])]),/assigned to another/);
 assert.equal((await db.query('select count(*) n from attendance_punches where punch_date=$1',[date])).rows[0].n,0);
 assert.equal((await db.query('select station_id from field_executive_provider_mappings where provider_member_id=\'OWNER\'')).rows[0].station_id,station,'Permanent mapping is not transferred');
 await db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([{workerId:worker,stationId:y,date,version:1,decision:'reopened',reason:'Recheck station evidence'}])]);
 assert.equal((await db.query('select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows[0].n,0,'Reopen removes reviewed attendance');
 // The mapped owner may really have worked at the report station despite a
 // stale station mapping. Confirm own work without moving its payment terms.
 await db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([{workerId:owner,stationId:y,date,version:0,decision:'confirmed_work',reason:'Verified mapped owner at the report station'}])]);
 const mapped=(await db.query('select location_id,status from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[owner,date])).rows;
 assert.equal(mapped.length,1);assert.equal(mapped[0].location_id,station);assert.equal(mapped[0].status,'P');
 const trainee=id(2600),buddySrc=id(2601),traineeSrc=id(2602),trainingDate='2026-11-16',approver=id(2603);
 await db.query("insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'dropx_id','TRAIN-NEW','created_at','2026-11-01T00:00:00Z'))).* from workforce w where id=$2",[trainee,owner]);
 await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'workforce_id',$2::uuid,'provider_member_id','TRAINEE'))).* from field_executive_provider_mappings m where workforce_id=$3 limit 1",[id(2604),trainee,owner]);
 for(const [sid,member,count] of [[buddySrc,'OWNER',100],[traineeSrc,'TRAINEE',3]])await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'provider_employee_id',$3::text,'total_delivery',$4::numeric,'amazon_delivery',$4::numeric))).* from cps_shipment_daily s where id=$5",[sid,trainingDate,member,count,source]);
 await db.query("insert into attendance_punches(id,company_id,account_id,location_id,punch_date,source) values(gen_random_uuid(),$1,$2,$3,$4,'biometric')",[company,owner,station,trainingDate]);
 const entry={workerId:trainee,stationId:station,date:trainingDate,decision:'training',version:0,reason:'Three training deliveries with the verified buddy',buddySourceId:buddySrc,approverIds:[approver],approverNames:['Test manager']};
 await db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([entry])]);
 assert.equal((await db.query('select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[trainee,trainingDate])).rows[0].n,0);
 await db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,approver,JSON.stringify([{...entry,decision:'approve_training',version:1}])]);
 assert.equal((await db.query('select status from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[trainee,trainingDate])).rows[0].status,'P','Low-delivery training counts only after the existing separate approval');
 const batchSql=readFileSync('supabase/migrations/20261203100209_worked_id_reviewed_delivery_batch.sql','utf8');await db.exec(batchSql);await db.exec(batchSql);
 await assert.rejects(db.query("update field_executive_provider_mappings set effective_to='2026-11-13' where provider_member_id='OWNER'"),/Reopen the confirmed work/);
 const mixDate='2026-11-18',mixSource=id(2700),mixOwn=id(2701);
 for(const [sid,member,count] of [[mixSource,'OWNER',100],[mixOwn,'BORROWER',5]])await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'provider_employee_id',$3::text,'total_delivery',$4::numeric,'amazon_delivery',$4::numeric))).* from cps_shipment_daily s where id=$5",[sid,mixDate,member,count,source]);
 const mixCounts=(await db.query('select worked_id_counts(to_jsonb(s)) c from cps_shipment_daily s where id=$1',[mixSource])).rows[0].c;
 await db.query('select save_worked_delivery_review_batch($1,$2,$3)',[company,actor,JSON.stringify([{workerId:worker,stationId:station,date:mixDate,version:0,decision:'worked',reason:'Verified own and borrowed ID work despite missed punches',shares:[{source_shipment_id:mixSource,source_counts:mixCounts,quantities:mixCounts,owner_worked:false}]}])]);
 assert.equal((await db.query('select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,mixDate])).rows[0].n,1,'Own and borrowed work count one attendance day');
 assert.equal(Number((await db.query('select sum(total_delivery) n from workforce_payout_shipment_facts where work_date=$1',[mixDate])).rows[0].n),105);

 const multiSql=readFileSync('supabase/migrations/20261203104630_worked_id_performer_batch.sql','utf8');await db.exec(multiSql);await db.exec(multiSql);
 const multi=(entries)=>db.query('select assign_worked_id_performer_batch($1,$2,$3) result',[company,actor,JSON.stringify(entries)]);
 const entries=[];
 for(const [i,day] of [20,21].entries()){
  await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'provider_employee_id','OWNER'))).* from cps_shipment_daily s where id=$3",[id(2800+i),'2026-11-'+day,source]);
  entries.push({workerId:owner,stationId:station,date:'2026-11-'+day,version:0,decision:'confirmed_work',reason:'Verified mapped associate worked on selected dates'});
 }
 await assert.rejects(multi([entries[0],{...entries[1],version:99}]));
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-20','2026-11-21')",[owner])).rows[0].n),0,'A later invalid date rolls back earlier attendance');
 await multi(entries);
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-20','2026-11-21')",[owner])).rows[0].n),2,'One attendance day per confirmed date');
 await assert.rejects(multi([entries[0],entries[0]]),/only once per date/);
 await assert.rejects(multi([entries[0],{...entries[1],date:'2026-12-01'}]),/one payout month/);
 const transfers=[];
 for(const [i,day] of [22,23].entries()){
  const sid=id(2810+i),d='2026-11-'+day;
  await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'provider_employee_id','OWNER'))).* from cps_shipment_daily s where id=$3",[sid,d,source]);
  const c=(await db.query('select worked_id_counts(to_jsonb(s)) c from cps_shipment_daily s where id=$1',[sid])).rows[0].c;
  transfers.push({workerId:worker,stationId:station,date:d,version:0,decision:'worked',reason:'Verified actual worker across selected dates',sources:[{id:sid,counts:c,ownerWorked:false}]});
 }
 const before=Number((await db.query("select sum(total_delivery) n from workforce_payout_shipment_facts where work_date in ('2026-11-22','2026-11-23')")).rows[0].n);
 await assert.rejects(multi([transfers[0],{...transfers[1],version:99}]));
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-22','2026-11-23')",[worker])).rows[0].n),0,'Failed reassignment batch creates no partial attendance');
 await multi(transfers);
 assert.equal(Number((await db.query("select sum(total_delivery) n from workforce_payout_shipment_facts where work_date in ('2026-11-22','2026-11-23')")).rows[0].n),before,'Bulk reassignment conserves delivery totals');
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-22','2026-11-23')",[worker])).rows[0].n),2);
 assert.equal((await db.query("select has_function_privilege('authenticated','assign_worked_id_performer_batch(uuid,uuid,jsonb)','EXECUTE') ok")).rows[0].ok,false);
 console.log('Bulk actual-worker updates: atomic rollback, selected dates, conservation, unique attendance, month bounds and service-only access passed.');


 const importSql=readFileSync('supabase/migrations/20261203110300_worked_id_import_batch.sql','utf8');await db.exec(importSql);await db.exec(importSql);
 const importing=(entries,preview=true)=>db.query('select save_worked_id_import_batch($1,$2,$3,$4) result',[company,actor,JSON.stringify(entries),preview]);
 const mixed=[{workerId:owner,stationId:station,date:'2026-11-20',version:1,decision:'reopened',reason:'Check saved work from imported review'},{workerId:owner,stationId:station,date:'2026-11-21',version:1,decision:'not_worked',reason:'Verified this person was absent'}];
 await importing(mixed);
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-20','2026-11-21')",[owner])).rows[0].n),2,'Preview rolls back both reopen and absence');
 await assert.rejects(importing([mixed[0],{...mixed[1],version:99}],false),/Update 2/);
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-20','2026-11-21')",[owner])).rows[0].n),2,'Import failure rolls back the first row');
 await importing(mixed,false);
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date in ('2026-11-20','2026-11-21')",[owner])).rows[0].n),0,'Committed imported reopen and absence affect payroll');
 await assert.rejects(importing(Array(201).fill(mixed[0])),/1–200/);
 await assert.rejects(importing([mixed[0],mixed[0]]),/appears twice/);
 assert.equal((await db.query("select has_function_privilege('authenticated','save_worked_id_import_batch(uuid,uuid,jsonb,boolean)','EXECUTE') ok")).rows[0].ok,false);
 console.log('Excel/bulk review: dry-run rollback, mixed decisions, atomic failure, row errors, duplicate/day limits and private access passed.');

 const mappingOverride=readFileSync('supabase/migrations/20261208114000_allow_confirmed_work_mapping_changes.sql','utf8');
 await db.exec(mappingOverride);await db.exec(mappingOverride);
 const reviewBefore=(await db.query('select coalesce(jsonb_agg(to_jsonb(r) order by id),\'[]\') records from workforce_worked_id_reviews r')).rows[0].records;
 await db.exec('begin');
 await db.query("update field_executive_provider_mappings set effective_to='2026-11-18' where provider_member_id='OWNER'");
 await db.query("update field_executive_provider_mappings set effective_to=null where provider_member_id='OWNER'");
 await db.query("update field_executive_provider_mappings set station_id=$1,workforce_id=$2 where provider_member_id='BORROWER-Y'",[z,owner]);
 assert.equal((await db.query("select station_id from field_executive_provider_mappings where provider_member_id='BORROWER-Y'")).rows[0].station_id,z,'Confirmed work no longer blocks station/owner edits');
 await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'provider_member_id','CONFIRMED-EDIT'))).* from field_executive_provider_mappings m where provider_member_id='BORROWER-Y'",[id(2900)]);
 await db.query("delete from field_executive_provider_mappings where provider_member_id='CONFIRMED-EDIT'");
 assert.deepEqual((await db.query('select coalesce(jsonb_agg(to_jsonb(r) order by id),\'[]\') records from workforce_worked_id_reviews r')).rows[0].records,reviewBefore,'Mapping edits preserve confirmed reviews without reopening or deleting evidence');
 assert.equal((await db.query("select has_function_privilege('authenticated','guard_confirmed_work_mapping()','execute') allowed")).rows[0].allowed,false);
 await db.exec('rollback');
 console.log('Confirmed-work mapping edits: dates, station, owner, insert/delete, repeat-safe migration, unchanged review evidence and private trigger access passed.');
 console.log('Performer assignment: dated X → Y report, parent/XPT, existing own deliveries, single attendance, source conservation, stale counts and reopen passed.');
}
