import {randomUUID} from 'crypto';
import {recoveryContext} from '@/lib/ops-pulse/nl-recovery-context';
import {mayActivateRedispute} from '@/lib/ops-pulse/loss-recovery-controls';
import {supabaseAdmin} from '@/lib/supabase-admin';
import {uploadOpsProof} from '@/lib/ops-pulse/upload';
export const dynamic='force-dynamic';
const fail=(e:unknown,status=403)=>Response.json({error:e instanceof Error?e.message:'Response attachment unavailable.'},{status,headers:{'Cache-Control':'private, no-store'}});
const types=['image/png','image/jpeg','image/webp','application/pdf'];
export async function POST(request:Request){
 try{
  if(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)throw Error('Invalid origin.');
  const form=await request.formData(),month=String(form.get('month')||''),key=String(form.get('case')||'');
  const ctx=await recoveryContext(month,key,true,true,true,true);
  if(!mayActivateRedispute(ctx.auth))throw Error('Only an authorised loss reviewer can attach a final response.');
  const window=await supabaseAdmin!.from('nl_case_response_windows').select('enabled,workflow_status').eq('company_id',ctx.scope.company).eq('month',month).eq('case_key',ctx.caseKey).maybeSingle();
  if(window.error||!window.data?.enabled||!['awaiting_review','approved','with_vendor'].includes(window.data.workflow_status))throw Error('Select a redispute with a submitted station response.');
  const file=form.get('file');
  if(!(file instanceof File)||!file.size||file.size>4*1024*1024||!types.includes(file.type))throw Error('Use a JPG, PNG, WEBP or PDF up to 4 MB.');
  const id=randomUUID();
  const attachment=await uploadOpsProof({companyId:ctx.scope.company,field:'final-response',file,label:'Amazon final response',section:'nl-redispute',submissionId:id,imagesOnly:true,allowPdf:true});
  if(!attachment)throw Error('The response could not be uploaded.');
  const saved=await supabaseAdmin!.from('nl_recovery_attachments').insert({id,company_id:ctx.scope.company,month,case_key:ctx.caseKey,file_name:attachment.file_name,storage_bucket:attachment.storage_bucket,storage_path:attachment.storage_path,content_type:attachment.content_type,file_size:attachment.file_size,created_by:ctx.auth.userId});
  if(saved.error){await supabaseAdmin!.storage.from(attachment.storage_bucket).remove([attachment.storage_path]);throw Error('The response could not be saved.');}
  return Response.json({attachment:{id,file_name:attachment.file_name,content_type:attachment.content_type}},{headers:{'Cache-Control':'private, no-store'}});
 }catch(e){return fail(e,400);}
}
export async function GET(request:Request){
 try{
  const q=new URL(request.url).searchParams,month=q.get('month')||'',id=q.get('id')||'';
  if(!/^[0-9a-f-]{36}$/i.test(id))throw Error('Invalid attachment.');
  const ctx=await recoveryContext(month,q.get('case')||'',false,true,true,true);
  const row=await supabaseAdmin!.from('nl_recovery_attachments').select('*').eq('company_id',ctx.scope.company).eq('id',id).maybeSingle();
  if(row.error||!row.data)throw Error('Response attachment unavailable.');
  const preview=mayActivateRedispute(ctx.auth)&&row.data.created_by===ctx.auth.userId&&row.data.month===month&&row.data.case_key===ctx.caseKey;
  if(!preview){
   const event=await supabaseAdmin!.from('nl_case_response_events').select('id').eq('company_id',ctx.scope.company).eq('month',month).eq('case_key',ctx.caseKey).in('action',['won','lost']).contains('tracking',{details:{response_attachment_id:id}}).limit(1);
   if(event.error||!event.data?.length)throw Error('This response is not linked to the selected shipment.');
  }
  const file=await supabaseAdmin!.storage.from(row.data.storage_bucket).download(row.data.storage_path);
  if(file.error||!file.data)throw Error('Response file unavailable.');
  return new Response(await file.data.arrayBuffer(),{headers:{'Content-Type':types.includes(row.data.content_type)?row.data.content_type:'application/octet-stream','Content-Disposition':`inline; filename="${row.data.file_name.replace(/[^a-zA-Z0-9._-]/g,'_')}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox"}});
 }catch(e){return fail(e);}
}
