import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import * as population from './workforce-payout-population.ts';
import * as daily from './daily-id-usage.ts';
import * as links from './linked-station-attendance.ts';
import * as nil from './workforce-payout-nil-map.ts';
import * as history from './worked-id-history.ts';
import * as review from './worked-id-review.ts';
import * as locks from './worked-id-locks.ts';
import * as payout from './worked-id-payout-status.ts';
import * as gap from './worked-id-delivery-gap.ts';

const date='2026-11-10';
const stations=['x','y'].map(id=>({id,station_code:id.toUpperCase(),station_name:id,region:'R'}));
const worker={id:'w',source_profile_id:'legacy',full_name:'Sample associate',dropx_id:'DX1',designation:'DA'};
const mapping={id:'m',workforce_id:'w',station_id:'x',provider_member_id:'2001',effective_from:'2026-11-01',effective_to:null,payment_values:{MG_PER_DAY:800},providers:{code:'Amazon',name:'Amazon'},payment_methods:{name:'MG per day',payment_method_components:[{is_active:true,component_type:'amount',component_code:'MG_PER_DAY'}]}};
const shipment=(id,station_code,total_delivery)=>({id,station_code,total_delivery,work_date:date,client:'Amazon',provider_employee_id:'2001',provider_employee_name:'Sample',amazon_delivery:total_delivery});
const saved={id:'r',company_id:'c',workforce_id:'w',station_id:'x',payroll_station_id:'x',work_date:date,decision:'confirmed_work',reason:'Verified',version:1,updated_at:'2026-12-03T07:00:00Z',updated_by:'u',workforce_worked_id_shares:[]};
function setup({training=[],stationChecks=[],nilPeriods=[],nodes=stations,reviews=[saved],shipments=[shipment('s','X',3)],punches=[],shares=[],failTable='',mappingOverride={},additional=[]}={}){
 const reads=[];
 const tables={workforce_buddy_training_requests:training,stations:nodes,provider_member_nil_maps:nilPeriods,workforce:[worker,{...worker,id:"other",source_profile_id:null}],workforce_worked_id_reviews:reviews,workforce_worked_id_shares:shares,
  profiles:[{id:'u',company_id:'c',full_name:'Reviewer'}],
  workforce_payout_publications:[{id:'pub',company_id:'c',publication_kind:'worksheet',workforce_id:'w',station_id:'x',period_start:'2026-11-01',period_end:'2026-11-30',source_calculated_at:'2026-12-03T08:00:00Z',published_at:'2026-12-03T08:01:00Z'}]};
 function query(name){let rows=[...(tables[name]||[])];const q={select(){return q},order(){return q},or(){return q},eq(k,v){if(k==='company_id')return q;rows=rows.filter(r=>k.includes('.')||r[k]===v);return q},in(k,v){rows=rows.filter(r=>v.includes(r[k]));return q},gte(k,v){rows=rows.filter(r=>k.includes('.')||r[k]>=v);return q},lte(k,v){rows=rows.filter(r=>k.includes('.')||r[k]<=v);return q},then(resolve){reads.push(name);return Promise.resolve({data:name===failTable?null:rows,error:name===failTable?{message:'Unavailable'}:null}).then(resolve)}};return q;}
 const db={from:query,rpc(name,args){if(name==='worked_id_station_checks')return Promise.resolve({data:stationChecks,error:null});if(name==='worked_id_read_snapshot')return Promise.resolve({data:{mappings:[{...mapping,...mappingOverride},...additional],punches,shipments},error:null});if(name==='worked_id_outside_evidence')return Promise.resolve({data:{shipments:shipments.filter(s=>!args.p_stations.includes(s.station_code.toLowerCase())),punches:punches.filter(p=>!args.p_stations.includes(p.location_id))},error:null});return query(name)}};
 const mocks={'server-only':{},'./linked-station-attendance':links,'./workforce-payout-nil-map':nil,'./supabase-admin':{supabaseAdmin:db},'./supabase-pagination':{readAllRows:async q=>await q},'./worked-id-read':{readWorkedIdRows:async f=>await f(),workedIdReadBatches:async(items,size,f)=>items.length?[await f(items)]:[]},'./worked-id-review':review,'./worked-id-locks':locks,'./worked-id-history':history,'./worked-id-payout-status':payout,'./worked-id-delivery-gap':gap,
  './people-operational-hierarchy':{loadPeopleOperationalHierarchy:async()=>({byLocation:new Map()})},'./ops-pulse/nl-loss-clusters':{nlPeopleClusters:()=>({byStation:new Map(stations.map(s=>[s.id,{cluster:'Cluster'}]))})},'./worked-id-training-routing':{workedIdTrainingRouting:async()=>()=>({names:[],userIds:[]})},'./ops-pulse/cod':{todayKolkata:()=> '2026-12-04'},'./workforce-payout-population':population,'./daily-id-usage':daily};
 const mod={exports:{}};
 new Function('require','exports','module',ts.transpileModule(readFileSync(new URL('./worked-id-review-data.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(key=>mocks[key]||{},mod.exports,mod);
 return {load:(scope='no-punch',scopeStations=['x'],include=false)=>mod.exports.loadWorkedIdReview('c',scopeStations,'2026-11-01','2026-11-30','u',undefined,scope==='daily',scope==='no-punch',scope==='low',include),reads};
}

test('saved confirmation is final in all queues; no-punch checks real publication metadata',async()=>{
 for(const scope of ['punch','no-punch','low']){
  const fixture=setup();const data=await fixture.load(scope);
  assert.equal(data.rows.length,1);assert.equal(data.rows[0].decision,'confirmed_work');assert.equal(history.workedIdPending(data.rows[0]),false);
  assert.equal(data.rows[0].payoutStatus.code,'updated');assert.ok(fixture.reads.includes('workforce_payout_publications'));
 }
});

test('late punch keeps saved no-punch history and displays the real biometric count',async()=>{
 const {load}=setup({punches:[{id:'p',account_id:'legacy',location_id:'x',punch_date:date,punch_time:'2026-11-10T08:00:00Z'}]});
 const data=await load();assert.equal(data.rows.length,1);assert.equal(data.rows[0].punches,1);assert.equal(data.rows[0].version,1);
});

test('outside-station saved decision clears duplicate pending without leaking notes or reviewer identity',async()=>{
 const {load}=setup({shipments:[shipment('s','Y',3)]});const data=await load('no-punch',['y']);
 const r=data.rows[0];assert.equal(r.decision,'confirmed_work');assert.equal(history.workedIdPending(r),false);
 assert.equal(r.reviewElsewhere,'another location');assert.equal(r.reason,'');assert.equal(r.reviewId,undefined);assert.deepEqual(r.shares,[]);
 assert.equal(r.payoutStatus.code,'updated','Report at Y still uses the saved payroll station X');
});

test('allocations at both report stations clear related queues; partial allocation remains pending',async()=>{
 const shipments=[shipment('sx','X',3),shipment('sy','Y',2)];
 const share=(id,n)=>({id:'a'+id,source_shipment_id:id,owner_worked:false,owner_absence_confirmed:true,quantities:{total_delivery:n}});
 for(const [shares,remaining,pending] of [[[share('sx',3)],2,true],[[share('sx',3),share('sy',2)],0,false]]){
  const {load}=setup({reviews:[],shipments,shares});const {rows}=await load();
  assert.equal(rows[0].ownDeliveries,5);assert.equal(rows[0].remainingDeliveries,remaining);assert.equal(history.workedIdPending(rows[0]),pending);
 }
});

test('pure per-packet pay never enters fresh queues; missing saved-state reads cannot look cleared',async()=>{
 const {load}=setup({reviews:[],mappingOverride:{payment_values:{PER_PACKET:10},payment_methods:{name:'Per packet',payment_method_components:[{is_active:true,component_type:'amount',component_code:'PER_PACKET'}]}}});
 assert.equal((await load()).rows.length,0);assert.equal((await load('low')).rows.length,0);
 await assert.rejects(setup({failTable:'workforce_worked_id_reviews'}).load(),/Unavailable|verified/);
});

test('all three queues: fixed versus per-packet, no/one punch, and 0/1/14/15/40 deliveries',async()=>{
 for(const fixed of [false,true])for(const count of [0,1,14,15,40])for(const punched of [false,true])for(const scope of ['punch','no-punch','low']){
  const f=setup({reviews:[],shipments:[shipment('s','X',count)],punches:punched?[{id:'p',account_id:'w',location_id:'x',punch_date:date}]:[],mappingOverride:fixed?{}:{payment_values:{PER_PACKET:10},payment_methods:{payment_method_components:[{component_code:'PER_PACKET',component_type:'amount'}]}}});
  const expected=fixed&&(scope==='punch'?punched&&count===0:scope==='no-punch'?!punched&&count>0:count>0&&count<15);
  assert.equal((await f.load(scope)).rows.length,expected?1:0,JSON.stringify({fixed,count,punched,scope}));
 }
});

test('failed evidence reads cannot return a successful empty queue; publication failure stays explicit',async()=>{
 for(const failTable of ['workforce_reviewed_attendance_values','workforce','workforce_payment_allocations','worked_id_mapping_locks','daily_id_usage_locks','workforce_worked_id_shares','workforce_buddy_training_requests'])
  await assert.rejects(setup({failTable}).load(),/Unavailable|could not|unavailable/i,failTable);
 for(const failTable of ['workforce_payout_publications','workforce_payout_publication_refresh_jobs'])
  assert.equal((await setup({failTable}).load()).rows[0].payoutStatus.code,'unknown');
});

test('pickup-only work is visible with punch gaps; pickups do not change the below-15 threshold',async()=>{
 const punches=[{id:'p',account_id:'w',location_id:'x',punch_date:date}];
 for(const deliveries of [0,3,14,15]){
  const {load}=setup({reviews:[],punches,shipments:[{...shipment('s','X',deliveries),c_return:31,mfn:47}]});
  const {rows}=await load(deliveries===0?'punch':'low');
  assert.equal(rows.length,deliveries<15?1:0);
  if(rows.length){assert.equal(rows[0].sourceCounts.c_return,31);assert.equal(rows[0].sourceCounts.mfn,47);assert.equal(rows[0].ownDeliveries,deliveries);}
 }
});

test('import at Y with mapping only at X uses Y evidence and X terms without synthesizing activity at X',async()=>{
 const fixture=setup({reviews:[],shipments:[shipment('s','Y',8)]});
 for(const scope of ['daily','no-punch']){
  const data=await fixture.load(scope,['y'],true);
  const row=data.rows.find(r=>r.date===date&&r.stationId==='y');
  assert.equal(row?.reportDeliveries,8);assert.equal(row.payrollStationCode,'X');
  assert.equal(data.sources[0].stationId,'y');assert.equal(data.sources[0].ownerId,'w');
 }
 const mixed=await setup({reviews:[],shipments:[shipment('s','Y',8),shipment('t','X',4)]}).load('no-punch',['x','y'],true);
 assert.deepEqual(mixed.sources.map(s=>s.counts.total_delivery).sort(),[4,8]);
 assert.equal(mixed.rows.find(r=>r.stationId==='y')?.ownDeliveries,12);
});
test('an overlapping owner, expired term, client mismatch or similar ID cannot be automatically linked',async()=>{
 for(const override of [{additional:[{...mapping,id:'m2',workforce_id:'other',station_id:'y'}]},{mappingOverride:{effective_to:'2026-11-09'}},{mappingOverride:{providers:{code:'Flipkart',name:'Flipkart'}}},{mappingOverride:{provider_member_id:'20-01'}}]){
  const data=await setup({reviews:[],shipments:[shipment('s','Y',8)],...override}).load('no-punch',['x','y'],true);
  assert.equal(data.sources[0].mappingIssue,true);assert.equal(data.sources[0].ownerId,'');
 }
});

test('linked evidence explains the daily gap without inventing a second punch or overriding Nill Map',async()=>{
 const nodes=stations.map(s=>({...s,is_active:true,provider_id:'amz',parent_station_id:s.id==='y'?'x':null,location_models:{code:s.id==='y'?'XPT':'EDSP'}}));
 const nilPeriods=[{station_id:'y',provider_id:'amz',provider_member_id:'2001',effective_from:'2026-11-01'}];
 const punches=[{id:'p',account_id:'w',location_id:'y',punch_date:date,punch_time:date+'T04:00:00Z'}];
 const {load}=setup({stationChecks:[{station_id:'x',worker:'w',day:date,other_punch:true,other_report:true}],nodes,nilPeriods,punches,reviews:[],shipments:[shipment('s','X',2),shipment('t','Y',34)]});
 const data=await load('daily',['x','y'],true);
 const x=data.rows.find(r=>r.stationId==='x'&&r.date===date);
 assert.deepEqual(x.linkedPunchStations,['Y']);assert.equal(x.punches,0);
 assert.equal(history.workedIdDailyNeedsReview(x),true);
 const queue=await load('punch',['x','y']);
 assert.equal(queue.rows.length,1);
 assert.equal(queue.rows[0].stationId,'x');
 assert.equal(queue.rows[0].crossStationReport,true);
 assert.equal(queue.rows[0].punches,0);
 assert.equal(data.sources.find(s=>s.id==='t').nilMapped,true);
 assert.equal(data.sources.find(s=>s.id==='s').nilMapped,false);
 assert.equal((await load('no-punch',['x'])).rows.length,0);
 const outside=(await load('daily',['x'],true)).rows.find(r=>r.date===date);
 assert.deepEqual(outside.linkedPunchStations,['linked station']);assert.equal(outside.punchTimes.length,0);
});

test('review-only day needs no local punch or local delivery import',async()=>{
 const stationChecks=[{station_id:'x',worker:'w',day:date,other_punch:true,other_report:false}];
 const q=await setup({stationChecks,shipments:[],punches:[],reviews:[]}).load('punch');
 assert.equal(q.rows.length,1);
 assert.equal(q.rows[0].punches,0);assert.equal(q.rows[0].ownDeliveries,0);
 assert.equal(history.workedIdPending(q.rows[0]),true);
});

test('cross-station rows show positive dated pay, deduplicate the provider and keep other punches separate',async()=>{
 const stationChecks=['x','y'].map(station_id=>({worker:'w',station_id,day:date,other_punch:station_id==='x',other_report:false,pending:true}));
 const punches=[{id:'p',account_id:'w',location_id:'y',punch_date:date,punch_time:date+'T04:00:00Z'}];
 const {load}=setup({stationChecks,reviews:[],punches,shipments:[],additional:[{...mapping,id:'m2',station_id:'y'}]});
 const detail=await load('punch',['x','y'],true);
 assert.equal(detail.rows.length,2);
 for(const row of detail.rows){
  assert.equal(row.multipleFixedStations,true);
  assert.equal(row.fixedTerms[0].rate,800);
  assert.deepEqual(row.providerIds,['2001']);
  assert.deepEqual(row.punchBreakdown,['Y · 1']);
 }
 assert.equal(history.workedIdDayCount(detail.rows),1);
 const list=await load('punch',['x','y']);
 assert.equal(list.rows[0].fixedTerms[0].name,'MG per day');
 assert.equal(list.rows[0].fixedTerms[0].rate,undefined);
 const none=setup({stationChecks,reviews:[],punches,shipments:[],mappingOverride:{payment_values:{MG_PER_DAY:0}}});
 assert.equal((await none.load('punch',['x','y'])).rows.length,0);
});

test('individual and bulk review subtract assignments from outside the selected station without disclosing recipient details', async()=>{
  const shares=[{id:'sh',source_shipment_id:'s',quantities:{total_delivery:2,c_return:1},review_id:'private'}];
  const fixture=setup({shares,reviews:[],shipments:[shipment('s','X',3),shipment('hidden','Y',12)]});
  for(const scope of ['punch','daily','no-punch']) {
    const {sources,reportDates,rows}=await fixture.load(scope,['x'],true);
    assert.equal(sources.length,1);
    assert.equal(sources[0].allocated.total_delivery,2);
    assert.equal(sources[0].allocated.c_return,1);
    if(scope==='daily') {
      const row=rows.find(r=>r.stationId==='x' && r.date===date && r.workerId==='w');
      assert.equal(row.givenDeliveries,2);
      assert.equal(row.adjustedDeliveries,1);
      assert.equal(row.usages[0].deliveries,1);
      assert.equal(JSON.stringify(row).includes('private'),false);
    }
    assert.equal(JSON.stringify(sources).includes('private'),false);
    assert.deepEqual(reportDates,[{stationId:'x',client:'Amazon',latest:date}]);
  }
  await assert.rejects(setup({failTable:'workforce_worked_id_shares'}).load('punch',['x'],true),/allocations/);
});

test('owner absence against a biometric punch at a different station needs a review even when deliveries were fully transferred',async()=>{
 const punches=[{id:'p',account_id:'legacy',location_id:'y',punch_date:date,punch_time:date+'T04:00:00Z'}];
 const shares=[{id:'sh',source_shipment_id:'s',owner_workforce_id:'w',owner_worked:false,owner_absence_confirmed:true,
   quantities:{total_delivery:3},workforce_worked_id_reviews:{decision:'worked',work_date:date}}];
 for (const [reviews,needsReview] of [[[],true],[[{...saved,decision:'not_worked'}],false]]){
   const data=await setup({punches,shares,reviews}).load('daily',['x','y'],true);
   assert.equal(data.sources[0].ownerPunchNeedsReview,needsReview);
   assert.equal(data.sources[0].ownerMarkedAbsent,!!reviews.length);
   const row=data.rows.find(r=>r.stationId==='x'&&r.date===date);
   assert.equal(!!row.excludedWithPunch,needsReview);
   if(needsReview)assert.match(history.workedIdChecks(row).join(' '),/verify attendance/);
 }
});

test('provisional training absence does not count as a separate attendance decision',async()=>{
 const punches=[{id:'p',account_id:'legacy',location_id:'x',punch_date:date,punch_time:date+'T04:00:00Z'}];
 for(const [status,version,expected] of [['pending',1,true],['rejected',1,true],['rejected',2,false]]) {
   const training=[{status,workforce_id:'w',work_date:date,station_id:'x',review_version:1,approver_ids:[]}];
   const reviews=[{...saved,decision:'not_worked',version}];
   const {sources}=await setup({training,punches,reviews}).load('daily',['x','y'],true);
   assert.equal(sources[0].ownerTrainingPending,status==='pending');
   assert.equal(sources[0].ownerPunchNeedsReview,expected);
 }
});
