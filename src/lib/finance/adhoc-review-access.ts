import 'server-only';
import type { AuthorizationContext } from '@/lib/authorization';
import { supabaseAdmin } from '@/lib/supabase-admin';
// Explicit owner exception requested by Jamsheer. Other owner/admin roles do not inherit this action.
const owner={company:'43866344-b550-4e8a-9a2d-9d23f3d8a997',user:'487d09f1-d9b4-4bea-aa2f-c59bb1a9d9ac'};
export async function adhocFinanceReviewAccess(auth:AuthorizationContext) {
 const denied={allowed:false,all:false,stations:[] as string[]};
 if(auth.isPreview||auth.readOnly||!auth.companyId||!supabaseAdmin)return denied;
 if(auth.companyId===owner.company&&auth.userId===owner.user)return {allowed:true,all:auth.hasAllLocationAccess,stations:auth.locationScopeIds};
 const result=await supabaseAdmin.from('company_product_memberships').select('role_id,has_all_location_access,location_scope_ids').eq('company_id',auth.companyId).eq('user_id',auth.userId).eq('product_code','finance').eq('is_active',true);
 if(result.error||!result.data?.length)return denied;
 const roles=await supabaseAdmin.from('user_roles').select('id,code').eq('company_id',auth.companyId).eq('is_active',true).in('id',result.data.map(m=>m.role_id)).in('code',['FINANCE_ACCOUNTS','FINANCE_ACE','FINANCE_FINMGR']);
 if(roles.error)return denied;
 const allowed=new Set((roles.data||[]).map(r=>r.id));const seats=result.data.filter(m=>allowed.has(m.role_id));
 return {allowed:seats.length>0,all:seats.some(m=>m.has_all_location_access),stations:[...new Set(seats.flatMap(m=>m.location_scope_ids||[]))] as string[]};
}
