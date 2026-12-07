import { getAuthorization, hasPermission } from '@/lib/authorization';
import { requireCompanyId } from '@/lib/company-scope';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { loadCodLocations } from '@/lib/ops-pulse/cod';
import { resolveReportScope } from '@/lib/ops-pulse/report-scope';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store'};
const fail=(error:string,status:number)=>Response.json({error},{status,headers});
export async function POST(request:Request){
 const origin=request.headers.get('origin');if(origin&&origin!==new URL(request.url).origin)return fail('Invalid request origin.',403);
 const auth=await getAuthorization();if(!auth)return fail('Sign in to correct delivery selections.',401);
 if(auth.isPreview||auth.readOnly||!hasPermission(auth,'ops_reports','access')||!hasPermission(auth,'ops_workforce_payouts','edit'))return fail('Workforce Payouts edit access is required.',403);
 if(!supabaseAdmin)return fail('Database unavailable.',503);
 let body:any;try{const raw=await request.text();if(raw.length>50000)return fail('Selection is too large.',413);body=JSON.parse(raw);}catch{return fail('Invalid correction request.',400);}
 if(body?.confirmed!==true||typeof body.reason!=='string'||body.reason.trim().length<10||body.reason.trim().length>1000||!Array.isArray(body.requests)||!body.requests.length||body.requests.length>100)return fail('Select up to 100 requests and confirm the actual performer with a reason.',400);
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(body.requests.some((r:any)=>!uuid.test(r?.id||'')||typeof r.updated_at!=='string'||!Number.isFinite(Date.parse(r.updated_at)))||new Set(body.requests.map((r:any)=>r.id)).size!==body.requests.length)return fail('Invalid or duplicate selection. Refresh and retry.',400);
 const companyId=requireCompanyId(auth);
 const locations=await loadCodLocations(companyId,auth.locationScopeIds,auth.hasAllLocationAccess);if(locations.error)return fail('Location access could not be checked.',503);
 const scope=resolveReportScope(locations.locations);if(scope.workspace!=='lm')return fail('Last Mile access is required.',403);
 const records=await supabaseAdmin.from('payment_requests').select('id,location_id,delivery_payout_station_ids').eq('company_id',companyId).in('id',body.requests.map((r:any)=>r.id));
 if(records.error)return fail('Requests could not be checked.',503);
 const allowed=new Set(scope.locations.map(s=>s.id));
 if(records.data?.length!==body.requests.length||records.data.some(r=>!allowed.has(r.location_id)||(r.delivery_payout_station_ids||[]).some((id:string)=>!allowed.has(id))))return fail('Every affected payout location must be in your access scope.',403);
 const result=await supabaseAdmin.rpc('correct_separate_da_payouts',{p_company:companyId,p_actor:auth.userId,p_requests:body.requests.map((r:any)=>({id:r.id,updated_at:r.updated_at})),p_reason:body.reason.trim()});
 if(result.error)return fail(result.error.message,409);
 return Response.json({results:result.data},{headers});
}
