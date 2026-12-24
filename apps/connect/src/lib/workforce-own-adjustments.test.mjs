import * as bonuses from '../../../../src/lib/da-bonus-live.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {kilometreRate,isKilometreField} from '../../../../src/lib/workforce-route-distance.ts';
import {ownRouteFuel} from './own-route-fuel.ts';
import {ownLossRecoveryEstimate} from './own-loss-recovery.ts';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {allocateCombinedProductionThresholds} from '../../../../src/lib/workforce-production-threshold.ts';
import {reconcileOwnProduction} from './own-production-breakdown.ts';

const compiled=ts.transpileModule(readFileSync(new URL('./workforce-own-adjustments.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {ownAdjustmentLedger,loadOwnAdjustmentLedger}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const dailyCompiled=ts.transpileModule(readFileSync(new URL('./workforce-daily-card.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {allocateOwnDailyCards}=await import(`data:text/javascript;base64,${Buffer.from(dailyCompiled).toString('base64')}`);
import {ownIncentives} from './workforce-own-incentives.ts';
const personalCompiled=ts.transpileModule(readFileSync(new URL('./personal-payment-card.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {personalPaymentCard}=await import(`data:text/javascript;base64,${Buffer.from(personalCompiled).toString('base64')}`);
const policyCompiled=ts.transpileModule(readFileSync(new URL('../../../../src/lib/workforce-payment-policy.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const policyUrl=`data:text/javascript;base64,${Buffer.from(policyCompiled).toString('base64')}`;
const attendanceCaptureCompiled=ts.transpileModule(readFileSync(new URL('../../../../src/lib/workforce-attendance-capture.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const attendanceCaptureUrl=`data:text/javascript;base64,${Buffer.from(attendanceCaptureCompiled).toString('base64')}`;
const attendanceCapture=await import(attendanceCaptureUrl);
const providerAttendanceCompiled=ts.transpileModule(readFileSync(new URL('./provider-attendance-payment.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
 .replace('"../../../../src/lib/workforce-payment-policy.ts"',JSON.stringify(policyUrl))
 .replace('"../../../../src/lib/workforce-attendance-capture.ts"',JSON.stringify(attendanceCaptureUrl));
const {calculateProviderAttendancePayments,hasProviderAttendanceComponents}=await import(`data:text/javascript;base64,${Buffer.from(providerAttendanceCompiled).toString('base64')}`);
const from='2026-09-01',to='2026-09-30';
const row=(overrides={})=>({id:'claim-1',company_id:'company',workforce_id:'person',adjustment_type:'earning',category:'reimbursement',amount:'200.00',effective_date:'2026-09-12',status:'approved',requested_at:'2026-09-10T09:00:00Z',reviewed_at:'2026-09-11T09:00:00Z',payroll_run_id:null,...overrides});
const account={id:'person',companyId:'company',profileType:'workforce',workspace:'workforce',pageAccess:['earnings']};
const ledger=(rows,mileage=[])=>ownAdjustmentLedger(rows,mileage,'company','person',from,to);
const mileage=(overrides={})=>({adjustment_id:'claim-1',company_id:'company',workforce_id:'person',work_date:'2026-09-09',kilometres:'40',rate_per_km:'5',...overrides});

test('approved and posted count once; pending, rejected and cancelled do not',()=>{
 const result=ledger([row(),row({id:'2',status:'posted',payroll_run_id:'run',adjustment_type:'deduction',amount:'45.50'}),row({id:'3',status:'pending',reviewed_at:null}),row({id:'4',status:'rejected'}),row({id:'5',status:'cancelled',reviewed_at:null})]);
 assert.deepEqual(result.summary,{additions:200,deductions:45.5,net:154.5,pendingCount:1});
 assert.equal(result.entries.find(r=>r.id==='2').status,'posted');
 assert.equal(result.entries.filter(r=>r.includedInEstimate).length,2);
});
test('identical duplicate is not double-counted; conflicting duplicate fails',()=>{
 assert.equal(ledger([row(),row()]).summary.additions,200);
 assert.throws(()=>ledger([row(),row({amount:201})]),/changed during loading/);
});
test('cross-company and cross-person rows fail closed',()=>{
 for(const change of [{company_id:'another-company'},{workforce_id:'another-person'}]){
  assert.throws(()=>ledger([row(change)]),/scope/);
  assert.throws(()=>ledger([row()],[mileage(change)]),/scope/);
 }
});
test('output is a whitelist, never contains internal evidence, identities or comments',()=>{
 const result=ledger([row({reason:'SECRET REASON',review_remarks:'SECRET NOTE',reviewed_by:'SECRET REVIEWER',requested_by:'SECRET MAKER',external_reference:'SECRET REF'})],[mileage({evidence:'SECRET EVIDENCE',created_by:'SECRET AUTHOR'})]);
 assert.equal(JSON.stringify(result).includes('SECRET'),false);
 assert.deepEqual(Object.keys(result.entries[0]).sort(),['amount','category','id','includedInEstimate','kind','mileage','postingDate','requestedAt','reviewedAt','status']);
 assert.deepEqual(result.entries[0].mileage,{workDate:'2026-09-09',kilometres:40,ratePerKm:5});
});
test('work date remains distinct from posting date for late mileage',()=>{
 const result=ledger([row()],[mileage({work_date:'2026-08-31'})]);
 assert.equal(result.entries[0].postingDate,'2026-09-12');
 assert.equal(result.entries[0].mileage.workDate,'2026-08-31');
});
test('unreconciled mileage and duplicate evidence fail closed',()=>{
 for(const change of [{kilometres:41},{rate_per_km:0},{kilometres:NaN},{work_date:'2026-09-13'},{work_date:'2026-02-30'}])assert.throws(()=>ledger([row()],[mileage(change)]),/reconciled/);
 assert.throws(()=>ledger([row()],[mileage(),mileage()]),/Duplicate mileage/);
});
test('invalid amounts, history, states and unsupported dates cannot produce an estimate',()=>{
 for(const amount of [0,-1,'NaN',Infinity,'1.001',Number.MAX_SAFE_INTEGER])assert.throws(()=>ledger([row({amount})]),/amount/);
 for(const change of [{status:'paid'},{status:'draft'},{adjustment_type:'payroll'},{status:'posted'},{reviewed_at:null},{requested_at:'bad date'},{reviewed_at:'bad date'},{effective_date:'2026-08-31'},{effective_date:'2026-02-30'}])assert.throws(()=>ledger([row(change)]));
 for(const range of [['2026-02-30',to],[to,from],['2025-01-01',to]])assert.throws(()=>ownAdjustmentLedger([],[],'company','person',...range));
});

function database(respond){
 const calls=[];
 return {calls,rpc:async()=>({data:[],error:null}),from(table){const query={table,operations:[]};calls.push(query);
  const chain={};for(const method of ['select','eq','is','neq','in','gte','lte','or','order','range'])chain[method]=(...args)=>{query.operations.push([method,...args]);return chain;};
  chain.maybeSingle=()=>{query.operations.push(['maybeSingle']);return Promise.resolve(respond(query));};
  chain.then=(resolve,reject)=>Promise.resolve(respond(query)).then(resolve,reject);return chain;
 }};
}
const operation=(query,method,...args)=>query.operations.some(op=>JSON.stringify(op)===JSON.stringify([method,...args]));
test('loader checks page/workspace authorization before accessing any table',async()=>{
 const db=database(()=>{throw Error('must not query');});
 for(const change of [{workspace:'people'},{pageAccess:[]}])await assert.rejects(loadOwnAdjustmentLedger(db,{...account,...change},from,to),/access/);
 assert.equal(db.calls.length,0);
});
test('canonical and protected legacy lookups use exact company and identity',async()=>{
 for(const profileType of ['workforce','contractor','employee','field_executive']){
  const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='workforce_adjustments'?[row()]:[mileage()],error:null}));
  const result=await loadOwnAdjustmentLedger(db,{...account,profileType},from,to);
  assert.equal(result.summary.additions,200);
  for(const query of db.calls)assert.ok(operation(query,'eq','company_id','company'));
  const identity=db.calls[0];
  assert.ok(operation(identity,'is','deleted_at',null));assert.ok(operation(identity,'neq','migration_state','reclassified'));
  if(profileType==='workforce')assert.ok(operation(identity,'eq','id','person'));
  else {assert.ok(operation(identity,'eq','source_profile_type',profileType));assert.ok(operation(identity,'eq','source_profile_id','person'));}
  for(const query of db.calls.slice(1))assert.ok(operation(query,'eq','workforce_id','person'));
  const adjustment=db.calls[1];assert.ok(operation(adjustment,'gte','effective_date',from));assert.ok(operation(adjustment,'lte','effective_date',to));
  assert.ok(adjustment.operations.find(op=>op[0]==='in'&&op[1]==='status'&&!op[2].includes('draft')));
  for(const query of db.calls){const columns=query.operations.find(op=>op[0]==='select')[1];assert.doesNotMatch(columns,/\*|reason|remarks|evidence|requested_by|reviewed_by|external_reference/);}
 }
});
test('missing canonical link is explicitly unavailable, not a healthy empty ledger',async()=>{
 const db=database(()=>({data:null,error:null}));
 assert.equal((await loadOwnAdjustmentLedger(db,account,from,to)).available,false);
 assert.equal(db.calls.length,1);
});
test('data and ambiguous-identity failures cannot silently become zero',async()=>{
 for(const failTable of ['workforce','workforce_adjustments','workforce_mileage_claims']){
  const db=database(q=>q.table===failTable?{data:null,error:{message:'sensitive db info'}}:{data:q.table==='workforce'?{id:'person'}:q.table==='workforce_adjustments'?[row()]:[],error:null});
  await assert.rejects(loadOwnAdjustmentLedger(db,account,from,to),error=>!error.message.includes('sensitive db info'));
 }
});
test('more than one database page is reconciled, mileage lookups are chunked',async()=>{
 const db=database(q=>{
  if(q.table==='workforce')return {data:{id:'person'},error:null};
  if(q.table==='workforce_mileage_claims')return {data:[],error:null};
  const offset=q.operations.find(op=>op[0]==='range')[1];
  return {data:Array.from({length:offset===0?500:1},(_,n)=>row({id:`${offset+n}`,amount:1})),error:null};
 });
 const result=await loadOwnAdjustmentLedger(db,account,from,to);
 assert.equal(result.entries.length,501);assert.equal(result.summary.additions,501);
 assert.equal(db.calls.filter(q=>q.table==='workforce_mileage_claims').length,6);
 assert.ok(db.calls.some(q=>operation(q,'range',500,999)));
});
test('unbounded or unexpectedly scoped results are rejected',async()=>{
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:Array.from({length:500},(_,n)=>row({id:`${n}`})),error:null}));
 await assert.rejects(loadOwnAdjustmentLedger(db,account,from,to),/Too many/);
 const other=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='workforce_adjustments'?[row({workforce_id:'other'})]:[],error:null}));
 await assert.rejects(loadOwnAdjustmentLedger(other,account,from,to),/scope/);
});

function earningsRoute(db,authenticate=async()=>account,resolveMapping=()=>null,routeContext={enabledFrom:null,rows:[],manual:[],rateOverrides:[]},loadAdvance=async()=>0){
 const source=readFileSync(new URL('../../app/api/connect/earnings/route.ts',import.meta.url),'utf8');
 const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const module={exports:{}};
 const imports={
  '../../../../../../src/lib/da-bonus-live':bonuses,
  '../../../../../../src/lib/workforce-route-distance-data':{loadRouteDistanceContext:async()=>routeContext},
  '../../../../../../src/lib/workforce-route-distance':{kilometreRate,isKilometreField},
  '@/lib/own-route-fuel':{ownRouteFuel},
  '@/lib/own-loss-recovery':{ownLossRecoveryEstimate},
  '@/lib/own-loss-due':{loadOwnLossDue:async(db,company,worker,month)=>{
    const result=await db.rpc('nl_loss_recovery_due',{p_company:company,p_salary_month:month,p_target:'workforce'},{get:true});
    if(result.error)throw new Error('Your loss deductions could not be verified. Please retry.');
    return result.data.filter(row=>row.worker_id===worker);
  }},
  '@/lib/own-advance-deduction':{loadOwnAdvanceDeduction:loadAdvance},
  '@/lib/workforce-payment-mapping':{paymentMappingForDay:resolveMapping},
  '@/lib/workforce-payment-period':{workforcePaymentMonth:()=>({from})},
  'next/server':{NextResponse:{json:(body,init)=>new Response(JSON.stringify(body),{...init,headers:{'Content-Type':'application/json',...init?.headers}})}},
  '../../../../src/lib/connect-auth':{requireConnectAccount:authenticate},
  '../../../../src/lib/supabase-admin':{supabaseAdmin:db},
  '../../../../../../src/lib/workforce-attendance-capture.ts':attendanceCapture,
  '../../../../../../src/lib/workforce-production-threshold.ts':{allocateCombinedProductionThresholds},
  '@/lib/workforce-own-adjustments':{loadOwnAdjustmentLedger},
  '@/lib/workforce-daily-card':{allocateOwnDailyCards},
  '@/lib/personal-payment-card':{personalPaymentCard},
  '@/lib/workforce-own-incentives':{ownIncentives}
  ,'@/lib/direct-workforce-payment':{assertNoProviderDirectOverlap:()=>{}}
  ,'@/lib/direct-workforce-payment-data':{
   resolveCanonicalPaymentWorker:async current=>{
    let query=db.from('workforce').select('id,designation_id,location_id,source_profile_id,source_profile_type').eq('company_id',current.companyId).is('deleted_at',null).neq('migration_state','reclassified');
    query=current.profileType==='workforce'?query.eq('id',current.id):query.eq('source_profile_type',current.profileType).eq('source_profile_id',current.id);
    const result=await query.maybeSingle();if(result.error)throw Error('Your Workforce identity could not be verified.');return result.data;
   },
   attendanceIdentityFilter:worker=>`workforce_id.eq.${worker.id}`,
   loadDirectPaymentContext:async()=>({allocations:[],methods:[],attendance:[],days:[]}),
   paymentMethodById:()=>new Map()
   },
   '@/lib/provider-attendance-payment':{
    calculateProviderAttendancePayments,
    hasProviderAttendanceComponents
   }
  };
 new Function('require','exports',output)(name=>{assert.ok(imports[name],`unexpected import ${name}`);return imports[name];},module.exports);
 return module.exports.GET;
}
const request=()=>new Request('https://one.example/api/connect/earnings?accountId=person&profileType=workforce&month=2026-09');
test('route denies expired/foreign accounts before reading any earnings data',async()=>{
 const db=database(()=>{throw Error('must not query');});
 const response=await earningsRoute(db,async()=>{throw Error('This account is not available for the current login.');})(request());
 assert.equal(response.status,400);assert.equal(db.calls.length,0);
 assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal(response.headers.get('vary'),'Cookie');
 assert.equal('summary' in await response.json(),false);
});
test('route reconciles adjustments without provider mappings and preserves statement separation',async()=>{
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='workforce_adjustments'?[row(),row({id:'deduction',adjustment_type:'deduction',amount:25,status:'posted',payroll_run_id:'run'}),row({id:'pending',status:'pending',reviewed_at:null,amount:500})]:[],error:null}));
 const response=await earningsRoute(db)(request()),body=await response.json();
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.equal(response.headers.get('vary'),'Cookie');assert.equal(body.earnings.length,0);
 assert.deepEqual(body.summary,{workDays:0,baseAmount:0,additions:200,grossAmount:200,incentiveAmount:0,deductionAmount:25,netAmount:175,lossRecoveryAmount:0,lossRecoveryDeferred:0,advanceRecoveryAmount:0});
 assert.equal(body.adjustments.summary.pendingCount,1);
 assert.equal(db.calls.some(q=>['workforce_payroll_items','payment_requests'].includes(q.table)),false);
});
test('route fails closed on adjustment lookup error, never returns partial financial totals',async()=>{
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:[],error:q.table==='workforce_adjustments'?{message:'db failed'}:null}));
 const response=await earningsRoute(db)(request()),body=await response.json();
 assert.equal(response.status,400);assert.match(body.error,/could not be loaded/);assert.equal('summary' in body,false);
 assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('route shares fixed daily pay across provider IDs but retains each ID trace',async()=>{
 const card={id:'card',provider_id:'provider',station_id:'station',designation_id:null,pay_type:'fixed_daily',effective_from:from,effective_to:to,status:'active',fixed_amount:800,guarantee_amount:0,delivery_rate:0,return_rate:0,mfn_rate:0,mfn_return_rate:0,fuel_rate:0};
 const mappings=['A','B'].map(id=>({id,provider_member_id:id,provider_id:'provider',station_id:'station',providers:{name:'Provider'},payment_methods:{name:'Fixed daily'}}));
 const source=mappings.map((m,n)=>({id:'source-'+n,provider_employee_id:m.id,work_date:from,station_code:'TEST',client:'Provider',total_delivery:n?50:10,total_activity:n?50:10,c_return:0,mfn:0,mfn_return:0}));
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='field_executive_provider_mappings'?mappings:q.table==='workforce_payout_shipment_facts'?source:q.table==='stations'?[{id:'station',station_code:'TEST'}]:q.table==='workforce_rate_cards'?[card]:[],error:null}));
 const response=await earningsRoute(db,async()=>account,(all,row)=>all.find(m=>m.provider_member_id===row.provider_employee_id))(request()),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.earnings.length,2);assert.equal(body.summary.workDays,1);assert.equal(body.summary.baseAmount,800);assert.equal(body.summary.netAmount,800);
 assert.deepEqual(body.earnings.map(e=>e.baseAmount),[133.33,666.67]);
 assert.equal(body.earnings[0].daily[0].calculationSource,'workforce_rate_card');assert.equal(body.earnings[0].daily[0].payType,'fixed_daily');assert.equal(body.earnings[0].daily[0].deliveries,10);
 assert.ok(db.calls.filter(q=>q.table==='workforce_payout_shipment_facts').every(q=>operation(q,'eq','company_id','company')));
});

