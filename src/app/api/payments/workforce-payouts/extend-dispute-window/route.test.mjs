import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {payoutDisputeHours} from '../../../../../lib/payout-dispute-window.ts';
const pub='00000000-0000-4000-8000-000000000001',op='00000000-0000-4000-8000-000000000002';
const input={publicationIds:[pub],operationId:op,hours:24,reason:'Give associate more time',confirmed:true};
function endpoint(options={}) {
 const writes=[];
 const deps={
  '@/lib/access-surface':{currentAdminAccessSurface:()=>options.surface??'dashboard'},
  '@/lib/authorization':{getAuthorization:async()=>options.signedOut?null:{userId:'actor',readOnly:options.readOnly,locationScopeIds:['station'],hasAllLocationAccess:options.allLocations},hasPermission:(_auth,page)=>!options.denied?.includes(page),isCompanyOwner:()=>false},
  '@/lib/company-scope':{requireCompanyId:()=> 'company'},
  '@/lib/supabase-admin':{supabaseAdmin:{rpc:async(name,args)=>{writes.push({name,args});return {data:{extended:1,earliestDeadline:'2026-12-08T10:00:00Z'},error:options.conflict?{message:'A selected payout has a newer publication'}:null};}}},
  '@/lib/payout-dispute-window':{payoutDisputeHours}
 };
 const module={exports:{}};
 new Function('require','exports',ts.transpileModule(readFileSync(new URL('./route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{assert.ok(name in deps,name);return deps[name]},module.exports);
 return {writes,post:(body=input,origin='https://dashboard.dropxlogistics.com')=>module.exports.POST(new Request('https://dashboard.dropxlogistics.com/api/payments/workforce-payouts/extend-dispute-window',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)}))};
}
test('extension binds the authenticated tenant, actor, location scope and idempotency key',async()=>{
 const api=endpoint();assert.equal((await api.post()).status,200);
 assert.deepEqual(api.writes[0],{name:'workforce_extend_payout_dispute_window',args:{p_company:'company',p_actor:'actor',p_operation:op,p_publications:[pub],p_hours:24,p_reason:input.reason,p_locations:['station']}});
});
test('origin, login, readonly and publishing permission checks reject before mutation',async()=>{
 for(const [options,origin,status] of [[{},'https://foreign.example',403],[{signedOut:true},undefined,401],[{readOnly:true},undefined,403],[{denied:['workforce_payouts']},undefined,403],[{denied:['payment_process']},undefined,403],[{surface:'ops',denied:['ops_workforce_payouts']},undefined,403]]) {
  const api=endpoint(options);assert.equal((await api.post(input,origin)).status,status);assert.equal(api.writes.length,0);
 }
});
test('invalid hours, duplicate or empty selections and missing confirmation/reason cannot write',async()=>{
 for(const body of [{...input,hours:0},{...input,hours:721},{...input,hours:1.5},{...input,publicationIds:[]},{...input,publicationIds:[pub,pub]},{...input,publicationIds:['bad']},{...input,confirmed:false},{...input,reason:' '},{...input,operationId:'bad'}]) {
  const api=endpoint();assert.equal((await api.post(body)).status,400);assert.equal(api.writes.length,0);
 }
});
test('stale publications surface a conflict and all-location permission is server-derived',async()=>{
 const stale=endpoint({conflict:true});assert.equal((await stale.post()).status,409);
 const all=endpoint({allLocations:true});assert.equal((await all.post()).status,200);assert.equal(all.writes[0].args.p_locations,null);
});
