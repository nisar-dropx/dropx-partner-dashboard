import {waitUntil} from '@vercel/functions';
import {currentAdminAccessSurface} from '@/lib/access-surface';
import {getAuthorization,hasPermission,isCompanyOwner} from '@/lib/authorization';
import {requireCompanyId} from '@/lib/company-scope';
import {supabaseAdmin} from '@/lib/supabase-admin';
import {preparePayoutWhatsappResends,processPayoutWhatsappResends} from '@/lib/payout-whatsapp-resends';
export const runtime='nodejs';export const maxDuration=300;
const headers={'Cache-Control':'private, no-store'};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function POST(request:Request){
 try{
  const origin=request.headers.get('origin');if(!origin||origin!==new URL(request.url).origin)return Response.json({error:'Invalid request origin.'},{status:403,headers});
  const auth=await getAuthorization();if(!auth)return Response.json({error:'Sign in to resend WhatsApp.'},{status:401,headers});
  const page=currentAdminAccessSurface()==='ops'?'ops_workforce_payouts':'workforce_payouts';
  if(auth.readOnly||!hasPermission(auth,page,'edit')||(currentAdminAccessSurface()!=='ops'&&!hasPermission(auth,'payment_process','edit')))return Response.json({error:'Payout publishing permission is required.'},{status:403,headers});
  if(!supabaseAdmin)return Response.json({error:'Database unavailable.'},{status:503,headers});
  const body=await request.json(),audience=body.audience;
  if(body.confirmed!==true||!['workforce','helpers'].includes(audience)||!uuid.test(body.operationId??'')||!Array.isArray(body.publicationIds)||!body.publicationIds.length||body.publicationIds.length>200||body.publicationIds.some((id:unknown)=>typeof id!=='string'||!uuid.test(id))||new Set(body.publicationIds).size!==body.publicationIds.length)
   return Response.json({error:'Confirm 1–200 published payment rows before resending.'},{status:400,headers});
  const company=requireCompanyId(auth),scope=auth.hasAllLocationAccess||isCompanyOwner(auth)?null:auth.locationScopeIds;
  let query=supabaseAdmin.from(audience==='helpers'?'helper_payout_publications':'workforce_payout_publications').select('*').eq('company_id',company).in('id',body.publicationIds).order('id');
  if(audience==='workforce')query=query.eq('publication_kind','worksheet');
  if(scope)query=query.in('station_id',scope);
  const rows=await query;
  if(rows.error)throw Error(rows.error.message);
  if(rows.data?.length!==body.publicationIds.length)return Response.json({error:'A selected publication is unavailable in your location scope.'},{status:403,headers});
  if(new Set(rows.data.map(p=>`${p.period_start}|${p.period_end}`)).size!==1)return Response.json({error:'Resend one published payout period at a time.'},{status:400,headers});
  const jobs=await preparePayoutWhatsappResends(company,audience,rows.data);
  const saved=await supabaseAdmin.rpc('queue_payout_whatsapp_resends',{p_company:company,p_actor:auth.userId,p_operation:body.operationId,p_audience:audience,p_jobs:jobs,p_locations:scope});
  if(saved.error)return Response.json({error:saved.error.message},{status:409,headers});
  const ids=saved.data as string[];
  waitUntil(processPayoutWhatsappResends(ids).catch(e=>console.error('Payout WhatsApp resend queue',e instanceof Error?e.message:'Unavailable')));
  return Response.json({queued:ids.length,message:`${ids.length} WhatsApp resend${ids.length===1?'':'s'} queued.`},{headers});
 }catch(error){return Response.json({error:error instanceof Error?error.message:'Unable to queue the resend.'},{status:400,headers});}
}
