import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const ts=require('typescript');
function compile(path,mocks={}) {
 const source=fs.readFileSync(new URL(path,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const module={exports:{}};new Function('require','module','exports',js)(id=>id in mocks?mocks[id]:require(id),module,module.exports);return module.exports;
}
const policy=compile('./payment-processing-policy.ts');
const balance=compile('./payment-bank-balance.ts');
const scope={userId:'user',companyId:'company',effectiveRoleIds:['processor'],locationScopeIds:['station'],hasAllLocationAccess:false};
function setup(rows) {
 let commits=0,reads=0;
 const admin={from(table){let ids=[];const q={select(){return q},eq(){return q},in(_,v){ids=v;return q},order(){return q},maybeSingle:async()=>({data:{id:'bank',bank_code:'FEDERAL_BANK',is_active:true,account_no:'debit'}}),then(resolve){reads++;return Promise.resolve({data:rows.filter(x=>ids.includes(x.id)).slice(0,1000)}).then(resolve)}};return q},async rpc(){commits++;return{data:{prepared:rows.length}}}};
 const authorization={getAuthorization:async()=>scope,hasPermission:()=>true,isCompanyOwner:()=>false};
 const route=compile('../app/api/payments/process/download/route.ts',{
  '@/lib/authorization':authorization,'@/lib/payment-processing-authorization':{getPaymentProcessingAuthorization:async()=>scope},
  '@/lib/payment-processing-policy':policy,'@/lib/payment-bank-balance':balance,'@/lib/company-scope':{requireCompanyId:()=>scope.companyId},'@/lib/supabase-admin':{supabaseAdmin:admin}
 });
 return {route,commits:()=>commits,reads:()=>reads};
}
function row(id,status='approved'){return{id,request_no:id,location_id:'station',location_code:'STN',amount:100,bank_paid_amount:null,status,approval_status:'APPROVED',payment_mode:'account_transfer',bank_account_no:'123456789',ifsc:'FDRL0001234',account_holder_name:'Test',payment_process_role_ids:['processor']}}
function request(ids){const form=new FormData();for(const[k,v]of Object.entries({request_ids:ids.join(','),bank_id:'bank',file_type:'fedone',value_date:'2026-12-01'}))form.set(k,v);return new Request('https://fin.dropxlogistics.com/api/payments/process/download',{method:'POST',body:form})}
test('mixed approved and awaiting-approval selection never partially exports',async()=>{const x=setup([row('a'),row('b','pending')]);const response=await x.route.POST(request(['a','b']));assert.equal(response.status,409);assert.equal(x.commits(),0);assert.match((await response.json()).error,/No bank file/)});
test('approved selection produces a bank file with only unpaid balance',async()=>{const x=setup([{...row('a'),bank_paid_amount:40}]);const response=await x.route.POST(request(['a']));assert.equal(response.status,200);assert.equal(x.commits(),1);const XLSX=require('xlsx');const book=XLSX.read(Buffer.from(await response.arrayBuffer()));assert.equal(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])[0]['Transaction Amount'],60)});
test('paid, foreign location and wrong processor selections do not export',async()=>{for(const item of [{...row('a','processed'),approval_status:'PROCESSED'},{...row('a'),location_id:'foreign'},{...row('a'),payment_process_role_ids:['other']}]){const x=setup([item]);assert.equal((await x.route.POST(request(['a']))).status,409);assert.equal(x.commits(),0)}});
test('bank file batches reads so selections beyond 1000 rows remain complete',async()=>{const rows=Array.from({length:1001},(_,i)=>row('r'+i));const x=setup(rows);assert.equal((await x.route.POST(request(rows.map(x=>x.id)))).status,200);assert.equal(x.commits(),1);assert.equal(x.reads(),11)});
test('server cookie storage survives Finance OAuth and ignores a foreign Ops session cookie',()=>{
 process.env.NEXT_PUBLIC_SUPABASE_URL='https://test.supabase.co';process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY='test';
 const jar=new Map([['dropx-ops-auth-v3','foreign']]);let host='fin.dropxlogistics.com';
 const scopeModule=compile('./auth-cookie-scope.ts');
 const server=compile('./supabase-server.ts',{'./auth-cookie-scope':scopeModule,'next/headers':{headers:()=>new Headers({host}),cookies:()=>({get:k=>jar.has(k)?{value:jar.get(k)}:undefined,set:(k,v)=>jar.set(k,v)})},'@supabase/supabase-js':{createClient:(_u,_k,options)=>options},'./timeout-fetch':{timeoutFetch:()=>fetch}});
 const start=server.createServerSupabaseClient();assert.equal(start.auth.storageKey,undefined);start.auth.storage.setItem('sb-test-auth-token-code-verifier','finance-verifier');
 host='dashboard.dropxlogistics.com';const dash=server.createServerSupabaseClient();dash.auth.storage.setItem('sb-test-auth-token-code-verifier','dashboard-verifier');
 host='fin.dropxlogistics.com';assert.equal(server.createServerSupabaseClient().auth.storage.getItem('sb-test-auth-token-code-verifier'),'finance-verifier');
});
