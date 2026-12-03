import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const compiled=ts.transpileModule(readFileSync(new URL('./route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const id='00000000-0000-4000-8000-000000000010';
function api(options={}){
 const calls=[];const auth={companyId:'trusted-company',userId:'trusted-actor',locationScopeIds:['station'],hasAllLocationAccess:false,...options.auth};
 const mod={exports:{}};
 const modules={
  '@/lib/authorization':{getAuthorization:async()=>options.signedOut?null:auth,hasPermission:()=>!options.denied},
  '@/lib/supabase-admin':{supabaseAdmin:{rpc:async(name,args)=>{calls.push({name,args});return options.fail?{error:{message:'Schedule changed'}}:{data:{updated:1},error:null};}}},
  '@/lib/ops-pulse/loss-payroll-refresh':{refreshLossPayroll:async()=>({status:'synced'})},
  '@/lib/workforce-payout-publication-refresh':{refreshWorkforcePayoutPublicationJobs:async()=>({failed:0,remainingUnfinished:0})},
  'next/cache':{revalidatePath(){}}
 };
 new Function('require','exports',compiled)(key=>modules[key],mod.exports);
 return {calls,send:async(body={month:'2026-12',rows:[{id,expected_month:'2027-01-01'}]},origin='https://dashboard.dropxlogistics.com')=>mod.exports.POST(new Request('https://dashboard.dropxlogistics.com/api/payments/advance-register/schedule',{method:'POST',headers:{'Content-Type':'application/json',origin},body:JSON.stringify(body)}))};
}
test('scheduling derives company, actor and scope from the session',async()=>{
 const a=api();const res=await a.send({companyId:'forged',userId:'forged',month:'2026-12',rows:[{id,expected_month:'2027-01-01',amount:999999}]});
 assert.equal(res.status,200);assert.deepEqual(a.calls,[{name:'schedule_paid_advance_recovery_month',args:{p_company:'trusted-company',p_actor:'trusted-actor',p_month:'2026-12-01',p_rows:[{id,expected_month:'2027-01-01',expected_state:''}],p_reallocate:false,p_locations:['station']}}]);
});
test('viewers, preview sessions, signed-out users and foreign origins cannot schedule',async()=>{
 for(const options of [{signedOut:true},{denied:true},{auth:{readOnly:true}},{auth:{isPreview:true}}]){const a=api(options);assert.ok((await a.send()).status>=400);assert.equal(a.calls.length,0);}
 const a=api();assert.equal((await a.send(undefined,'https://other.example')).status,403);assert.equal(a.calls.length,0);
});
test('invalid months, duplicate selections and stale saves are visible failures',async()=>{
 for(const body of [{month:'2026-13',rows:[{id}]},{month:'2026-12',rows:[]},{month:'2026-12',rows:[{id,expected_month:'2027-01-01'},{id,expected_month:'2027-01-01'}]}]){const a=api();assert.equal((await a.send(body)).status,400);assert.equal(a.calls.length,0);}
 const a=api({fail:true});const res=await a.send();assert.equal(res.status,400);assert.match((await res.json()).error,/Schedule changed/);
});

test('reallocation requires explicit confirmation and passes the observed ledger version',async()=>{
 const a=api();const result=await a.send({month:'2026-11',confirmedReallocation:true,rows:[{id,expected_month:'2026-12-01',expected_state:'observed-ledger'}]});
 assert.equal(result.status,200);assert.equal(a.calls[0].args.p_reallocate,true);assert.equal(a.calls[0].args.p_rows[0].expected_state,'observed-ledger');
});
