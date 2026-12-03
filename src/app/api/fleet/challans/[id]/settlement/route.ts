import { NextResponse } from "next/server";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { hasActiveFleetMembership } from "@/lib/fleet-control";
import { loadFleetChallan, resolveFleetStationCodes } from "@/lib/fleet/challans";
import { supabaseAdmin } from "@/lib/supabase-admin";
export const dynamic="force-dynamic";

export async function POST(request:Request,{params}:{params:{id:string}}) {
 try {
  const auth=await getAuthorization();
  if(!auth) return NextResponse.json({error:"Login required."},{status:401});
  if(!supabaseAdmin) throw new Error("Database unavailable.");
  const company=requireCompanyId(auth);
  if(auth.readOnly || (!auth.isMasterOwner && (!(await hasActiveFleetMembership(company,auth.userId)) || !["fleet_vehicle_view","fleet_date_view","fleet_action_center"].some(p=>hasPermission(auth,p,"edit"))))) return NextResponse.json({error:"Fleet edit permission required."},{status:403});
  const origin=request.headers.get("origin");
  if(origin && origin!==new URL(request.url).origin) return NextResponse.json({error:"Invalid origin."},{status:403});
  const detail=await loadFleetChallan(company,params.id);
  const scope=await resolveFleetStationCodes(auth,company);
  if(scope && !detail.challan.recoveryStations.some(s=>scope.includes(s))) return NextResponse.json({error:"Challan outside your stations."},{status:403});
  const body=await request.json();
  const common={p_company:company,p_challan:params.id,p_user:auth.userId,p_name:auth.fullName||auth.email||"Fleet user",p_note:String(body.note||"").trim(),p_expected:body.expectedUpdatedAt};
  if(!common.p_expected) throw new Error("Reload the challan before saving.");
  let result;
  if(body.action==="locations") {
   const stations=Array.isArray(body.stations)?body.stations.map((s:unknown)=>String(s).trim().toUpperCase()):[];
   if(scope && stations.some((s:string)=>!scope.includes(s))) return NextResponse.json({error:"A recovery location is outside your assigned scope."},{status:403});
   result=await supabaseAdmin.rpc("fleet_challan_recovery_locations_v1",{...common,p_stations:stations});
  } else if(body.action==="payment") {
   result=await supabaseAdmin.rpc("fleet_challan_record_payment_v1",{...common,p_status:String(body.status||""),p_date:body.date||null,p_reference:String(body.reference||"").trim()});
  } else throw new Error("Choose a payment or location update.");
  if(result.error) throw new Error(result.error.message);
  return NextResponse.json(await loadFleetChallan(company,params.id),{headers:{"Cache-Control":"private, no-store"}});
 } catch(e) {return NextResponse.json({error:e instanceof Error?e.message:"Unable to save challan."},{status:400});}
}
