import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import ts from 'typescript';
import {workedIdMonth,workedIdErrorMessage} from '../../../../lib/worked-id-review.ts';
const station='11111111-1111-1111-1111-111111111111';
function route({allowed=true,failure=false,db=null,readOnly=false,refresh,scopeIds,allLocations=false}={}){
 const calls=[];const mocks={
  '@/lib/workforce-payout-loader':{loadWorkforcePayoutRows:async(...args)=>{
    calls.push(args);
    return {rows:[{locationId:station,paymentDetailsAvailable:true,dailyBreakdown:[{date:'2026-11-20',baseAmount:450,cpsShipments:15}]}]};
  }},
  '@/lib/authorization':{getAuthorization:async()=>({companyId:'company',userId:'viewer',readOnly,hasAllLocationAccess:allLocations,locationScopeIds:allowed?(scopeIds||[station]):[]}),hasPermission:()=>true},
  '@/lib/provider-mapping-access':{currentProviderMappingPageCode:()=> 'ops_provider_mapping'},
  '@/lib/worked-id-review':{workedIdMonth,workedIdErrorMessage},
  '@/lib/worked-id-read':{workedIdReadBatches:async(ids,size,fn)=>[await fn(ids)]},
  '@/lib/supabase-pagination':{readAllRows:async q=>await q},
  '@/lib/worked-id-provider-activity':{loadWorkedIdProviderActivity:async(...args)=>{calls.push(args);if(failure)throw Error('Provider activity could not be loaded. Please retry.');return {rows:[]};}},
  '@/lib/worked-id-case-history':{loadWorkedIdCaseHistory:async(...args)=>{calls.push(args);return {rows:[]};}},
  '@/lib/worked-id-review-data':{loadWorkedIdReview:async(...args)=>{calls.push(args);return {rows:[]};}},
  '@/lib/supabase-admin':{supabaseAdmin:db},
  '@/lib/workforce-payout-publication-refresh':{refreshWorkforcePayoutPublicationJobs:async args=>{calls.push({refresh:args});if(refresh instanceof Error)throw refresh;return refresh||{queueStatusChecked:true,failed:0,remainingUnfinished:0,warnings:[]};}},
  '@/lib/worked-id-performer':{loadWorkedIdPerformers:async(...args)=>{calls.push(args);return {days:[]};}},
 };
 const m={exports:{}};new Function('require','exports','module',ts.transpileModule(readFileSync(new URL('./route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(key=>mocks[key]||{},m.exports,m);
 return {...m.exports,calls};
}
const get=(extra={})=>new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review?'+new URLSearchParams({station,month:'2026-11',provider:'2001',...extra}));
test('review returns shipment counts only with the scoped daily pay request',async()=>{
 const r=route();
 const response=await r.GET(get({provider:'',worker:station}));
 assert.equal(response.status,200);
 assert.equal((await response.json()).pay[0].days[0].cpsShipments,15);
 assert.deepEqual(r.calls[0][1].locationScopeIds,[station]);
 assert.deepEqual(r.calls[0][4],{workforceIds:[station],includeLossRecoveries:false,includeReviewShipments:true});
 const denied=route({allowed:false});
 assert.equal((await denied.GET(get({provider:'',worker:station}))).status,400);
 assert.equal(denied.calls.length,0);
});
test('provider drill-down rejects out-of-scope stations before loading personal details',async()=>{
 const r=route({allowed:false});assert.equal((await r.GET(get())).status,400);assert.equal(r.calls.length,0);
});

test('committed updates remain successful when refresh fails, times out or cannot verify its queue',async()=>{
 const entries=[{stationId:station,workerId:station,date:'2026-11-20',decision:'confirmed_work',version:0,reason:'Verified work'}];
 for(const refresh of [new Error('timeout'),{queueStatusChecked:false,failed:0,remainingUnfinished:0,warnings:[]},{queueStatusChecked:true,failed:1,remainingUnfinished:0,warnings:[]},{queueStatusChecked:true,failed:0,remainingUnfinished:1,warnings:[]}]){
  let writes=0;const db={rpc:async()=>{writes++;return {data:{affected_workforce_ids:['actual','owner']},error:null}}};
  const r=route({db,refresh});const response=await r.POST(new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({scope:'delivery_without_punch',entries})}));
  assert.equal(response.status,200);assert.match((await response.json()).message,/Saved.*refresh is pending/);assert.equal(writes,1);
  assert.deepEqual(r.calls.find(c=>c.refresh).refresh.workforceIds,['actual','owner']);
  assert.equal(r.calls.find(c=>c.refresh).refresh.periodStart,'2026-11-01');assert.equal(r.calls.find(c=>c.refresh).refresh.periodEnd,'2026-11-30');
 }
});

test('business conflict returns its precise reason and never runs publication refresh',async()=>{
 for(const reason of ['Another reviewer changed this day. Reload before saving.','Mapping locked for this payout month.','Delivery evidence changed. Reload before allocating.']){
  const r=route({db:{rpc:async()=>({data:null,error:{message:reason}})}});
  const response=await r.POST(new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({stationId:station,workerId:station,date:'2026-11-20',decision:'confirmed_work',version:0,reason:'Verified'})}));
  assert.equal(response.status,400);assert.equal((await response.json()).error,reason);assert.equal(r.calls.length,0);
 }
});
test('provider request binds the current company, one permitted station and selected month',async()=>{
 const r=route();assert.equal((await r.GET(get())).status,200);assert.deepEqual(r.calls[0],['company',station,'2001','2026-11-01','2026-11-30',[station]]);
});
test('provider errors are visible instead of successful empty activity',async()=>{
 const r=route({failure:true});const response=await r.GET(get());assert.equal(response.status,400);assert.match((await response.json()).error,/retry/i);
});
test('reverse mismatch selects actionable loader; malformed saves still reject',async()=>{
 const r=route();await r.GET(get({provider:'',scope:'delivery_without_punch'}));assert.equal(r.calls[0][7],true);
 const response=await r.POST(new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({scope:'delivery_without_punch'})}));assert.equal(response.status,400);assert.match((await response.json()).error,/valid month/);
});
test('low delivery list and evidence use the same queue',async()=>{
 const r=route();await r.GET(get({provider:'',scope:'low_delivery'}));assert.equal(r.calls[0][8],true);
 await r.GET(get({provider:'',scope:'low_delivery',worker:station,mode:'evidence'}));assert.equal(r.calls[1][8],true);
});
test('cross-month batches are rejected before writes',async()=>{
 const r=route();const response=await r.POST(new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({entries:[{date:'2026-11-30'},{date:'2026-12-01'}]})}));assert.match((await response.json()).error,/one payout month/);
});