test('route adds provider attendance heads once while production remains shipment-driven',async()=>{
 const attendanceComponent={component_code:'FIXED_PAY_PER_DAY',component_type:'amount',label:'Fixed pay per day',pay_schedule:'per_day',sort_order:1,is_active:true,payment_fields:{code:'FIXED_PAY_PER_DAY',label:'Fixed pay per day',field_type:'amount',pay_schedule:'per_day',calculation_type:'fixed_daily',calculation_source:'attendance_eligibility'}};
 const productionComponent={component_code:'DELIVERY',component_type:'production',label:'Delivery',pay_schedule:null,sort_order:2,is_active:true,payment_fields:{code:'DELIVERY',label:'Delivery',field_type:'production',pay_schedule:null,calculation_type:'count_x_rate',calculation_source:'total_delivery'}};
 const mapping={id:'A',provider_member_id:'A',provider_id:'provider',station_id:'station',payment_method_id:'method',payment_values:{FIXED_PAY_PER_DAY:800,DELIVERY:10},effective_from:from,effective_to:to,status:'active',providers:{name:'Provider'},payment_methods:{id:'method',name:'Attendance plus production',payment_method_components:[attendanceComponent,productionComponent]}};
 const sources=[{id:'source-1',provider_employee_id:'A',work_date:'2026-09-01',station_code:'TEST',client:'Provider',total_delivery:10,total_activity:10,c_return:0,mfn:0,mfn_return:0},{id:'source-3',provider_employee_id:'A',work_date:'2026-09-03',station_code:'TEST',client:'Provider',total_delivery:5,total_activity:5,c_return:0,mfn:0,mfn_return:0}];
 const attendance=[{id:'attendance-1',punch_date:'2026-09-01',status:'P',work_minutes:480},{id:'attendance-2',punch_date:'2026-09-02',status:'HD',work_minutes:240},{id:'attendance-3',punch_date:'2026-09-03',status:'A',work_minutes:0}];
 const allocation={provider_id:'provider',provider_model_id:null,provider_production_metrics:{source_key:'total_delivery'},payment_fields:{code:'DELIVERY',label:'Delivery',field_type:'production'}};
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='field_executive_provider_mappings'?[mapping]:q.table==='workforce_payout_shipment_facts'?sources:q.table==='workforce_payout_attendance_facts'?attendance:q.table==='stations'?[{id:'station',station_code:'TEST'}]:q.table==='payment_field_provider_metrics'?[allocation]:[],error:null}));
 const response=await earningsRoute(db,async()=>account,(all,row)=>all.find(item=>item.provider_member_id===row.provider_employee_id))(request()),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));
 assert.deepEqual(body.earnings[0].daily.map(day=>[day.date,day.baseAmount]),[['2026-09-03',50],['2026-09-02',400],['2026-09-01',900]]);
 assert.equal(body.summary.baseAmount,1350);
 assert.equal(body.earnings[0].production.find(line=>line.label==='Delivery').amount,150);
 assert.equal(body.earnings[0].production.find(line=>line.label==='Fixed pay per day').amount,1200);
 assert.doesNotThrow(()=>reconcileOwnProduction(body.earnings,body.summary));
});

