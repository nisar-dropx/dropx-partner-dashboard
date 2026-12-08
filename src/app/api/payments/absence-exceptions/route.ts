import {getAuthorization,hasPermission} from '@/lib/authorization';
import {requireCompanyId} from '@/lib/company-scope';
import {supabaseAdmin} from '@/lib/supabase-admin';
import {adhocFinanceReviewAccess} from '@/lib/finance/adhoc-review-access';
import {loadDriverExceptions} from '@/lib/finance/driver-exceptions-data';
import {withinResolutionScope} from '@/lib/finance/driver-exceptions';
export const dynamic='force-dynamic';
export const maxDuration=300;
const headers={'Cache-Control':'private, no-store'};
const fail=(error:string,status:number)=>Response.json({error},{status,headers});
export async function GET(){
 const auth=await getAuthorization();if(!auth)return fail('Sign in required.',401);
 if(!hasPermission(auth,'payment_reports','access'))return fail('Finance report access required.',403);
 try{return Response.json({rows:await loadDriverExceptions(auth),loadedAt:new Date().toISOString()},{headers});}catch{return fail('Exceptions could not be loaded. Retry to see current data.',503);}
}
export async function POST(request:Request){
 if(request.headers.get('origin')!==new URL(request.url).origin)return fail('Invalid request origin.',403);
 const auth=await getAuthorization();if(!auth)return fail('Sign in required.',401);
 if(!hasPermission(auth,'payment_reports','access'))return fail('Finance report access required.',403);
 const access=await adhocFinanceReviewAccess(auth);
 if(!access.allowed)return fail('Only Finance Accounts, Finance Manager and the authorized owner can resolve exceptions.',403);
 if(!supabaseAdmin)return fail('Database unavailable.',503);
 let body:any;try{const raw=await request.text();if(raw.length>5000)return fail('Request is too large.',413);body=JSON.parse(raw);}catch{return fail('Invalid request.',400);}
 if(!/^[0-9a-f-]{36}$/i.test(body?.id||'')||!['preview','apply'].includes(body?.action)||!['awaiting','retain','revoke','reopen'].includes(body?.decision)||typeof body?.fingerprint!=='string'||!/^[0-9a-f]{32}$/.test(body.fingerprint)||typeof body?.reason!=='string'||body.reason.trim().length<10||body.reason.length>1000||typeof body.confirmed_by!=='string'||body.confirmed_by.length>200)return fail('Choose a decision and enter a reason of 10–1000 characters.',400);
 if(['retain','revoke'].includes(body.decision)&&body.confirmed_by.trim().length<3)return fail('Record who confirmed the correct person and attendance.',400);
 if(body.action==='apply'&&body.confirmed!==true)return fail('Preview and confirm the correction first.',400);
 const company=requireCompanyId(auth);
 const result=await supabaseAdmin.rpc('driver_absence_exception_snapshot',{p_company:company,p_request:body.id});
 if(result.error)return fail('Could not check current evidence.',503);
 if(!result.data)return fail('Request not found.',404);
 if(!withinResolutionScope(result.data.affected_station_ids||[],auth,access))return fail('All affected locations must be within your Finance and current access scope.',403);
 const saved=await supabaseAdmin.rpc('review_driver_absence_exception',{p_company:company,p_request:body.id,p_actor:auth.userId,p_fingerprint:body.fingerprint,p_decision:body.decision,p_reason:body.reason.trim(),p_confirmed_by:body.confirmed_by.trim(),p_apply:body.action==='apply'});
 if(saved.error)return fail(saved.error.message,409);
 return Response.json({result:saved.data},{headers});
}
