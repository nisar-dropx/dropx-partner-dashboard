import { phoneDuty } from "@/lib/biometric/phone-duty";
import { NextRequest, NextResponse } from "next/server";
import { haversineMeters, parseIntegritySignals } from "@/lib/biometric/attendance-gps";
import {
  parseClientSignals,
  parseCoordinate,
  parseOptionalNumber,
  resolveConnectAttendanceWorker
} from "@/lib/connect-attendance-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
    const formData = await request.formData();
    const accountId = String(formData.get("accountId") ?? "").trim();
    const profileType = String(formData.get("profileType") ?? "").trim();
    if (!accountId) throw new Error("Account is required.");

    const lat = parseCoordinate(formData.get("lat"), "Latitude");
    const lng = parseCoordinate(formData.get("lng"), "Longitude");
    const accuracyM = parseOptionalNumber(formData.get("accuracyM"));
    const altitudeM = parseOptionalNumber(formData.get("altitudeM"));
    const clientCapturedAt = String(formData.get("clientCapturedAt") ?? "").trim() || null;
    const sessionId = String(formData.get("sessionId") ?? "").trim() || null;
    const integritySignals = parseIntegritySignals(parseClientSignals(formData.get("integritySignals")));

    const skip = (reason:string) => NextResponse.json({ok:true,skipped:true,reason});
    if (!["employee","contractor"].includes(profileType) || !clientCapturedAt ||
        !String(formData.get("lat") ?? "").trim() || !String(formData.get("lng") ?? "").trim() ||
        integritySignals.clientPlatform !== "android-native" || integritySignals.mockLocation !== false ||
        !sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return skip("native_fix_required");
    // Active People records and the actual punch determine coverage. Administrative
    // portal menu grants do not describe who worked at this site.
    const worker = await resolveConnectAttendanceWorker({accountId,profileType,mobileTrace:true});
    const duty=await phoneDuty(request,worker,lat,lng,accuracyM,Date.parse(clientCapturedAt));
    if(!duty) return skip("phone_or_duty_unconfirmed");
    const {station,punch,phoneKey}=duty;
    const radius=Number(station.geofence_radius_m);
    const distance=haversineMeters(lat,lng,Number(station.latitude),Number(station.longitude));
    const recent=await supabaseAdmin.from("attendance_location_samples").select("client_captured_at,server_received_at")
      .eq("company_id",worker.companyId).eq("profile_type",profileType).eq("profile_id",accountId)
      .eq("location_id",punch.location_id).gte("server_received_at",punch.punch_time)
      .order("server_received_at",{ascending:false}).limit(1).maybeSingle();
    if(recent.error) throw new Error(recent.error.message);
    // Leave jitter room under the service's ten-minute timer. Never extend an old fix.
    if(recent.data && (Date.now()-Date.parse(recent.data.server_received_at)<8*60000 ||
      Date.parse(clientCapturedAt)<=Date.parse(recent.data.client_captured_at))) return skip("rate_limited");
    const serverReceivedAt=new Date().toISOString();
    const sample=await supabaseAdmin.from("attendance_location_samples").insert({
      company_id:worker.companyId,enrolment_id:punch.enrolment_id,profile_type:profileType,
      profile_id:worker.profileId,location_id:punch.location_id,session_id:sessionId,
      lat,lng,accuracy_m:accuracyM,altitude_m:altitudeM,outside_zone:distance>radius,
      distance_m:Math.round(distance*100)/100,client_captured_at:clientCapturedAt,server_received_at:serverReceivedAt,
      integrity_signals:{clientPlatform:"android-native",source:"phone-duty-v1",phoneKey,
        mockLocation:false,developerMode:integritySignals.developerMode===true,usbDebugging:integritySignals.usbDebugging===true,
        vpnSuspected:integritySignals.vpnSuspected===true,radiusM:radius}
    });
    if(sample.error) throw new Error(sample.error.message);
    // Supervisory review is derived in People. No punch holds or notification events.
    return NextResponse.json({ok:true});
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to record location heartbeat.";
    const status = message.includes("Login") ? 401 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