test('route applies one monthly combined minimum across provider IDs and never falls back to a rate card',async()=>{
 const thresholdMethod={period:'month',component_codes:['DELIVERY','CUSTOMER_RETURN']};
 const thresholdSnapshot={...thresholdMethod,minimum_units:1000};
 const components=[
  {component_code:'DELIVERY',component_type:'production',label:'Delivery',sort_order:1,is_active:true,payment_fields:{code:'DELIVERY',label:'Delivery',field_type:'production',calculation_type:'count_x_rate',calculation_source:'total_delivery'}},
  {component_code:'CUSTOMER_RETURN',component_type:'production',label:'Customer return',sort_order:2,is_active:true,payment_fields:{code:'CUSTOMER_RETURN',label:'Customer return',field_type:'production',calculation_type:'count_x_rate',calculation_source:'customer_return'}}
 ];
 const makeMappings=snapshot=>['A','B'].map(id=>({id,provider_member_id:id,provider_id:'provider',station_id:'station',workforce_id:'person',payment_method_id:'method',payment_values:{DELIVERY:10,CUSTOMER_RETURN:5},production_threshold_config:snapshot,effective_from:from,effective_to:to,status:'active',providers:{name:'Provider'},payment_methods:{id:'method',name:'Combined threshold',production_threshold_config:thresholdMethod,payment_method_components:components}}));
 const sources=[
  {id:'delivery-source',provider_employee_id:'A',work_date:from,station_code:'TEST',client:'Provider',total_delivery:900,total_activity:900,c_return:0,mfn:0,mfn_return:0,da_total_pay:9999},
  {id:'return-source',provider_employee_id:'B',work_date:from,station_code:'TEST',client:'Provider',total_delivery:0,total_activity:200,c_return:200,mfn:0,mfn_return:0,da_total_pay:9999}
 ];
 const allocations=[
  {provider_id:'provider',provider_model_id:null,provider_production_metrics:{source_key:'total_delivery'},payment_fields:{code:'DELIVERY',label:'Delivery',field_type:'production'}},
  {provider_id:'provider',provider_model_id:null,provider_production_metrics:{source_key:'customer_return'},payment_fields:{code:'CUSTOMER_RETURN',label:'Customer return',field_type:'production'}}
 ];
 const card={id:'card',provider_id:'provider',station_id:'station',designation_id:null,pay_type:'fixed_daily',effective_from:from,effective_to:to,status:'active',fixed_amount:5000};
 const run=async snapshot=>{
  const mappings=makeMappings(snapshot);
  const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='field_executive_provider_mappings'?mappings:q.table==='workforce_payout_shipment_facts'?sources:q.table==='stations'?[{id:'station',station_code:'TEST',location_model_id:null}]:q.table==='payment_field_provider_metrics'?allocations:q.table==='workforce_rate_cards'?[card]:[],error:null}));
  const response=await earningsRoute(db,async()=>account,(all,row)=>all.find(mapping=>mapping.provider_member_id===row.provider_employee_id))(request());
  return {response,body:await response.json()};
 };
 const configured=await run(thresholdSnapshot);
 assert.equal(configured.response.status,200,JSON.stringify(configured.body));
 assert.equal(configured.body.summary.baseAmount,500);
 assert.deepEqual(configured.body.earnings.map(earning=>earning.baseAmount),[0,500]);
 assert.equal(configured.body.earnings.flatMap(earning=>earning.daily).flatMap(day=>day.production).find(line=>line.label==='Customer return'&&line.amount===500)?.count,100);

 const missing=await run(null);
 assert.equal(missing.response.status,200,JSON.stringify(missing.body));
 assert.equal(missing.body.summary.baseAmount,0);
 assert.ok(missing.body.earnings.flatMap(earning=>earning.daily).flatMap(day=>day.production).some(line=>line.thresholdConfigurationMissing));
});