test('multi-date worker picker binds one station and rejects dates outside month',async()=>{
 const r=route();
 let response=await r.GET(get({provider:'',worker:station,mode:'performer',date:'2026-11-20',dates:'2026-11-20,2026-11-21'}));
 assert.equal(response.status,200);assert.deepEqual(r.calls[0].at(-1),['2026-11-20','2026-11-21']);
 response=await r.GET(get({provider:'',worker:station,mode:'performer',date:'2026-11-20',dates:'2026-11-20,2026-12-01'}));
 assert.equal(response.status,400);assert.equal(r.calls.length,1);
});

test('Excel bulk preview uses the atomic validator and readonly users cannot write',async()=>{
 const calls=[];const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{affected_workforce_ids:['w']},error:null}}};
 const entries=[{stationId:station,workerId:station,date:'2026-11-20',decision:'confirmed_work',version:0,reason:'Verified work'}];
 const req=()=>new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({mode:'import_batch',preview:true,entries})});
 const r=route({db}),res=await r.POST(req());assert.equal(res.status,200);assert.equal((await res.json()).validated,true);assert.equal(calls[0].name,'save_worked_id_import_batch');assert.equal(calls[0].args.p_preview,true);
 const denied=await route({db,readOnly:true}).POST(req());assert.equal(denied.status,400);assert.equal(calls.length,1);
});

