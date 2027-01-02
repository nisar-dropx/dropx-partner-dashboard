import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Runs after test-worked-id-station-change, against the full review migration chain.
export async function testPunchedOwner(db,{company,actor,id,station,owner,source}) {
  const q = async (sql,args=[]) => (await db.query(sql,args)).rows;
  const [borrower,primary,profile,peer,away,packet] = [6100,6101,6102,6103,6104,6105].map(id);
  const day='2026-11-28', legacy='2026-11-29', clean='2026-11-30';
  await q("insert into stations(id,company_id,station_code) values($1,$2,'AWAY')",[away,company]);
  await q(`insert into payment_method_components(id,company_id,payment_method_id,component_code,component_type,is_active)
    values(gen_random_uuid(),$1,$2,'DELIVERY','production',true)`,[company,packet]);
  for(const [worker,member] of [[borrower,'ACTUAL'],[primary,'PACKET'],[peer,'ALSO']]){
    await q(`insert into workforce select (jsonb_populate_record(null::workforce,
      to_jsonb(w)||jsonb_build_object('id',$1::uuid,'source_profile_id',$2::uuid,'dropx_id',$3::text))).*
      from workforce w where id=$4`,[worker,worker===primary?profile:worker,member,owner]);
    await q(`insert into field_executive_provider_mappings select
      (jsonb_populate_record(null::field_executive_provider_mappings,to_jsonb(m)||
        jsonb_build_object('id',gen_random_uuid(),'workforce_id',$1::uuid,'provider_member_id',$2::text,
          'station_id',$3::uuid,'effective_to',null))).*
      from field_executive_provider_mappings m where workforce_id=$4 limit 1`,[worker,member,station,owner]);
  }
  await q(`update field_executive_provider_mappings set payment_method_id=$1,payment_values='{"DELIVERY":17}'
    where workforce_id=$2`,[packet,primary]);
  const [eligible]=await q(`select daily_id_has_payment_terms($1,$2,$3,$4) as daily,
    worked_id_fixed_delivery_day($1,$2,$3,$4) as fixed`,[company,primary,station,day]);
  assert.deepEqual(eligible,{daily:true,fixed:false},'Per-packet owner can be reviewed in Daily ID usage');
  const punch=(date,account,site=station,contractor=null,type='biometric')=>q(`
    insert into attendance_punches(id,company_id,account_id,location_id,punch_date,source,contractor_id)
    values(gen_random_uuid(),$1,$2,$3,$4,$5,$6)`,[company,account,site,date,type,contractor]);
  for(const date of [day,legacy,clean])await punch(date,borrower);
  await punch(day,null,away,profile);
  await punch(legacy,primary);
  await punch(clean,primary,station,null,'manual');
  const makeShare=async(date,member='PACKET',deliveries=100)=>{
    const [report]=await q(`insert into cps_shipment_daily as d select
      (jsonb_populate_record(null::cps_shipment_daily,to_jsonb(s)||jsonb_build_object(
        'id',gen_random_uuid(),'work_date',$1::date,'provider_employee_id',$2::text,
        'total_delivery',$4::integer,'amazon_delivery',$4::integer))).*
      from cps_shipment_daily s where id=$3 returning d.id,worked_id_counts(to_jsonb(d)) as counts`,[date,member,source,deliveries]);
    return {source_shipment_id:report.id,owner_worked:false,source_counts:report.counts,quantities:report.counts};
  };
  const fresh=await makeShare(day), prior=await makeShare(legacy), second=await makeShare(legacy,'ALSO');
  const unpunched=await makeShare(clean);
  const entry=(date,shares,version=0,workerId=borrower,decision='worked')=>({
    stationId:station,workerId,date,shares,decision,version,reason:'Verified work with the station',
  });
  const save=(fn,...entries)=>q('select '+fn+'($1,$2,$3)',[company,actor,JSON.stringify(entries)]);
  const batch=(...entries)=>save('save_workforce_worked_id_batch',...entries);
  const daily=(...entries)=>save('save_daily_id_usage_batch',...entries);
  const snapshot=()=>q(`select r.work_date::text,r.decision,r.version,sh.id,sh.owner_worked,sh.owner_absence_confirmed
    from workforce_worked_id_reviews r left join workforce_worked_id_shares sh on sh.review_id=r.id
    where r.workforce_id in ($1,$2) order by r.id,sh.id`,[borrower,primary]);
  const shared=(report,n)=>({...report,owner_worked:true,quantities:{
    ...report.quantities,total_delivery:n,amazon_delivery:n,delivery_assigned_count:n,
  }});
  const credited=date=>q(`select provider_employee_id member,sum(total_delivery)::int deliveries
    from workforce_payout_shipment_facts where company_id=$1 and work_date=$2
      and provider_employee_id in ('ACTUAL','PACKET') group by 1 order by 1`,[company,date]);
  const corrected=[{member:'ACTUAL',deliveries:40},{member:'PACKET',deliveries:60}];
  const previous='2026-11-27', oldReport=await makeShare(previous);
  await punch(previous,borrower);
  await punch(previous,primary);
  await daily(entry(previous,[],0,primary,'not_worked'));
  await batch(entry(previous,[shared(oldReport,40)]));
  assert.deepEqual(await credited(previous),[corrected[0]],'Legacy conflict suppresses the retained 60 deliveries');
  await batch(entry(legacy,[prior]));
  const before=await snapshot();
  const sql=readFileSync('supabase/migrations/20270102131115_worked_id_punched_owner_guard.sql','utf8');
  await db.exec(sql);
  await db.exec(sql);
  assert.deepEqual(await snapshot(),before,'Existing confirmed absences are untouched');
  const fn='public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)';
  const [rights]=await q(`select has_function_privilege('anon',$1,'execute') anon_access,
    has_function_privilege('authenticated',$1,'execute') user_access,
    has_function_privilege('service_role',$1,'execute') service_access`,[fn]);
  assert.deepEqual(rights,{anon_access:false,user_access:false,service_access:true});

  const conflict=/ID owner has a biometric punch on 2026-11-28/;
  const request=entry(day,[fresh]);
  for(const route of ['save_workforce_worked_id_batch','save_worked_delivery_review_batch',
    'validate_daily_id_usage_batch','save_daily_id_usage_batch']){
    await assert.rejects(save(route,request),conflict);
  }
  const excel=[entry(clean,[unpunched]),request].map(e=>({...e,workflow:'punch'}));
  for(const preview of [true,false]){
    await assert.rejects(q('select save_worked_id_import_batch($1,$2,$3,$4)',
      [company,actor,JSON.stringify(excel),preview]),/Update 2.*ID owner has a biometric punch/);
  }
  assert.deepEqual(await snapshot(),before,'A rejected later Excel row leaves every review and share intact');
  const absentConflict=/ID owner is marked absent/;
  await batch({...entry(previous,[shared(oldReport,40)],1),reason:'Historical report note correction'});
  await assert.rejects(batch(entry(previous,[shared(oldReport,50)],2)),absentConflict);
  await daily(entry(previous,[],1,primary,'reopened'));
  assert.deepEqual(await credited(previous),corrected,'Correcting a legacy absence restores only the retained work');
  await batch(entry(legacy,[prior,{...second,owner_worked:true}],1));
  assert.equal((await snapshot()).filter(r=>r.work_date===legacy).length,2,'An unrelated share can be added without replacing the old absence');
  await batch(entry(legacy,[],2,borrower,'reopened'));
  await assert.rejects(batch(entry(legacy,[prior],3)),/ID owner has a biometric punch/);
  await batch(entry(legacy,[{...prior,owner_worked:true}],3));
  await batch(entry(clean,[unpunched]));
  await daily(entry(day,[],0,primary,'not_worked'));
  const absentDay=await snapshot();
  for(const route of ['save_workforce_worked_id_batch','validate_daily_id_usage_batch','save_daily_id_usage_batch']){
    await assert.rejects(save(route,entry(day,[shared(fresh,40)])),absentConflict);
  }
  assert.deepEqual(await snapshot(),absentDay,'A conflicting shared day cannot replace an owner absence');
  await batch(request);
  assert.equal((await q(`select count(*)::int n from workforce_worked_id_absent_days
    where workforce_id=$1 and work_date=$2`,[primary,day]))[0].n,1,'Explicit packet-owner absence counted once');
  await assert.rejects(batch(entry(day,[shared(fresh,40)],1)),absentConflict);
  assert.deepEqual(await credited(day),[{member:'ACTUAL',deliveries:100}],'Rejected edit preserves existing pay');
  await daily(entry(day,[],1,primary,'reopened'));
  assert.deepEqual(await credited(day),[{member:'ACTUAL',deliveries:100}],'Owner reopen alone cannot duplicate assigned work');
  await batch(entry(day,[shared(fresh,40)],1));
  assert.deepEqual(await credited(day),corrected,'Owner and actual worker receive exactly the report total');
  await assert.rejects(daily(entry(day,[],2,primary,'not_worked')),/Another review says this ID owner worked/);
  assert.deepEqual(await credited(day),corrected,'Reverse ordering cannot silently drop the retained balance');
  await batch(entry(day,[],2,borrower,'reopened'));
  await assert.rejects(batch(entry(day,[fresh],3)),conflict);
  assert.equal((await q('select count(*)::int n from attendance_punches where contractor_id=$1',[profile]))[0].n,1);

  // Training saves not_worked while awaiting approval and also on rejection.
  // Neither automatically generated review verifies the trainee's absence.
  const manager=id(6106);
  await q("update workforce set created_at='2026-11-01 00:00+00' where id=$1",[peer]);
  for(const [date,decision] of [['2026-11-25','approve_training'],['2026-11-26','reject_training']]){
    for(const worker of [borrower,primary,peer])await punch(date,worker);
    const buddy=await makeShare(date), own=await makeShare(date,'ALSO',3);
    await batch({...entry(date,[],0,peer,'training'),buddySourceId:buddy.source_shipment_id,
      approverIds:[manager],approverNames:['Training manager']});
    const ownerStatus=async()=> (await q(`select r.decision, t.status, t.review_version=r.version as current_training
      from workforce_worked_id_reviews r join workforce_buddy_training_requests t using(company_id,workforce_id,work_date)
      where r.company_id=$1 and r.workforce_id=$2 and r.work_date=$3`,[company,peer,date]))[0];
    assert.deepEqual(await ownerStatus(),{decision:'not_worked',status:'pending',current_training:true});
    await assert.rejects(batch(entry(date,[own])),/pending buddy training/i);
    await q('select save_workforce_worked_id_batch($1,$2,$3)',[company,manager,JSON.stringify([entry(date,[],1,peer,decision)])]);
    if(decision==='approve_training'){
      assert.deepEqual(await ownerStatus(),{decision:'other_work',status:'approved',current_training:true});
      continue;
    }
    assert.deepEqual(await ownerStatus(),{decision:'not_worked',status:'rejected',current_training:true});
    await assert.rejects(batch(entry(date,[own])),/ID owner has a biometric punch/);
    await daily(entry(date,[],2,peer,'not_worked'));
    assert.deepEqual(await ownerStatus(),{decision:'not_worked',status:'rejected',current_training:false});
    await batch(entry(date,[own]));
  }
  console.log('Punched ID owner guard passed for alternate ID, Daily, Excel, packet pay, legacy corrections, training and reopen.');
}
