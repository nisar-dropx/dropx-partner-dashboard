import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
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
function setup({reviews=[saved],shipments=[shipment('s','X',3)],punches=[],shares=[],failTable='',mappingOverride={}}={}){
 const reads=[];
 const tables={stations,workforce:[worker],workforce_worked_id_reviews:reviews,workforce_worked_id_shares:shares,
  profiles:[{id:'u',company_id:'c',full_name:'Reviewer'}],
  workforce_payout_publications:[{id:'pub',company_id:'c',publication_kind:'worksheet',workforce_id:'w',station_id:'x',period_start:'2026-11-01',period_end:'2026-11-30',source_calculated_at:'2026-12-03T08:00:00Z',published_at:'2026-12-03T08:01:00Z'}]};
 function query(name){let rows=[...(tables[name]||[])];const q={select(){return q},order(){return q},or(){return q},eq(k,v){if(k==='company_id')return q;rows=rows.filter(r=>k.includes('.')||r[k]===v);return q},in(k,v){rows=rows.filter(r=>v.includes(r[k]));return q},gte(k,v){rows=rows.filter(r=>k.includes('.')||r[k]>=v);return q},lte(k,v){rows=rows.filter(r=>k.includes('.')||r[k]<=v);return q},then(resolve){reads.push(name);return Promise.resolve({data:name===failTable?null:rows,error:name===failTable?{message:'Unavailable'}:null}).then(resolve)}};return q;}
 const db={from:query,rpc(name,args){if(name==='worked_id_read_snapshot')return Promise.resolve({data:{mappings:[{...mapping,...mappingOverride}],punches,shipments},error:null});if(name==='worked_id_outside_evidence')return Promise.resolve({data:{shipments:shipments.filter(s=>!args.p_stations.includes(s.station_code.toLowerCase())),punches:punches.filter(p=>!args.p_stations.includes(p.location_id))},error:null});return query(name)}};
 const mocks={'server-only':{},'./supabase-admin':{supabaseAdmin:db},'./supabase-pagination':{readAllRows:async q=>await q},'./worked-id-read':{readWorkedIdRows:async f=>await f(),workedIdReadBatches:async(items,size,f)=>items.length?[await f(items)]:[]},'./worked-id-review':review,'./worked-id-locks':locks,'./worked-id-history':history,'./worked-id-payout-status':payout,'./worked-id-delivery-gap':gap,
  './people-operational-hierarchy':{loadPeopleOperationalHierarchy:async()=>({byLocation:new Map()})},'./ops-pulse/nl-loss-clusters':{nlPeopleClusters:()=>({byStation:new Map(stations.map(s=>[s.id,{cluster:'Cluster'}]))})},'./worked-id-training-routing':{workedIdTrainingRouting:async()=>()=>({names:[],userIds:[]})},'./ops-pulse/cod':{todayKolkata:()=> '2026-12-04'},'./workforce-payout-population':{normalizePayoutIdentity:s=>String(s||'').toUpperCase(),resolveShipmentPayoutMapping:(s,ms)=>({kind:'mapped',workforceId:worker.id,matches:ms})}};
 const mod={exports:{}};
 new Function('require','exports','module',ts.transpileModule(readFileSync(new URL('./worked-id-review-data.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(key=>mocks[key]||{},mod.exports,mod);
 return {load:(scope='no-punch',scopeStations=['x'])=>mod.exports.loadWorkedIdReview('c',scopeStations,'2026-11-01','2026-11-30','u',undefined,false,scope==='no-punch',scope==='low'),reads};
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