test('punch Excel preview binds the punch transaction without accepting caller workflow overrides',async()=>{
 const calls=[],db={rpc:async(name,args)=>{calls.push({name,args});return {data:{affected_workforce_ids:['w']},error:null}}};
 const request=scope=>new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({mode:'import_batch',scope,preview:true,entries:[{stationId:station,workerId:station,date:'2026-11-20',decision:'not_worked',version:0,reason:'Verified absence',workflow:'forged'}]})});
 const r=route({db});assert.equal((await r.POST(request('exceptions'))).status,200);
 assert.equal(calls[0].name,'save_worked_id_import_batch');assert.equal(calls[0].args.p_entries[0].workflow,'punch');
 assert.equal((await r.POST(request('daily'))).status,400);assert.equal(calls.length,1);
});


test('Other - Mark Present uses the normal audited batch and cannot override daily/import flows',async()=>{
 const calls=[],db={rpc:async(name,args)=>{calls.push({name,args});return {data:{affected_workforce_ids:['w']},error:null}}};
 const entries=[{stationId:station,workerId:station,date:'2026-11-20',decision:'other_present',version:0,reason:'Verified station duty',shares:[]}];
 const request=scope=>new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({scope,entries})});
 assert.equal((await route({db}).POST(request('exceptions'))).status,200);
 assert.equal(calls[0].name,'save_workforce_worked_id_batch');assert.equal(calls[0].args.p_entries[0].decision,'other_present');
 assert.equal((await route({db}).POST(request('daily'))).status,400);assert.equal(calls.length,1);
});


test('alternative evidence includes every permitted location rather than the list station',async()=>{
 const other='22222222-2222-2222-2222-222222222222';
 const r=route({scopeIds:[station,other]});
 assert.equal((await r.GET(get({provider:'',worker:station,mode:'evidence',scope:'exceptions'}))).status,200);
 assert.deepEqual(r.calls[0][1],[station,other]);
});

test('all-location evidence returns a retryable error when station lookup fails or has no data',async()=>{
 for(const result of [{data:null,error:null},{data:null,error:{message:'timeout'}}]){
  const db={from:()=>{const q={select:()=>q,eq:()=>q,order:()=>q,then:resolve=>resolve(result)};return q;}};
  const r=route({db,allLocations:true});
  const response=await r.GET(get({provider:'',worker:station,mode:'evidence',scope:'exceptions'}));
  assert.equal(response.status,400);assert.equal((await response.json()).error,'Location evidence unavailable. Retry.');assert.equal(r.calls.length,0);
 }
});

test('cross-location shares reject source locations outside reviewer access before any save',async()=>{
 const other='22222222-2222-2222-2222-222222222222',source='33333333-3333-3333-3333-333333333333';let writes=0;
 const db={rpc:async()=>{writes++;return {data:{},error:null}},from:table=>{const q={select:()=>q,eq:()=>q,in:()=>q,then:resolve=>resolve({data:table==='stations'?[{id:other,station_code:'OTHER'}]:[{id:source,station_code:'OTHER',work_date:'2026-11-20'}],error:null})};return q;}};
 const req=()=>new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({scope:'exceptions',entries:[{stationId:station,workerId:station,date:'2026-11-20',decision:'worked',version:0,reason:'Cross location work verified',shares:[{source_shipment_id:source}]}]})});
 const denied=await route({db}).POST(req());assert.equal(denied.status,400);assert.match((await denied.json()).error,/Location access denied/);assert.equal(writes,0);
 assert.equal((await route({db,scopeIds:[station,other]}).POST(req())).status,200);assert.equal(writes,1);
});

