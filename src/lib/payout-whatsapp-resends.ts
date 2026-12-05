import { supabaseAdmin } from "@/lib/supabase-admin";
import { mapWithConcurrency, chunkedValues } from "@/lib/bounded-concurrency";
import { readAllRows } from "@/lib/supabase-pagination";
import { buildWorkforcePayoutTemplateComponents, normalizeWorkforceWhatsAppRecipient, workforcePayoutWhatsAppValues, WORKFORCE_PAYOUT_WHATSAPP_EVENT } from "@/lib/workforce-payout-whatsapp";

export async function preparePayoutWhatsappResends(company: string, audience: "workforce"|"helpers", publications: any[]) {
 const db=supabaseAdmin!;
 const [setting,config]=await Promise.all([
  db.from('whatsapp_settings').select('is_enabled').eq('company_id',company).maybeSingle(),
  db.from('whatsapp_notification_configs').select('is_enabled,whatsapp_profile_id,template_id,template_name,template_language,variable_mappings').eq('company_id',company).eq('event_code',WORKFORCE_PAYOUT_WHATSAPP_EVENT).maybeSingle()
 ]);
 if(setting.error||!setting.data?.is_enabled||config.error||!config.data?.is_enabled)throw Error('Enable WhatsApp payout notifications before resending.');
 const cfg=config.data;
 const [profile,template]=await Promise.all([
  db.from('whatsapp_profiles').select('id,is_active,phone_number_id').eq('company_id',company).eq('id',cfg.whatsapp_profile_id).maybeSingle(),
  db.from('whatsapp_template_cache').select('template_id,name,language,components,status').eq('company_id',company).eq('whatsapp_profile_id',cfg.whatsapp_profile_id).eq('template_id',cfg.template_id).eq('name',cfg.template_name).eq('language',cfg.template_language).eq('status','APPROVED').maybeSingle()
 ]);
 if(profile.error||!profile.data?.is_active||!profile.data.phone_number_id||template.error||!template.data)throw Error('Select an active WhatsApp profile and approved payout template before resending.');
 const subjectColumn=audience==='helpers'?'helper_id':'workforce_id';
 const ids=[...new Set(publications.map(p=>String(p[subjectColumn])))];
 const people=await readAllRows(db.from(audience==='helpers'?'helpers':'workforce').select('id,mobile,mobile_country_code,full_name,dropx_id').eq('company_id',company).in('id',ids).order('id'));
 if(people.error||people.data?.length!==ids.length)throw Error('One or more published recipients are unavailable.');
 const personById=new Map((people.data??[]).map(p=>[String(p.id),p]));
 return ids.map(id=>{
  const selected=publications.filter(p=>String(p[subjectColumn])===id);
  const first=selected[0],person=personById.get(id)!;
  const snapshots=selected.map(p=>p.snapshot);
  const days=new Map<string,number>();
  snapshots.flatMap(s=>s.lines??[]).forEach(line=>{const units=Number(line.calculation_snapshot?.workDayUnits??0);if(units>0)days.set(String(line.work_date),Math.max(days.get(String(line.work_date))??0,units));});
  const snapshot={...snapshots[0],item:{...snapshots[0].item,
   station_code:[...new Set(snapshots.map(s=>s.item?.station_code).filter(Boolean))].join(', '),
   work_days:days.size?[...days.values()].reduce((a,b)=>a+b,0):snapshots.reduce((s,p)=>s+Number(p.item?.work_days??0),0),
   ...Object.fromEntries(['gross_amount','deduction_amount','net_amount'].map(key=>[key,snapshots.reduce((s,p)=>s+Number(p.item?.[key]??0),0)]))
  }};
  const values=workforcePayoutWhatsAppValues({snapshot,person,reviewUntil:selected.map(p=>String(p.review_until)).sort()[0]});
  const recipient=normalizeWorkforceWhatsAppRecipient(person.mobile,person.mobile_country_code);
  if(!recipient)throw Error(`${person.dropx_id||'A recipient'} has no valid WhatsApp mobile number.`);
  buildWorkforcePayoutTemplateComponents(template.data!.components??[],cfg.variable_mappings??{},values);
  return {subject_id:id,publication_ids:selected.map(p=>String(p.id)),period_start:first.period_start,period_end:first.period_end,
   notification_config:{schema_version:1,event_code:WORKFORCE_PAYOUT_WHATSAPP_EVENT,whatsapp_notification_enabled:true,
    whatsapp_profile_id:profile.data!.id,template_id:template.data!.template_id,template_name:template.data!.name,template_language:template.data!.language,
    template_components:template.data!.components,variable_mappings:cfg.variable_mappings??{},resolved_values:values,recipient}};
 });
}

