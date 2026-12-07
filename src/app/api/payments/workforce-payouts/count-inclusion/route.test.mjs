import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {countInclusionSource} from '../../../../../lib/payout-count-inclusion.ts';
const worker='00000000-0000-4000-8000-000000000001',station='00000000-0000-4000-8000-000000000002';
const line={code:'DELIVERY',componentType:'production',rate:17,count:0,amount:0};
const day={date:'2026-11-07',lines:[],exclusion:{reason:'Already paid ad hoc',reference:'request',production:[{code:'DELIVERY',rate:17,count:75}]}};
const input={workerId:worker,stationId:station,date:day.date,code:'DELIVERY',rate:17,count:25,remark:'Include partial delivery',sourceKey:countInclusionSource(day,line)};
function endpoint(options={}) {
 let writes=[];
 const deps={
 '@/lib/access-surface':{currentAdminAccessSurface:()=> 'dashboard'},
 '@/lib/authorization':{getAuthorization:async()=>options.signedOut?null:{userId:'actor',locationScopeIds:[station]},hasPermission:()=>!options.denied,isCompanyOwner:()=>false},
 '@/lib/company-scope':{requireCompanyId:()=> 'company'},
 '@/lib/supabase-admin':{supabaseAdmin:{rpc:async(name,args)=>{writes.push({name,args});return {error:options.processing?{message:'Payment Processing is active'}:null};}}},
 '@/lib/workforce-payout-loader':{loadWorkforcePayoutRows:async()=>({rows:[{reviewSubjectId:worker,locationId:station,dailyBreakdown:[day],productionBreakdown:[line]}],error:null})},
 '@/lib/workforce-payout-dependency':{workforcePayoutDependencyHash:async()=>({hash:'version',error:null})},
 '@/lib/payout-count-inclusion':{countInclusionSource},
 '@/lib/workforce-payout-import':{isValidWorkforcePayoutDate:v=>/^\d{4}-\d{2}-\d{2}$/.test(v)}
 };
 const module={exports:{}};
 new Function('require','exports',ts.transpileModule(readFileSync(new URL('./route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{assert.ok(name in deps,name);return deps[name]},module.exports);
 return {writes,post:(body=input,origin='https://dashboard.dropxlogistics.com')=>module.exports.POST(new Request('https://dashboard.dropxlogistics.com/api/payments/workforce-payouts/count-inclusion',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)}))};
}
test('save derives maximum, tenant and actor from server and writes exact date/field scope',async()=>{
 const api=endpoint();assert.equal((await api.post()).status,200);assert.equal(api.writes.length,1);
 assert.equal(api.writes[0].args.p_maximum,75);assert.equal(api.writes[0].args.p_units,25);assert.equal(api.writes[0].args.p_actor,'actor');assert.equal(api.writes[0].args.p_company,'company');
});
test('authentication, permission, origin, station, count bounds and stale source are enforced before writes',async()=>{
 for(const [options,body,origin,status] of [[{signedOut:true},input,undefined,401],[{denied:true},input,undefined,403],[{},input,'https://foreign.example',403],[{},{...input,stationId:worker},undefined,403],[{},{...input,count:76},undefined,400],[{},{...input,count:-1},undefined,400],[{},{...input,sourceKey:'stale'},undefined,409],[{},{...input,remark:''},undefined,400]]) {
  const api=endpoint(options);assert.equal((await api.post(body,origin)).status,status);assert.equal(api.writes.length,0);
 }
});
test('processing-lock error is surfaced as conflict rather than success',async()=>{
 const api=endpoint({processing:true});const response=await api.post();assert.equal(response.status,409);assert.match((await response.json()).error,/Payment Processing/);
});