test('two-DA saves and corrections recheck both workers and the source station, rejecting stale or unconfirmed requests',async()=>{
 const other='22222222-2222-2222-2222-222222222222',report='33333333-3333-3333-3333-333333333333';
 for(const mode of ['split_performers','reopen_split']){
  const scopeIds=[station,other,report],writes=[];
  const db={rpc:async(name,args)=>{writes.push({name,args});return {data:{affected_workforce_ids:['a','b','c']},error:null}}};
  const entries=[station,other].map((stationId,i)=>({stationId,workerId:'w'+i,version:2,decision:mode==='reopen_split'?'reopened':'worked',reason:'Supervisor verified',date:'2026-12-02'}));
  const post=(r,extra={})=>r.POST(new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({mode,reportStationId:report,ownerId:'c',ownerVersion:0,ownerWorked:false,confirmed:true,source:{id:'s'},entries,preview:false,...extra})}));
  for(const opts of [{scopeIds:[station,report]},{scopeIds:[station,other]},{scopeIds,readOnly:true}]){
   const r=route({db,...opts});assert.equal((await post(r)).status,400);
  }
  const r=route({db,scopeIds});
  for(const invalid of [{confirmed:false},{entries:[entries[0],entries[0]]},{entries:[entries[0],{...entries[1],date:'2026-12-03'}]},{preview:true}]){
   assert.equal((await post(r,invalid)).status,400);
  }
  assert.equal(writes.length,0);
  assert.equal((await post(r)).status,200);assert.equal(writes.length,1);
  assert.equal(writes[0].name,mode==='reopen_split'?'reopen_worked_id_split':'split_worked_id_report');
  assert.equal(writes[0].args.p_actor,'viewer');assert.equal(writes[0].args.p_company,'company');
  assert.deepEqual(r.calls[0].refresh.workforceIds,['a','b','c']);
 }
});

test('station checks use the transactional recheck for only the selected date',async()=>{
 const calls=[],db={rpc:async(name,args)=>{calls.push({name,args});return {data:{affected_workforce_ids:['w']},error:null}}};
 const entries=[{stationId:station,workerId:station,date:'2026-11-20',decision:'other_present',version:0,reason:'Verified linked shift',shares:[]}];
 const request=new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({scope:'exceptions',crossStation:true,entries})});
 assert.equal((await route({db}).POST(request)).status,200);
 assert.equal(calls[0].name,'save_worked_id_station_batch');
 assert.equal(calls[0].args.p_entries.length,1);
});

test('case history validates the station and reuses read scope without calculating pay', async()=>{
 const query={provider:'',worker:station,mode:'history',dates:'2026-11-20'};
 const denied=route({allowed:false,db:{}});
 assert.equal((await denied.GET(get(query))).status,400);
 assert.equal(denied.calls.length,0);
 const r=route({readOnly:true,db:{}});
 const response=await r.GET(get(query));
 assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"private, no-store");
 assert.equal(r.calls.length,1);
 assert.deepEqual(r.calls[0].slice(1,5),["company",[station],station,station]);
});

test('spreadsheet cannot replace saved allocations or omit its evidence, even with a modified request', async()=>{
 const query={data:[{workforce_id:station,work_date:'2026-11-20'}]};
 for(const fn of ['select','eq','in','gte','lte','order']) query[fn]=()=>query;
 let writes=0;
 const app=route({db:{from:()=>query,rpc:()=>{writes++;}}});
 const entry={workerId:station,stationId:station,date:'2026-11-20',decision:'not_worked',version:0,reason:'Verified'};
 for(const [scope,entries,msg] of [
   ['exceptions',[{...entry,version:1}],/already has an ID allocation/],
   ['exceptions',[entry,entry],/one update/],
   ['exceptions',[{...entry,decision:'worked',shares:[{source_shipment_id:'s'}]}],/incomplete/],
   ['delivery_without_punch',[{...entry,decision:'worked',sources:[{id:'s'}]}],/incomplete/],
 ]) {
   const res=await app.POST(new Request('https://ops.dropxlogistics.com/api/provider-mapping/worked-id-review',{method:'POST',headers:{origin:'https://ops.dropxlogistics.com'},body:JSON.stringify({mode:'import_batch',scope,preview:false,entries})}));
   assert.equal(res.status,400);assert.match((await res.json()).error,msg);
 }
 assert.equal(writes,0);
});
