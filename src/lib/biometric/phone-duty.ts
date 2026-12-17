import "server-only";
import { suspectMorningReversal } from "./night-window";
import { cookies } from "next/headers";
import { createHash } from "node:crypto";
import type { ConnectAttendanceWorker } from "@/lib/connect-attendance-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { activeWindow, phoneSource, validFix } from "./phone-evidence";
import { istDate } from "./attendance";

export async function phoneDuty(request:Request, worker:ConnectAttendanceWorker, lat:number,lng:number,accuracy:number|null,captured:number) {
  const db=supabaseAdmin;
  const now=Date.now();
  const device=phoneSource(worker.loginAgent ?? "",request.headers.get("user-agent") ?? "",
    request.headers.get("content-type") ?? "",cookies().has("dropx_connect_preview_v1"));
  if (!db || !device || !worker.activePerson || !["employee","contractor"].includes(worker.profileType) ||
      !validFix(lat,lng,accuracy,captured,now)) return null;
  const [duty,policy]=await Promise.all([
    db.from("attendance_punches").select("punch_label,punch_date,punch_time,location_id,enrolment_id,calculated")
      .eq("company_id",worker.companyId).eq("profile_type",worker.profileType).eq("account_id",worker.profileId)
      .gte("punch_time",new Date(now-2*86400000).toISOString()).lte("punch_time",new Date(now).toISOString())
      .or("calculated.eq.true,is_flagged.eq.true").order("punch_time",{ascending:false}).order("punch_order",{ascending:false}).limit(3),
    db.from("hr_company_settings").select("location_integrity_enabled,outside_station_tracking_enabled,maximum_daily_minutes,overnight_shift_pairing_enabled,dropx_one_device_binding_enabled")
      .eq("company_id",worker.companyId).maybeSingle()
  ]);
  if(duty.error || policy.error) throw new Error("Unable to check mobile attendance policy.");
  const p=duty.data?.[0], c=policy.data;
  if(!p?.calculated || !p.location_id || !c?.location_integrity_enabled || c.outside_station_tracking_enabled===false ||
    (c.overnight_shift_pairing_enabled===false && p.punch_date!==istDate(new Date(now))) ||
    suspectMorningReversal(duty.data??[], Number(c.maximum_daily_minutes??600)) ||
    !activeWindow(p.punch_label,Date.parse(p.punch_time),captured,now,Number(c.maximum_daily_minutes??600))) return null;
  if(c.dropx_one_device_binding_enabled){
    const binding=await db.from("connect_account_devices").select("device_id").eq("company_id",worker.companyId)
      .eq("profile_type",worker.profileType).eq("account_id",worker.profileId).eq("platform","app").is("reset_at",null).maybeSingle();
    if(binding.error || binding.data?.device_id!==device) return null;
  }
  const station=await db.from("stations").select("id,latitude,longitude,geofence_radius_m,lifecycle_status")
    .eq("id",p.location_id).eq("company_id",worker.companyId).eq("is_active",true)
    .eq("attendance_location_tracking_enabled",true).maybeSingle();
  if(station.error) throw new Error("Unable to check station.");
  const s=station.data;
  if(!s || s.lifecycle_status==="suspended" || !Number(s.latitude) || !Number(s.longitude) ||
     Math.abs(Number(s.latitude))>90 || Math.abs(Number(s.longitude))>180 || !(Number(s.geofence_radius_m)>0)) return null;
  return { punch:p, station:s, phoneKey:createHash("sha256").update([worker.profileId,p.punch_date,device].join("/")).digest("hex").slice(0,24) };
}
