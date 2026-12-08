import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import ts from 'typescript';
function load({auth={companyId:'c',userId:'u',hasAllLocationAccess:true,locationScopeIds:[]},permission=true,access={allowed:true,all:true,stations:[]},affected=['s'],fingerprint='a'.repeat(32)}={}){
 const calls=[];const mocks={'@/lib/authorization':{getAuthorization:async()=>auth,hasPermission:()=>permission},'@/lib/company-scope':{requireCompanyId:()=>auth.companyId},'@/lib/supabase-admin':{supabaseAdmin:{rpc:async(name,args)=>{calls.push([name,args]);return name==='driver_absence_exception_snapshot'?{data:{affected_station_ids:affected,fingerprint}}:{data:{saved:true}};}}},'@/lib/finance/adhoc-review-access':{adhocFinanceReviewAccess:async()=>access},'@/lib/finance/driver-exceptions-data':{loadDriverExceptions:async()=>[]}};
 const pure={exports:{}};new Function('exports',ts.transpileModule(readFileSync(new URL('../../../../lib/finance/driver-exceptions.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(pure.exports);mocks['@/lib/finance/driver-exceptions']=pure.exports;
 const m={exports:{}};new Function('require','exports',ts.transpileModule(readFileSync(new URL('./route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(n=>mocks[n],m.exports);return {...m.exports,calls};
}
const body={id:'00000000-0000-0000-0000-000000000001',fingerprint:'a'.repeat(32),decision:'revoke',reason:'Confirmed wrong selected person',confirmed_by:'Station manager',action:'preview'};
const request=(data=body,origin='https://fin.dropxlogistics.com')=>new Request('https://fin.dropxlogistics.com/api/payments/absence-exceptions',{method:'POST',headers:{origin},body:JSON.stringify(data)});
test('Read requires login and report access; writes require same origin and explicit finance access',async()=>{
 assert.equal((await load({auth:null}).GET()).status,401);assert.equal((await load({permission:false}).GET()).status,403);
 for(const [config,req,status] of [[{},request(body,'https://evil.test'),403],[{access:{allowed:false}},request(),403],[{permission:false},request(),403],[{},request({...body,confirmed_by:''}),400],[{},request({...body,action:'apply'}),400]]){const r=load(config);assert.equal((await r.POST(req)).status,status);assert.equal(r.calls.length,0);}
});
test('Cross-location mutation denied before writer; preview and apply carry actor, company, stale token and explicit apply',async()=>{
 const limited=load({auth:{companyId:'c',userId:'u',hasAllLocationAccess:false,locationScopeIds:['q']}});assert.equal((await limited.POST(request())).status,403);assert.equal(limited.calls.length,1);
 const r=load();assert.equal((await r.POST(request())).status,200);assert.equal(r.calls[1][1].p_apply,false);assert.equal(r.calls[1][1].p_company,'c');assert.equal(r.calls[1][1].p_actor,'u');assert.equal(r.calls[1][1].p_fingerprint,body.fingerprint);
 assert.equal((await r.POST(request({...body,action:'apply',confirmed:true}))).status,200);assert.equal(r.calls.at(-1)[1].p_apply,true);
});
