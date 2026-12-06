import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source=fs.readFileSync(new URL('./route.ts',import.meta.url),'utf8');
const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const batch='00000000-0000-4000-8000-000000000001';
function fixture(options={}) {
 const calls=[];
 const auth={userId:'actor',hasAllLocationAccess:false,locationScopeIds:['station'],...options.auth};
 const mocks={
  '@/lib/access-surface':{currentAdminAccessSurface:()=> 'ops'},
  '@/lib/authorization':{getAuthorization:async()=>options.signedOut?null:auth,hasPermission:(_,code,action)=>{assert.equal(code,'ops_workforce_payouts');return options.deny!==action;},isCompanyOwner:()=>false},
  '@/lib/company-scope':{requireCompanyId:()=> 'company'},
  '@/lib/supabase-admin':{supabaseAdmin:{rpc:async(name,args)=>{calls.push({name,args});return {data:name==='workforce_payout_upload_history'?{rows:Array.from({length:51},(_,i)=>({id:i})),states:['recorded']}:{changedRecords:2},error:options.rpcError};}}},
  '@/lib/workforce-payout-import':{isValidWorkforcePayoutDate:value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value).toISOString().slice(0,10)===value},
  '@/lib/workforce-payout-publication-refresh':{refreshWorkforcePayoutPublicationJobs:async()=>{if(options.refreshFails)throw new Error('Refresh timeout');return {warnings:[],remainingUnfinished:options.pending?1:0};}}
 };
 const mod={exports:{}};new Function('require','module','exports',output)(id=>mocks[id],mod,mod.exports);
 return {calls,get:(query='from=2026-11-01&to=2026-11-30')=>mod.exports.GET(new Request('https://ops.example/api/history?'+query)),
 post:(body={batchId:batch,reason:'Incorrect attendance'},origin='https://ops.example')=>mod.exports.POST(new Request('https://ops.example/api/history',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}))};
}
test('history is paginated, no-store and server-scoped',async()=>{
 const f=fixture(),response=await f.get(),body=await response.json();
 assert.equal(response.status,200);assert.equal(body.rows.length,50);assert.equal(body.hasMore,true);assert.deepEqual(body.states,['recorded']);
 assert.match(response.headers.get('cache-control'),/no-store/);assert.deepEqual(f.calls[0].args.p_allowed_locations,['station']);assert.equal(f.calls[0].args.p_company,'company');
});
test('history rejects signout, denied view and invalid selectors before database reads',async()=>{
 assert.equal((await fixture({signedOut:true}).get()).status,401);assert.equal((await fixture({deny:'view'}).get()).status,403);
 for(const query of ['from=no&to=no','from=2026-12-01&to=2026-11-01','from=2026-11-01&to=2026-11-30&offset=-1','from=2026-11-01&to=2026-11-30&batch=bad','from=2026-11-01&to=2026-11-30&state=bad']) {
  const f=fixture();assert.equal((await f.get(query)).status,400);assert.equal(f.calls.length,0);
 }
});
test('revoke rejects read-only, preview, missing edit, signout, cross-origin and malformed requests',async()=>{
 for(const options of [{auth:{readOnly:true}},{auth:{isPreview:true}},{deny:'edit'},{signedOut:true}]) {
  const f=fixture(options);assert.ok([401,403].includes((await f.post()).status));assert.equal(f.calls.length,0);
 }
 const f=fixture();assert.equal((await f.post(undefined,'https://foreign.example')).status,403);
 for(const body of [{batchId:batch,reason:'x'},{batchId:'bad',reason:'valid'},null])assert.equal((await f.post(body)).status,400);
 assert.equal(f.calls.length,0);
});
test('revoke ignores client actor/company/scope and preserves committed status on refresh failure',async()=>{
 for(const options of [{},{refreshFails:true},{pending:true}]) {
  const f=fixture(options);const response=await f.post({batchId:batch,reason:'Incorrect upload',p_actor:'other',p_company:'other',p_allowed_locations:null});
  const body=await response.json();assert.equal(response.status,200);assert.equal(body.changedRecords,2);
  assert.equal(f.calls[0].args.p_actor,'actor');assert.equal(f.calls[0].args.p_company,'company');assert.deepEqual(f.calls[0].args.p_allowed_locations,['station']);
  if(options.refreshFails||options.pending)assert.match(body.warning,/refresh/i);
 }
});
test('database conflicts give actionable errors without claiming success',async()=>{
 for(const [code,message,expected] of [['P0001','Later changes need correction','Later changes'],['23505','secret internal data','later input'],['57014','timeout','being updated'],['XX000','internal table name','Nothing was changed']]) {
  const f=fixture({rpcError:{code,message}});const response=await f.post();assert.equal(response.status,409);const body=await response.json();assert.match(body.error,new RegExp(expected,'i'));assert.equal(body.message,undefined);
 }
});
