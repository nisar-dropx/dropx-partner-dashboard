const assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs');
let auth,records,rpcCalls,access,error;
const id='00000000-0000-0000-0000-000000000001';
const admin={from(){const q={select(){return q},eq(){return q},in(){return Promise.resolve({data:records,error:null})}};return q},async rpc(name,args){rpcCalls.push({name,args});return {data:[{status:'reviewed'}],error}}};
const m={exports:{}};const code=ts.transpileModule(fs.readFileSync('src/app/api/payments/adhoc-review/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('require','module','exports',code)(name=>name.endsWith('/authorization')?{getAuthorization:async()=>auth}:name.endsWith('/company-scope')?{requireCompanyId:()=> 'company'}:name.endsWith('/adhoc-review-access')?{adhocFinanceReviewAccess:async()=>access}:{supabaseAdmin:admin},m,m.exports);
const body=()=>({action:'preview',items:[{id,updated_at:'2026-12-01T00:00:00Z',effect:'none',reason:'Finance confirmed separate DA'}]});
const post=(b=body(),origin='https://fin.example')=>m.exports.POST(new Request('https://fin.example/api/review',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(b)}));
function reset(){auth={userId:'actor',locationScopeIds:['station','xpt'],hasAllLocationAccess:false};access={allowed:true,all:false,stations:['station','xpt']};records=[{id,location_id:'station',delivery_payout_station_ids:['station','xpt']}];rpcCalls=[];error=null;}
(async()=>{reset();assert.equal((await post()).status,200);assert.equal(rpcCalls[0].args.p_actor,'actor');assert.equal(rpcCalls[0].args.p_apply,false);
for(const mutate of [()=>auth=null,()=>access.allowed=false,()=>auth.locationScopeIds=['station'],()=>access.stations=['station'],()=>records=[]]){reset();mutate();assert.ok([401,403].includes((await post()).status));assert.equal(rpcCalls.length,0);}
reset();assert.equal((await post(body(),'https://evil.example')).status,403);
for(const b of [{...body(),action:'apply'},{...body(),items:[]},{...body(),items:[...body().items,...body().items]},{...body(),items:[{...body().items[0],effect:'typo'}]}]){reset();assert.equal((await post(b)).status,400);assert.equal(rpcCalls.length,0);}
reset();assert.equal((await post({...body(),action:'apply',confirmed:true})).status,200);assert.equal(rpcCalls[0].args.p_apply,true);
reset();error={message:'Payment Processing is active'};assert.equal((await post()).status,409);
console.log('PASS Finance API role gate, full linked-station scope, origin, validation, preview/apply and lock errors.');})().catch(e=>{console.error(e);process.exitCode=1});
