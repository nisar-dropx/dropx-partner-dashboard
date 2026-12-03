import { assertOriginalChallanPdf } from "@/lib/challan-attachments";
import { NextResponse } from "next/server";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { hasActiveFleetMembership } from "@/lib/fleet-control";
import { loadFleetChallan, resolveFleetStationCodes } from "@/lib/fleet/challans";
import { uploadFleetChallanDriveFile } from "@/lib/fleet/challan-drive";
import { supabaseAdmin } from "@/lib/supabase-admin";
export const dynamic="force-dynamic";
export const runtime="nodejs";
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
  const body=await request.formData();
  if(body.get("confirmedOriginal")!=="true") throw new Error("Confirm this is the original government-issued PDF for this challan.");
  const expected=String(body.get("expectedUpdatedAt")||"");
  if(expected!==detail.challan.updatedAt) throw new Error("Reload this challan before uploading.");
  const file=body.get("pdf");
  if(!(file instanceof File) || file.size===0 || file.size>4*1024*1024) throw new Error("Choose a PDF up to 4 MB.");
  const bytes=new Uint8Array(await file.arrayBuffer());
  assertOriginalChallanPdf(bytes,file.type);
  const uploaded=await uploadFleetChallanDriveFile({name:`${detail.challan.vehicleNo}_${detail.challan.challanNumber}_original.pdf`,mime:"application/pdf",bytes});
  const saved=await supabaseAdmin.rpc("fleet_challan_attach_official_pdf_v1",{p_company:company,p_challan:params.id,p_user:auth.userId,p_name:auth.fullName||auth.email||"Fleet user",p_file:uploaded.id,p_filename:file.name,p_expected:expected});
  if(saved.error) throw new Error(saved.error.message);
  return NextResponse.json(await loadFleetChallan(company,params.id),{headers:{"Cache-Control":"private, no-store"}});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:"PDF upload failed."},{status:400});}
}
