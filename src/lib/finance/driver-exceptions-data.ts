import 'server-only';
import {supabaseAdmin} from '@/lib/supabase-admin';
import type {AuthorizationContext} from '@/lib/authorization';
import {requireCompanyId} from '@/lib/company-scope';
import {loadCodLocations} from '@/lib/ops-pulse/cod';
import {adhocFinanceReviewAccess} from './adhoc-review-access';
import {isException,withinResolutionScope,type DriverException} from './driver-exceptions';
export async function loadDriverExceptions(auth:AuthorizationContext){
 if(!supabaseAdmin)throw new Error('Database unavailable.');
 const company=requireCompanyId(auth);
 const [locations,access]=await Promise.all([loadCodLocations(company,auth.locationScopeIds,auth.hasAllLocationAccess),adhocFinanceReviewAccess(auth)]);
 if(locations.error)throw new Error('Could not load station and reporting mappings.');
 const map=new Map(locations.locations.map(l=>[l.id,l]));
 const rows:DriverException[]=[];
 for(let offset=0;;offset+=500){
  const result=await supabaseAdmin.rpc('list_driver_absence_exceptions',{p_company:company,p_stations:auth.hasAllLocationAccess?null:auth.locationScopeIds,p_offset:offset});
  if(result.error)throw new Error('Could not load absence exceptions. Please retry.');
  const page=(result.data||[]) as DriverException[];
  for(const row of page){
   const location=map.get(row.station_id);
   row.region=location?.region||'Unmapped';
   row.clusters=[...new Set([...(location?.cluster_manager_names||[]),...(location?.aom_names||[]),location?.cluster||'',location?.aom||'',location?.cluster_manager||''].filter(Boolean))];
   row.can_resolve=withinResolutionScope(row.affected_station_ids,auth,access);
   if(isException(row))rows.push(row);
  }
  if(page.length<500)break;
 }
 return rows;
}
