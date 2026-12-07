const assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs');
let auth,records,rpcCalls,scope,error;
const id='00000000-0000-0000-0000-000000000001';
const admin={from(){const q={select(){return q},eq(){return q},in(){return Promise.resolve({data:records,error:null})}};return q},async rpc(name,args){rpcCalls.push({name,args});return {data:[{status:'corrected'}],error}}};
const m={exports:{}};const code=ts.transpileModule(fs.readFileSync('src/app/api/ops-pulse/reports/adhoc-reconciliation/correct/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('require','module','exports',code)(name=>name.endsWith('/authorization')?{getAuthorization:async()=>auth,hasPermission:(a,p,action)=>Boolean(a.permissions[p])}:name.endsWith('/company-scope')?{requireCompanyId:()=> 'company'}:name.endsWith('/cod')?{loadCodLocations:async()=>({locations:scope})}:name.endsWith('/report-scope')?{resolveReportScope:locations=>({workspace:'lm',locations})}:{supabaseAdmin:admin},m,m.exports);
const body=()=>({confirmed:true,reason:'Station confirmed a separate DA',requests:[{id,updated_at:'2026-12-01T00:00:00Z'}]});
const post=(b=body(),origin='https://ops.example')=>m.exports.POST(new Request('https://ops.example/api/correct',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(b)}));
function reset(){auth={userId:'actor',permissions:{ops_reports:true,ops_workforce_payouts:true},locationScopeIds:['station'],hasAllLocationAccess:false};scope=[{id:'station'},{id:'xpt'}];records=[{id,location_id:'station',delivery_payout_station_ids:['station','xpt']}];rpcCalls=[];error=null;}
(async()=>{reset();assert.equal((await post()).status,200);assert.equal(rpcCalls[0].args.p_actor,'actor');assert.equal(rpcCalls[0].args.p_company,'company');
for(const mutate of [()=>auth=null,()=>auth.permissions={},()=>auth.isPreview=true,()=>auth.readOnly=true,()=>scope=[{id:'station'}],()=>records=[]]){reset();mutate();assert.ok([401,403].includes((await post()).status));assert.equal(rpcCalls.length,0);}
reset();assert.equal((await post(body(),'https://evil.example')).status,403);assert.equal(rpcCalls.length,0);
for(const b of [{...body(),confirmed:false},{...body(),reason:'x'},{...body(),requests:[]},{...body(),requests:[...body().requests,...body().requests]},{...body(),requests:[{id:'bad',updated_at:'bad'}]}]){reset();assert.equal((await post(b)).status,400);assert.equal(rpcCalls.length,0);}
reset();error={message:'Payment Processing is active'};assert.equal((await post()).status,409);console.log('PASS correction API: permission, preview, origin, full linked-station scope, validation and locked-payroll failures.');})().catch(e=>{console.error(e);process.exitCode=1});