export async function loadPayoutWhatsappResendStates(company:string,audience:string,ids:string[]) {
 const results=await mapWithConcurrency(chunkedValues([...new Set(ids)],100),3,async batch=>{
  const result=await readAllRows(supabaseAdmin!.from('payout_whatsapp_resends').select('id,publication_ids,status,created_at').eq('company_id',company).eq('audience',audience).overlaps('publication_ids',batch).order('created_at',{ascending:false}).order('id'));
  if(result.error)throw Error(result.error.message);return result.data??[];
 });
 const states=new Map<string,string>();
 for(const r of results.flat().sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))))for(const id of r.publication_ids??[])if(!states.has(String(id)))states.set(String(id),String(r.status));
 return states;
}

/** Explicit user-confirmed outbox only. Ambiguous delivery is never retried. */
export async function processPayoutWhatsappResends(ids?:string[]) {
 const db=supabaseAdmin;if(!db)return {processed:0,sent:0,errors:['Database unavailable']};
 let processed=0,sent=0;const errors:string[]=[];
 const stale=await db.from('payout_whatsapp_resends').update({status:'uncertain',error_message:'Delivery outcome needs verification; no automatic retry.'}).eq('status','sending').lt('attempted_at',new Date(Date.now()-300000).toISOString());
 if(stale.error)throw Error(stale.error.message);
 let query=db.from('payout_whatsapp_resends').select('id').eq('status','pending').order('created_at').limit(ids?.length?100:20);
 if(ids?.length)query=query.in('id',ids);
 const queue=await query;if(queue.error)throw Error(queue.error.message);
 await mapWithConcurrency(queue.data??[],10,async ({id})=>{
  const claim=await db.rpc('claim_payout_whatsapp_resend',{p_id:id});if(claim.error)throw Error(claim.error.message);
  const job=claim.data as any;if(!job)return;
  processed++;
  let attempted=false;
  try {
   const c=job.notification_config;
   const [settings,profile,token,template]=await Promise.all([
    db.from('whatsapp_settings').select('is_enabled').eq('company_id',job.company_id).maybeSingle(),
    db.from('whatsapp_profiles').select('id,profile_name,is_active,phone_number_id,graph_api_version').eq('company_id',job.company_id).eq('id',c.whatsapp_profile_id).maybeSingle(),
    db.rpc('get_whatsapp_profile_access_token',{profile_id:c.whatsapp_profile_id}),
    db.from('whatsapp_template_cache').select('name,language,components,status').eq('company_id',job.company_id).eq('whatsapp_profile_id',c.whatsapp_profile_id).eq('template_id',c.template_id).maybeSingle()
   ]);
   if(settings.error||!settings.data?.is_enabled||profile.error||!profile.data?.is_active||!profile.data.phone_number_id||token.error||!token.data)throw Error('WhatsApp sending configuration is unavailable or disabled.');
   if(template.error||template.data?.status!=='APPROVED'||template.data.name!==c.template_name||template.data.language!==c.template_language||JSON.stringify(template.data.components??[])!==JSON.stringify(c.template_components??[]))throw Error('The approved template changed. Review configuration before another resend.');
   const requestPayload={messaging_product:'whatsapp',to:c.recipient,type:'template',template:{name:c.template_name,language:{code:c.template_language},components:buildWorkforcePayoutTemplateComponents(c.template_components,c.variable_mappings,c.resolved_values)}};
   attempted=true;
   const response=await fetch(`https://graph.facebook.com/${profile.data.graph_api_version}/${profile.data.phone_number_id}/messages`,{method:'POST',headers:{Authorization:`Bearer ${token.data}`,'Content-Type':'application/json'},body:JSON.stringify(requestPayload),signal:AbortSignal.timeout(20000)});
   const payload=await response.json().catch(()=>({})) as any;
   if(!response.ok){attempted=false;throw Error(payload.error?.message||'WhatsApp rejected the resend.');}
   const reference=payload.messages?.[0]?.id;if(!reference)throw Error('WhatsApp returned no delivery receipt.');
   const saved=await db.from('payout_whatsapp_resends').update({status:'sent',provider_message_id:reference,error_message:null}).eq('id',id).eq('status','sending');
   if(saved.error)throw Error('Message receipt could not be saved.');
   sent++;
   const log=await db.from('whatsapp_message_logs').insert({company_id:job.company_id,event_code:WORKFORCE_PAYOUT_WHATSAPP_EVENT,workforce_id:job.audience==='workforce'?job.subject_id:null,
    whatsapp_profile_id:profile.data.id,whatsapp_profile_name:profile.data.profile_name,recipient:c.recipient,template_name:c.template_name,status:'sent',provider_message_id:reference,
    request_payload:{publication_id:job.publication_ids[0],publication_ids:job.publication_ids,resend_id:id,values:c.resolved_values,request:requestPayload},response_payload:payload});
   if(log.error)console.error('Payout resend audit log unavailable',id,log.error.message);
  }catch(error){
   errors.push(error instanceof Error?error.message:'Resend failed.');
   const result=await db.from('payout_whatsapp_resends').update({status:attempted?'uncertain':'failed',error_message:error instanceof Error?error.message:'Resend failed.'}).eq('id',id).eq('status','sending');
   if(result.error)console.error('Payout resend outcome unavailable',id,result.error.message);
  }
 });
 return {processed,sent,errors};
}
