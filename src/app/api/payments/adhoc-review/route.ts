import {getAuthorization} from '@/lib/authorization';
import {requireCompanyId} from '@/lib/company-scope';
import {supabaseAdmin} from '@/lib/supabase-admin';
import {adhocFinanceReviewAccess} from '@/lib/finance/adhoc-review-access';
export const dynamic='force-dynamic';
export const maxDuration=300;
const headers={'Cache-Control':'private, no-store'};
const fail=(error:string,status:number)=>Response.json({error},{status,headers});
export async function POST(request:Request){
 if(request.headers.get('origin')!==new URL(request.url).origin)return fail('Invalid request origin.',403);
 const auth=await getAuthorization();if(!auth)return fail('Sign in required.',401);
 const access=await adhocFinanceReviewAccess(auth);if(!access.allowed)return fail('Only Finance Accounts, Finance Manager and the authorized owner can review DA payout exclusions.',403);
 if(!supabaseAdmin)return fail('Database unavailable.',503);
 let body:any;try{const raw=await request.text();if(raw.length>180000)return fail('Upload up to 100 decisions at a time.',413);body=JSON.parse(raw);}catch{return fail('Invalid request.',400);}
 const items=body?.items;const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!['preview','apply'].includes(body?.action)||!Array.isArray(items)||!items.length||items.length>100||new Set(items.map((x:any)=>x?.id)).size!==items.length||items.some((x:any)=>!uuid.test(x?.id||'')||typeof x.updated_at!=='string'||!Number.isFinite(Date.parse(x.updated_at))||!['none','full_day','base_only'].includes(x.effect)||typeof x.reason!=='string'||x.reason.trim().length<10||x.reason.length>1000))return fail('Use 1–100 unique requests, a payout decision and a reason of 10–1000 characters.',400);
 if(body.action==='apply'&&body.confirmed!==true)return fail('Preview and confirm the decisions first.',400);
 const company=requireCompanyId(auth);
 const found=await supabaseAdmin.from('payment_requests').select('id,location_id,delivery_payout_station_ids').eq('company_id',company).in('id',items.map((x:any)=>x.id));
 if(found.error)return fail('Could not check request access.',503);
 if(found.data?.length!==items.length||found.data.some(r=>[r.location_id,...(r.delivery_payout_station_ids||[])].some(id=>(!access.all&&!access.stations.includes(id))||(!auth.hasAllLocationAccess&&!auth.locationScopeIds.includes(id)))))return fail('All affected stations must be in your Finance and current access scope.',403);
 const result=await supabaseAdmin.rpc('review_adhoc_finance_payouts',{p_company:company,p_actor:auth.userId,p_items:items.map((x:any)=>({id:x.id,updated_at:x.updated_at,effect:x.effect,reason:x.reason.trim()})),p_apply:body.action==='apply'});
 if(result.error)return fail(result.error.message,409);
 return Response.json({results:result.data},{headers});
}
