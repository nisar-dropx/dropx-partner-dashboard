import assert from 'node:assert/strict';import test from 'node:test';import fs from 'node:fs';import ts from 'typescript';
const compile=(path,mocks)=>{const source=fs.readFileSync(new URL(path,import.meta.url),'utf8');const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const mod={exports:{}};new Function('require','module','exports',output)(name=>mocks[name]??{},mod,mod.exports);return mod.exports;};
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
test('resend endpoint requires explicit confirmation, origin, permission and scoped published IDs',async()=>{
 for(const scenario of ['valid','unconfirmed','denied','readonly','scope','origin']){
  const calls=[],tasks=[];const db={from:()=>{const q={select:()=>q,eq:()=>q,in:()=>q,order:()=>q,then:resolve=>resolve({data:scenario==='scope'?[]:[{id:id(1),period_start:'2026-11-01',period_end:'2026-11-30'}],error:null})};return q;},rpc:async(name,args)=>{calls.push({name,args});return {data:[id(8)],error:null};}};
  const route=compile('../app/api/payments/workforce-payouts/resend-whatsapp/route.ts',{
   '@vercel/functions':{waitUntil:task=>tasks.push(task)},'@/lib/access-surface':{currentAdminAccessSurface:()=> 'dashboard'},
   '@/lib/authorization':{getAuthorization:async()=>({userId:id(2),readOnly:scenario==='readonly',hasAllLocationAccess:false,locationScopeIds:[id(3)]}),hasPermission:()=>scenario!=='denied',isCompanyOwner:()=>false},
   '@/lib/company-scope':{requireCompanyId:()=>id(4)},'@/lib/supabase-admin':{supabaseAdmin:db},
   '@/lib/payout-whatsapp-resends':{preparePayoutWhatsappResends:async()=>[{subject_id:id(5)}],processPayoutWhatsappResends:async()=>({errors:[]})}
  });
  const response=await route.POST(new Request('https://dashboard.example/api/payments/workforce-payouts/resend-whatsapp',{method:'POST',headers:{origin:scenario==='origin'?'https://bad.example':'https://dashboard.example','Content-Type':'application/json'},body:JSON.stringify({confirmed:scenario!=='unconfirmed',audience:'workforce',publicationIds:[id(1)],operationId:id(6)})}));
  assert.equal(response.status,scenario==='valid'?200:scenario==='unconfirmed'?400:403,scenario);
  assert.equal(calls.length,scenario==='valid'?1:0,scenario);assert.equal(tasks.length,scenario==='valid'?1:0);
  if(calls.length){assert.deepEqual(calls[0].args.p_locations,[id(3)]);assert.equal(calls[0].name,'queue_payout_whatsapp_resends');}
 }
});

test('resend worker stores receipts and never retries ambiguous provider delivery',async()=>{
 const originalFetch=globalThis.fetch;
 try{for(const outcome of ['sent','rejected','timeout']){
  const updates=[],logs=[];let available=true,fetches=0;
  const config={whatsapp_profile_id:id(1),template_id:'template',template_name:'payout',template_language:'en',template_components:[],variable_mappings:{},resolved_values:{net_amount:'500'},recipient:'919999999999'};
  const job={id:id(9),company_id:id(2),audience:'workforce',subject_id:id(3),publication_ids:[id(4)],notification_config:config};
  const db={from:table=>{let update=null;const q={select:()=>q,eq:()=>q,in:()=>q,order:()=>q,limit:()=>q,lt:()=>q,maybeSingle:()=>q,update:value=>{update=value;return q;},insert:value=>{logs.push(value);return q;},then:resolve=>{
   if(update){updates.push(update);return resolve({data:[],error:null});}
   const data=table==='payout_whatsapp_resends'?[{id:job.id}]:table==='whatsapp_settings'?{is_enabled:true}:table==='whatsapp_profiles'?{id:config.whatsapp_profile_id,profile_name:'Test',is_active:true,phone_number_id:'phone',graph_api_version:'v22.0'}:table==='whatsapp_template_cache'?{name:'payout',language:'en',components:[],status:'APPROVED'}:[];
   return resolve({data,error:null});}};return q;},rpc:async(name)=>name==='claim_payout_whatsapp_resend'?{data:available?(available=false,job):null,error:null}:{data:'test-token',error:null}};
  globalThis.fetch=async()=>{fetches++;if(outcome==='timeout')throw Error('Timed out');return {ok:outcome==='sent',json:async()=>outcome==='sent'?{messages:[{id:'receipt'}]}:{error:{message:'Rejected'}}};};
  const worker=compile('./payout-whatsapp-resends.ts',{'@/lib/supabase-admin':{supabaseAdmin:db},'@/lib/bounded-concurrency':{mapWithConcurrency:async(items,_n,fn)=>Promise.all(items.map(fn))},'@/lib/workforce-payout-whatsapp':{WORKFORCE_PAYOUT_WHATSAPP_EVENT:'payout',buildWorkforcePayoutTemplateComponents:()=>[]}});
  await worker.processPayoutWhatsappResends([job.id]);await worker.processPayoutWhatsappResends([job.id]);
  assert.equal(fetches,1,outcome);assert.ok(updates.some(u=>u.status===({sent:'sent',rejected:'failed',timeout:'uncertain'}[outcome])));
  if(outcome==='sent'){assert.equal(logs.length,1);assert.equal(logs[0].provider_message_id,'receipt');assert.equal(logs[0].request_payload.resend_id,job.id);}else assert.equal(logs.length,0);
 }}finally{globalThis.fetch=originalFetch;}
});
