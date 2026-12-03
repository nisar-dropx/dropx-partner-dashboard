import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
export async function testManualExclusion(db,{id,company,station,owner,actor,source}) {
 const sql=readFileSync('supabase/migrations/20261203144122_exclude_november_manual_attendance.sql','utf8');
 await db.exec(sql);await db.exec(sql);
 await db.query("insert into workforce_manual_attendance_exclusions(company_id,period_start,period_end,reason) values($1,'2026-11-01','2026-11-30','Test requested November exclusion')",[company]);
 // Repeat the preceding Akhil-shaped batch without any upload adjustments.
 const prior=(await db.query("select workforce_id,station_id,work_date::text,version from workforce_worked_id_reviews where workforce_id=$1 order by work_date",[id(3120)])).rows;
 await db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify(prior.map(r=>({workerId:r.workforce_id,stationId:r.station_id,date:r.work_date,decision:'confirmed_work',version:r.version,reason:'Verified work without ignored November upload',shares:[]})))]);
 assert.equal(Number((await db.query("select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and status='P'",[id(3120)])).rows[0].n),28,'28 confirmed dates count directly without the uploaded 27-day total');
 assert.equal(Number((await db.query('select count(*) n from workforce_reviewed_attendance_values where workforce_id=$1',[id(3120)])).rows[0].n),0);
 const worker=id(4150),period=id(4151),date='2026-11-05';
 await db.query("insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'dropx_id','TEST-IGNORE'))).* from workforce w where id=$2",[worker,owner]);
 await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'workforce_id',$2::uuid,'provider_member_id','TEST-IGNORE'))).* from field_executive_provider_mappings m where workforce_id=$3 limit 1",[id(4152),worker,owner]);
 await db.query("insert into workforce_payout_attendance_values(id,company_id,workforce_id,station_id,attendance_basis,effective_from,effective_to,quantity) values($1,$2,$3,$4,'days','2026-11-01','2026-11-30',27)",[period,company,worker,station]);
 await db.query("insert into workforce_payout_attendance_overrides(id,company_id,workforce_id,station_id,work_date,attendance_status) values($1,$2,$3,$4,$5,'A')",[id(4153),company,worker,station,date]);
 assert.equal(Number((await db.query('select count(*) n from workforce_reviewed_attendance_values where id=$1',[period])).rows[0].n),0);
 assert.equal(Number((await db.query('select quantity from workforce_payout_attendance_values where id=$1',[period])).rows[0].quantity),27,'Ignored original stays in history');
 assert.equal(Number((await db.query('select count(*) n from workforce_reviewed_attendance_overrides where id=$1',[id(4153)])).rows[0].n),0);
 await db.query("insert into cps_shipment_daily select (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object('id',$1::uuid,'work_date',$2::date,'provider_employee_id','TEST-IGNORE','total_delivery',14,'amazon_delivery',14))).* from cps_shipment_daily s where id=$3",[id(4154),date,source]);
 const entry=(decision,version)=>({workerId:worker,stationId:station,date,decision,version,reason:'Verified actual work; November manual uploads excluded',shares:[]});
 const save=e=>db.query('select save_workforce_worked_id_batch($1,$2,$3)',[company,actor,JSON.stringify([e])]);
 await save(entry('confirmed_work',0));
 let facts=(await db.query('select status,punch_count from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows;
 assert.equal(facts.length,1);assert.equal(facts[0].status,'P');assert.equal(facts[0].punch_count,0);
 assert.deepEqual((await db.query('select attendance_adjustments from workforce_worked_id_reviews where workforce_id=$1',[worker])).rows[0].attendance_adjustments,[]);
 await db.query("insert into attendance_daily(id,company_id,workforce_id,location_id,punch_date,status) values(gen_random_uuid(),$1,$2,$3,$4,'P')",[company,worker,station,date]);
 assert.equal(Number((await db.query('select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows[0].n),1,'Biometric and confirmed work count only once');
 await save(entry('not_worked',1));
 assert.equal((await db.query('select status from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows[0].status,'A');
 await save(entry('reopened',2));
 assert.equal((await db.query('select status from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2',[worker,date])).rows[0].status,'P');
 const recipient=id(4170);
 await db.query("insert into workforce select (jsonb_populate_record(null::workforce,to_jsonb(w)||jsonb_build_object('id',$1::uuid,'dropx_id','TEST-ACTUAL'))).* from workforce w where id=$2",[recipient,owner]);
 await db.query("insert into field_executive_provider_mappings select (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||jsonb_build_object('id',$1::uuid,'workforce_id',$2::uuid,'provider_member_id','TEST-ACTUAL'))).* from field_executive_provider_mappings m where workforce_id=$3 limit 1",[id(4171),recipient,owner]);
 await db.query("insert into workforce_payout_attendance_values(id,company_id,workforce_id,station_id,attendance_basis,effective_from,effective_to,quantity) values($1,$2,$3,$4,'days','2026-11-01','2026-11-30',27)",[id(4172),company,recipient,station]);
 const counts=(await db.query('select worked_id_counts(to_jsonb(s)) c from cps_shipment_daily s where id=$1',[id(4154)])).rows[0].c;
 await db.query('select assign_worked_id_performer($1,$2,$3,$4,$5,0,$6,$7)',[company,actor,recipient,station,date,'Confirmed actual worker; ignored November uploads on both people',JSON.stringify([{id:id(4154),counts,ownerWorked:false}])]);
 assert.equal(Number((await db.query('select count(*) n from workforce_payout_attendance_facts where workforce_id=$1 and punch_date=$2 and status=\'P\'',[recipient,date])).rows[0].n),1,'Actual worker confirmation also ignores manual uploads without duplicate attendance');
 for(const [n,start,end] of [[4160,'2026-10-01','2026-10-31'],[4161,'2026-12-01','2026-12-31']]) {
  await db.query("insert into workforce_payout_attendance_values(id,company_id,workforce_id,station_id,attendance_basis,effective_from,effective_to,quantity) values($1,$2,$3,$4,'days',$5,$6,27)",[id(n),company,worker,station,start,end]);
  assert.equal(Number((await db.query('select quantity from workforce_reviewed_attendance_values where id=$1',[id(n)])).rows[0].quantity),27,'Other months unchanged');
 }
 assert.equal((await db.query("select workforce_manual_attendance_allowed($1,'2026-11-05') ok",[id(99999)])).rows[0].ok,true,'Other companies unchanged');
 await assert.rejects(db.query("insert into workforce_payout_attendance_values(id,company_id,workforce_id,station_id,attendance_basis,effective_from,effective_to,quantity) values($1,$2,$3,$4,'days','2026-10-31','2026-11-01',1)",[id(4162),company,worker,station]),/Split the upload/);
 assert.equal((await db.query("select has_table_privilege('authenticated','workforce_manual_attendance_exclusions','SELECT') ok")).rows[0].ok,false);
 console.log('November exclusion: raw uploads retained, daily/period inputs ignored, confirmation and absence apply, biometric deduplication, reopen, other months/companies unchanged, cross-month guard and private access passed.');
}