test('route reconciles daily incentives and adjustments separately without leaking policy rows',async()=>{
 const mappings=['A','B'].map(id=>({id,provider_member_id:id,provider_id:'provider',station_id:'station',providers:{name:'Provider'},payment_methods:{name:'Fixed daily'}}));
 const sources=mappings.map((m,n)=>({id:'source-'+n,provider_employee_id:m.id,work_date:from,station_code:'TEST',client:'Provider',total_delivery:n?50:10,total_activity:n?50:10,c_return:0,mfn:0,mfn_return:0}));
 const card={id:'card',provider_id:'provider',station_id:'station',designation_id:null,pay_type:'fixed_daily',effective_from:from,effective_to:to,status:'active',fixed_amount:800};
 const campaign={id:'campaign',company_id:'company',name:'Approved reward',provider_id:'provider',station_id:'station',designation_id:'DA',metric:'total_delivery',calculation_type:'per_unit_above_threshold',threshold_value:45,rate_value:12,flat_amount:0,maximum_amount:null,effective_from:from,effective_to:to,status:'active',approved_at:'2026-08-31T00:00:00Z',owner_note:'PRIVATE'};
 const db=database(q=>({data:q.table==='workforce'?{id:'person',designation_id:'DA'}:q.table==='field_executive_provider_mappings'?mappings:q.table==='workforce_payout_shipment_facts'?sources:q.table==='stations'?[{id:'station',station_code:'TEST'}]:q.table==='workforce_rate_cards'?[card]:q.table==='workforce_incentive_campaigns'?[campaign]:q.table==='workforce_adjustments'?[row(),row({id:'deduction',adjustment_type:'deduction',amount:25})]:[],error:null}));
 const response=await earningsRoute(db,async()=>account,(all,row)=>all.find(m=>m.provider_member_id===row.provider_employee_id))(request()),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));assert.deepEqual(body.summary,{workDays:1,baseAmount:800,additions:200,grossAmount:1180,incentiveAmount:180,deductionAmount:25,netAmount:1155,lossRecoveryAmount:0,lossRecoveryDeferred:0,advanceRecoveryAmount:0});
 assert.equal(body.earnings.reduce((sum,e)=>sum+e.grossAmount,0),980);assert.equal(body.earnings.flatMap(e=>e.daily).reduce((sum,e)=>sum+e.amount,0),980);
 assert.equal(body.incentives.amount,180);assert.equal(body.incentives.campaigns[0].workDays,1);assert.equal(JSON.stringify(body).includes('PRIVATE'),false);
 const currentIndiaDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const expectedTo=[to,currentIndiaDate].sort()[0];
 const query=db.calls.find(q=>q.table==='workforce_incentive_campaigns');assert.ok(operation(query,'eq','company_id','company'));assert.ok(operation(query,'gte','effective_to',from));assert.ok(operation(query,'lte','effective_from',expectedTo));
 assert.equal(db.calls.some(q=>['payment_requests','workforce_payroll_items'].includes(q.table)),false);
});
test('incentive lookup failure cannot silently return a partial estimate',async()=>{
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:[],error:q.table==='workforce_incentive_campaigns'?{message:'PRIVATE DB DETAIL'}:null}));
 const response=await earningsRoute(db)(request()),body=await response.json();
 assert.equal(response.status,400);assert.match(body.error,/incentive estimate could not be verified/);assert.equal(JSON.stringify(body).includes('PRIVATE'),false);assert.equal('summary' in body,false);assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('legacy incentive designation context uses exact canonical source and company, not raw legacy identity',async()=>{
 const db=database(q=>({data:q.table==='workforce'?{id:'person',designation_id:'DA'}:[],error:null}));
 const response=await earningsRoute(db,async()=>({...account,profileType:'contractor',id:'legacy'}))(request());assert.equal(response.status,200);
 const query=db.calls.find(q=>q.table==='workforce'&&operation(q,'select','id,designation_id,location_id,source_profile_id,source_profile_type'));
 for(const [method,...args] of [['eq','company_id','company'],['eq','source_profile_type','contractor'],['eq','source_profile_id','legacy'],['is','deleted_at',null],['neq','migration_state','reclassified']])assert.ok(operation(query,method,...args));
});
test('client guard contract: keyed accounts, latest response only, no silent imported-pay fallback',()=>{
 const payments=readFileSync(new URL('../components/connect-workforce-payments.tsx',import.meta.url),'utf8');
 const monthly=readFileSync(new URL('../components/connect-my-earnings.tsx',import.meta.url),'utf8');
 for(const source of [payments,monthly]){
  assert.match(source,/key=\{`\$\{/);assert.match(source,/version!==generation.current/);assert.match(source,/generation.current\+\+/);assert.match(source,/set(?:Data|Calculated)\(null\)/);
 }
 assert.match(payments,/paymentRead<EarningsData>/);
 assert.match(readFileSync(new URL('./payment-read.ts',import.meta.url),'utf8'),/if \(!response.ok\) throw new Error/);
 assert.match(payments,/tab==='earnings'&&earningsAllowed/);
 assert.match(payments,/result.month!==earningsMonth/);assert.match(payments,/reconcileOwnProduction\(result.earnings,result.summary\)/);
 assert.match(monthly,/data\?\.month===month/);
 assert.match(payments,/ConnectPayAdjustments ledger=\{calculated.adjustments\}/);
});

function renderLedger(value){
 const source=readFileSync(new URL('../components/connect-pay-adjustments.tsx',import.meta.url),'utf8');
 const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 const module={exports:{}},require=createRequire(import.meta.url);
 new Function('require','exports',output)(name=>name.endsWith('.module.css')?new Proxy({},{get:(_target,key)=>String(key)}):require(name),module.exports);
 return renderToStaticMarkup(createElement(module.exports.ConnectPayAdjustments,{ledger:value}));
}
test('associate component renders original/posting dates and distinguishes payroll from paid',()=>{
 const html=renderLedger(ledger([row({status:'posted',payroll_run_id:'run'})],[mileage({work_date:'2026-08-31'})]));
 for(const text of ['Travel reimbursement','31 Aug 2026','12 Sept 2026','40 km','In payroll'])assert.ok(html.includes(text),text);
 for(const repeatedHelp of ['Check your statement for payment progress','not your unpaid balance'])assert.ok(!html.includes(repeatedHelp),repeatedHelp);
 assert.equal(html.includes('SECRET'),false);
});
test('component distinguishes unlinked identity, genuine empty result and pending claim',()=>{
 assert.match(renderLedger({available:false,entries:[],summary:{}}),/Ask Workforce to link this profile/);
 assert.match(renderLedger(ledger([])),/No adjustments this month/);
 const pending=renderLedger(ledger([row({status:'pending',reviewed_at:null})]));
 assert.match(pending,/Awaiting review/);assert.doesNotMatch(pending,/Not included in the payment estimate/);
});
test('component limits initial rows to one page with accessible controls',()=>{
 const html=renderLedger(ledger(Array.from({length:26},(_,id)=>row({id:String(id)}))));
 assert.equal((html.match(/<li>/g)||[]).length,25);assert.match(html,/Adjustment pages/);assert.match(html,/1 \/ 2/);
});


test('earnings combines road kilometres with delivery pay exactly once on the same day',async()=>{
 const components=[
  {component_code:'DELIVERY',component_type:'production',is_active:true,payment_fields:{code:'DELIVERY',label:'Delivery',field_type:'production',calculation_type:'count_x_rate',calculation_source:'total_delivery'}},
  {component_code:'KM_RUN',component_type:'production',is_active:true,payment_fields:{code:'KM_RUN',label:'Fuel',field_type:'production',calculation_type:'count_x_rate',calculation_source:'total_delivery'}}
 ];
 const mapping={id:'A',provider_member_id:'A',provider_id:'provider',station_id:'station',workforce_id:'person',payment_method_id:'method',payment_values:{DELIVERY:10,KM_RUN:3},effective_from:from,effective_to:to,status:'active',providers:{name:'Provider'},payment_methods:{id:'method',name:'Delivery and fuel',payment_method_components:components}};
 const shipment={id:'source',provider_employee_id:'A',work_date:from,station_code:'TEST',client:'Provider',total_delivery:8,total_activity:8};
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='field_executive_provider_mappings'?[mapping]:q.table==='workforce_payout_shipment_facts'?[shipment]:q.table==='stations'?[{id:'station',station_code:'TEST'}]:[],error:null}));
 const routeContext={enabledFrom:from,manual:[],rateOverrides:[],rows:[{id:'route',workforce_id:'person',station_id:'station',mapping_id:'A',work_date:from,status:'ready',reason:null,distance_km:41.7039,departure_km:19.7952,delivery_km:1.9004,return_km:20.0083,calculated_at:'2026-09-02T00:00:00Z'}]};
 const response=await earningsRoute(db,async()=>account,all=>all[0],routeContext)(request()),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));
 assert.equal(body.earnings[0].daily.length,1);
 assert.equal(body.earnings[0].daily[0].baseAmount,205.11);
 assert.equal(body.summary.baseAmount,205.11);
 assert.equal(body.routeFuel[0].km,41.7039);
 assert.equal(body.routeFuel[0].amount,125.11);
 assert.equal(body.earnings[0].daily[0].production.length,2);
 assert.doesNotThrow(()=>reconcileOwnProduction(body.earnings,body.summary));
});

test('earnings uses the selected payroll month and includes only own recovery once',async()=>{
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='workforce_adjustments'?[row()]:[],error:null}));
 const due={recovery_key:'2026-08|shipment|workforce:person',month:'2026-08',case_key:'shipment',report:'nl',worker_id:'person',amount:50,deduction_month:'2026-09',label:'Shipment recovery',cap_percent:50};
 db.rpc=async(name,args,options)=>{assert.deepEqual(options,{get:true});assert.equal(name,'nl_loss_recovery_due');assert.deepEqual(args,{p_company:'company',p_salary_month:'2026-09',p_target:'workforce'});return{data:[due,due,{...due,worker_id:'other',recovery_key:'other'}],error:null}};
 const response=await earningsRoute(db)(request()),body=await response.json();assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.summary.lossRecoveryAmount,50);assert.equal(body.summary.deductionAmount,50);assert.equal(body.summary.netAmount,150);
 db.rpc=async()=>({data:null,error:{message:'PRIVATE DATABASE ERROR'}});
 const failed=await earningsRoute(db)(request());assert.equal(failed.status,400);assert.doesNotMatch(JSON.stringify(await failed.json()),/PRIVATE DATABASE/);
});

test('earnings includes the canonical advance once for both own account and authorised preview',async()=>{
 for(const readOnlyPreview of [false,true]){
 const db=database(q=>({data:q.table==='workforce'?{id:'person'}:q.table==='workforce_adjustments'?[row()]:[],error:null}));
 let calls=0;
 const loadAdvance=async(...args)=>{
  calls++;
  assert.deepEqual(args,['company','person','2026-09']);
  return 60;
 };
 const req=new Request(request(),{headers:{cookie:'session=original-actor'}});
 const response=await earningsRoute(db,async()=>({...account,readOnlyPreview}),undefined,undefined,loadAdvance)(req),body=await response.json();
 assert.equal(response.status,200);assert.equal(calls,1);assert.equal(body.summary.advanceRecoveryAmount,60);
 assert.equal(body.summary.deductionAmount,60);assert.equal(body.summary.netAmount,140);
 }
});

test('earnings fails closed when the verified deduction lookup is unavailable',async()=>{
  const db=database(q=>({data:q.table==='workforce'?{id:'person'}:[],error:null}));
  const response=await earningsRoute(db,undefined,undefined,undefined,async()=>{throw Error('Your advance deductions could not be verified. Please retry.');})(request());
  assert.equal(response.status,400);assert.equal('summary' in await response.json(),false);
});

test('unauthorised preview cannot reach the internal deduction service',async()=>{
 const db=database(()=>assert.fail('must not query'));
 const response=await earningsRoute(db,async()=>{throw Error('Preview not authorised');},undefined,undefined,async()=>assert.fail('must not call service'))(request());
 assert.equal(response.status,400); assert.equal(db.calls.length,0);
});

test('legacy profile preview requests deductions for its resolved Workforce ID, never the actor or legacy ID',async()=>{
 const legacy={...account,id:'legacy',profileType:'field_executive',readOnlyPreview:true};
 const db=database(q=>({data:q.table==='workforce'?{id:'canonical',source_profile_id:'legacy',source_profile_type:'field_executive'}:[],error:null}));
 let calls=0;
 const response=await earningsRoute(db,async()=>legacy,undefined,undefined,async(...args)=>{
  calls++;assert.deepEqual(args,['company','canonical','2026-09']);return 0;
 })(new Request('https://one.example/api/connect/earnings?accountId=legacy&profileType=field_executive&month=2026-09'));
 assert.equal(response.status,200,JSON.stringify(await response.json()));assert.equal(calls,1);
});

test('assigned attendance bonus reconciles once on the worker and mapping, without changing base pay',async()=>{
 const mapping={id:'A',provider_member_id:'A',provider_id:'provider',station_id:'station',providers:{name:'Provider'},payment_methods:{name:'Fixed daily'}};
 const source={id:'source',provider_employee_id:'A',work_date:from,station_code:'TEST',client:'Provider',total_delivery:17,total_activity:17,c_return:0,mfn:0,mfn_return:0};
 const bonus={id:'bonus',mapping_id:'A',workforce_id:'person',station_id:'station',station_code:'TEST',starts_on:from,ends_on:null,enrolled_on:from,method:'PER_PACKET',payment_values:{DELIVERY:17},rules:{bonus:100,cutoff:'08:00',maxAbsent:31,maxLate:0,minimumDays:1,attendancePct:0,reward:'delivery'}};
 const tables={workforce:{id:'person',designation_id:'DA'},field_executive_provider_mappings:[mapping],workforce_payout_shipment_facts:[source],stations:[{id:'station',station_code:'TEST'}],workforce_payout_attendance_facts:[{id:'p',workforce_id:'person',location_id:'station',punch_date:from,in_time:from+'T02:30:00Z'}],da_bonus_active:[bonus,{...bonus,mapping_id:'another'}]};
 const db=database(q=>({data:tables[q.table]??[],error:null}));
 const response=await earningsRoute(db,async()=>account,all=>all[0])(request()),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));
 const query=db.calls.find(q=>q.table==='da_bonus_active');
 assert.ok(operation(query,'eq','company_id','company'));assert.ok(operation(query,'eq','workforce_id','person'));
 assert.equal(body.attendanceBonuses.length,1);assert.equal(body.summary.incentiveAmount,17);
 assert.equal(body.earnings[0].daily[0].incentiveAmount,17);
 assert.equal(body.summary.grossAmount,body.summary.baseAmount+17);
 reconcileOwnProduction(body.earnings,body.summary);
});

test('prelaunch month shows only own mapped punches with no bonus posted',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-09-24T14:00:00Z')});
 const mapping={id:'A',provider_member_id:'A',provider_id:'provider',station_id:'station',effective_from:from,providers:{name:'Provider'},payment_methods:{name:'Per packet'}};
 const bonus={id:'bonus',mapping_id:'A',workforce_id:'person',station_id:'station',station_code:'TEST',starts_on:'2026-10-01',ends_on:null,enrolled_on:from,method:'PER_PACKET',payment_values:{DELIVERY:17},rules:{bonus:100,cutoff:'08:00',maxAbsent:4,maxLate:4,minimumDays:26,attendancePct:85,reward:'delivery'}};
 const punch={id:'p',workforce_id:'person',location_id:'station',punch_date:from,in_time:from+'T02:30:00Z',out_time:from+'T12:30:00Z'};
 const tables={workforce:{id:'person',designation_id:'DA'},field_executive_provider_mappings:[mapping],stations:[{id:'station',station_code:'TEST'}],workforce_payout_attendance_facts:[punch,{...punch,id:'other',workforce_id:'other',in_time:from+'T01:00:00Z',out_time:from+'T14:00:00Z'}],da_bonus_active:[bonus]};
 const db=database(q=>({data:tables[q.table]??[],error:null}));
 const response=await earningsRoute(db,async()=>account,all=>all[0])(request()),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));
 assert.equal(body.summary.incentiveAmount,0);
 assert.equal(body.attendanceBonuses.length,0);
 const [next]=body.upcomingBonuses;
 assert.equal(next.activity.length,24);assert.equal(next.activity[0].punch,'08:00');assert.equal(next.activity[0].punchOut,'18:00');
 assert.equal(next.plan.start,'2026-10-01');assert.equal(next.plan.required,27);
});
