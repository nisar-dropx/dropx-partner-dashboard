import { currentAccessSurface } from "@/lib/access-surface";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { canAccessDesignationPortal } from "@/lib/designation-portal-access";
import { loadOpsWorkforceLocations } from "@/lib/ops-workforce-locations";
import { currentProviderMappingPageCode } from "@/lib/provider-mapping-access";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { workedIdMonth } from "@/lib/worked-id-review";
import { refreshWorkforcePayoutPublicationJobs } from "@/lib/workforce-payout-publication-refresh";
import { workforceStationEmailError, workforceStationPolicy } from "@/lib/workforce-register-policy";

export const dynamic="force-dynamic";
export const maxDuration=120;
const headers={"Cache-Control":"private, no-store"};
const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function handle(req:Request,save:boolean) {
  try {
    const a=await getAuthorization();
    if(!a?.companyId || a.readOnly || a.isPreview || !hasPermission(a,currentProviderMappingPageCode(),"edit") ||
       !hasPermission(a,"delivery_associates","edit")) throw Error("Station changes require ID Mapping and Workforce edit access.");
    const db=supabaseAdmin;
    if(!db) throw Error("Workforce storage unavailable.");
    const p=save ? await req.json() : Object.fromEntries(new URL(req.url).searchParams);
    if(!uuid.test(p.worker)||!uuid.test(p.station))throw Error("Select a valid review.");
    const company=a.companyId;
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const period=workedIdMonth(today.slice(0,7));
    const sites=(await loadOpsWorkforceLocations(company,a)).filter(s=>a.hasAllLocationAccess||a.locationScopeIds.includes(s.id));
    const ids=sites.map(s=>s.id);
    if(!ids.includes(p.station))throw Error("Source station unavailable.");
    const [profile,maps]=await Promise.all([
      db.from("workforce").select("location_id,email,designations(code,name,portal_permissions,is_active)").eq("company_id",company)
        .eq("id",p.worker).in("location_id",ids).is("deleted_at",null).maybeSingle(),
      db.from("field_executive_provider_mappings").select("id,station_id,provider_id,effective_from,updated_at")
        .eq("company_id",company).eq("workforce_id",p.worker).eq("status","active").is("effective_to",null).limit(2)
    ]);
    const w=profile.data;
    const designation=Array.isArray(w?.designations)?w.designations[0]:w?.designations;
    if(profile.error||!w||!designation?.is_active||!canAccessDesignationPortal(designation,currentAccessSurface(),"edit",{isOwner:isCompanyOwner(a)}))
      throw Error("Workforce profile or designation outside your edit access.");
    const m=maps.data?.[0];
    if(maps.error||maps.data?.length!==1||!m?.updated_at||m.station_id!==p.station)
      throw Error("A move requires one active provider mapping. Resolve overlapping or direct pay in ID Mapping first.");
    const eligible=await db.from("stations").select("id").eq("company_id",company).eq("provider_id",m.provider_id).in("id",ids);
    if(eligible.error)throw Error("Unable to verify available stations.");
    const choices=sites.filter(s=>s.id!==m.station_id && eligible.data.some(x=>x.id===s.id) &&
      [m.station_id,s.id].includes(w.location_id));
    const from=m.effective_from>period.from?m.effective_from:period.from;
    if(!save)return Response.json({rows:choices.map(s=>({id:s.id,code:s.station_code})),from,today,version:m.updated_at,mapping:m.id,profile:w.location_id},{headers});
    const target=choices.find(s=>s.id===p.target);
    if(!target||p.mapping!==m.id||p.version!==m.updated_at||p.profile!==w.location_id||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||p.date<from||p.date>today||
      typeof p.reason!=="string"||p.reason.trim().length<5||p.reason.length>500)
      throw Error("Check the station, effective date and reason. Refresh if the profile has changed.");
    if(target.id!==w.location_id && currentAccessSurface()==="ops"){
      const issue=workforceStationEmailError(w.email||"",target.station_code||"",workforceStationPolicy(target).requiresStationEmail);
      if(issue)throw Error("Update the Workforce profile first. Please "+issue);
    }
    const result=await db.rpc("correct_worked_id_station",{p_company:company,p_actor:a.userId,p_worker:p.worker,p_mapping:m.id,
      p_version:m.updated_at,p_profile:w.location_id,p_target:target.id,p_date:p.date,p_reason:p.reason.trim(),p_locations:ids});
    if(result.error) throw Error(result.error.code==="P0001"?result.error.message:"Station correction failed. Refresh and check the mapping.");
    let refreshed=false;
    try{
      const status=await refreshWorkforcePayoutPublicationJobs({companyId:company,workforceIds:[p.worker],periodStart:period.from,periodEnd:period.to,deadlineAtMs:Date.now()+45000,limit:10});
      refreshed=!!status.queueStatusChecked&&!status.failed&&!status.remainingUnfinished&&!status.warnings.length;
    }catch{}
    return Response.json({review:true,refreshed},{headers});
  }catch(error){
    return Response.json({error:error instanceof Error?error.message:"Unable to verify station change."},{status:400,headers});
  }
}
export function GET(req:Request){return handle(req,false);}
export function POST(req:Request){return handle(req,true);}
