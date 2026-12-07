import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {PGlite} from '@electric-sql/pglite';
const source=readFileSync(new URL('./actions.ts',import.meta.url),'utf8');
const document={status:'active',file_name:'licence.pdf',scope_type:'company',scope_id:null,additional_scope_ids:[]};
function fixture(options={}) {
 const calls=[],writes=[],flashes=[],archives=[];
 const mocks={
  'next/headers':{cookies:()=>({set:(_name,value)=>flashes.push(JSON.parse(value))})},
  'next/cache':{revalidatePath:()=>{}},
  'next/navigation':{redirect:()=>{throw Object.assign(Error('redirect'),{digest:'NEXT_REDIRECT'});}},
  '@/lib/authorization':{requirePagePermission:async(page,action)=>{assert.equal(page,'business_documents');assert.equal(action,'edit');if(options.denied)throw Error('Permission denied');return {companyId:'company',hasAllLocationAccess:!options.restricted,locationScopeIds:['station']};}},
  '@/lib/company-scope':{requireCompanyId:()=> 'company'},
  '@/lib/business-document-workspace':{documentMatchesWorkspace:async()=>options.allowed!==false},
  '@/lib/supabase-admin':{supabaseAdmin:{storage:{from:()=>({upload:async()=>({error:null})})},from(table){let writing=false;const query={
   select:()=>query,eq:(column,value)=>{calls.push({table,column,value});return query;},
   update:payload=>{writing=true;writes.push(payload);return query;},
   insert:async payload=>{archives.push(payload);return {error:null};},
   maybeSingle:async()=>({data:writing?(options.staleWrite?null:{id:'doc'}):options.missing?null:options.document??document,error:null}),
   single:async()=>({data:{id:'type',code:'TRADE',business_scope_mode:'company',requires_expiry:true,enable_scope_access:false},error:null})
  };return query;}}}
 };
 const module={exports:{}};
 new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{assert.ok(name in mocks,name);return mocks[name]},module.exports);
 return {...module.exports,calls,writes,flashes,archives};
}
function form(action='inactivate',status='active') {const f=new FormData();f.set('id','doc');f.set('activity_action',action);f.set('expected_status',status);return f;}
test('inactivation changes status only, retains files/dates and is scoped to the tenant and non-Trash record',async()=>{
 const api=fixture();await assert.rejects(api.setBusinessDocumentActivity(form()),/redirect/);
 assert.equal(api.writes.length,1);assert.equal(api.writes[0].status,'inactive');assert.deepEqual(Object.keys(api.writes[0]).sort(),['status','updated_at']);
 assert.ok(api.calls.some(c=>c.column==='company_id'&&c.value==='company'));assert.ok(api.calls.some(c=>c.column==='is_active'&&c.value===true));
 assert.match(api.flashes[0].notice,/inactivated/);
});
test('reactivation restores saved-file or pending status without changing expiry settings',async()=>{
 for(const file_name of ['licence.pdf',null]) {const api=fixture({document:{...document,status:'inactive',file_name}});await assert.rejects(api.setBusinessDocumentActivity(form('reactivate','inactive')),/redirect/);assert.equal(api.writes[0].status,file_name?'active':'pending');}
});
test('permissions, workspace boundaries, removed documents and stale forms cannot change activity',async()=>{
 const denied=fixture({denied:true});await assert.rejects(denied.setBusinessDocumentActivity(form()),/Permission denied/);assert.equal(denied.writes.length,0);
 for(const options of [{allowed:false},{missing:true},{document:{...document,status:'inactive'}},{restricted:true,document:{...document,scope_type:'location',scope_id:'other'}}]) {
  const api=fixture(options);await assert.rejects(api.setBusinessDocumentActivity(form()),/redirect/);assert.equal(api.writes.length,0);assert.ok(api.flashes[0].error);
 }
 const stale=fixture({staleWrite:true});await assert.rejects(stale.setBusinessDocumentActivity(form()),/redirect/);assert.match(stale.flashes[0].error,/status changed/);
});
test('editing an inactive document preserves inactivation and uses a status compare-and-set',async()=>{
 const api=fixture({document:{...document,status:'inactive'}}),f=new FormData();f.set('id','doc');f.set('document_type_id','type');f.set('track_expiry','on');f.set('expiry_date','2026-12-30');
 await assert.rejects(api.updateBusinessDocument(f),/redirect/);assert.equal(api.writes[0].status,'inactive');assert.equal(api.writes[0].expiry_date,'2026-12-30');assert.ok(api.calls.some(c=>c.column==='status'&&c.value==='inactive'));
});
test('replacement uploads keep inactivity, and a stale activity save cannot put the retained file into expiring Trash',async()=>{
 for(const staleWrite of [false,true]) {
  const api=fixture({staleWrite,document:{...document,status:'inactive',storage_path:'old-licence.pdf'}}),f=new FormData();
  f.set('id','doc');f.set('document_type_id','type');f.set('track_expiry','on');f.set('expiry_date','2026-12-30');f.set('file',new File(['replacement'],'new-licence.pdf'));
  await assert.rejects(api.updateBusinessDocument(f),/redirect/);
  assert.equal(api.writes[0].status,'inactive');assert.equal(api.archives.length,staleWrite?0:1);
  if(!staleWrite){assert.equal(api.archives[0].storage_path,'old-licence.pdf');assert.equal(api.archives[0].is_active,false);}
 }
});
test('migration is repeat-safe and allows inactive records without changing retention or saved expiry',async()=>{
 const db=new PGlite();await db.exec("create table business_document_records(id int primary key,status text check(status in ('pending','active','expired','replaced')),is_active boolean,expiry_date text,file_name text);insert into business_document_records values(1,'active',true,'2026-12-30','licence.pdf');");
 const sql=readFileSync(new URL('../../../supabase/migrations/20261207121022_business_document_inactive_status.sql',import.meta.url),'utf8');await db.exec(sql);await db.exec(sql);
 await db.exec("update business_document_records set status='inactive' where id=1;");
 assert.deepEqual((await db.query('select * from business_document_records')).rows[0],{id:1,status:'inactive',is_active:true,expiry_date:'2026-12-30',file_name:'licence.pdf'});
 await assert.rejects(db.exec("update business_document_records set status='invalid'"),/check constraint/);await db.close();
});
