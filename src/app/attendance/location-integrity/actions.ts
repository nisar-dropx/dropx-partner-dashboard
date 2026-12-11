"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";

function clean(value: FormDataEntryValue | null) {
  return String(value ?? "").trim();
}

export async function saveLocationIntegrityEnabled(formData: FormData) {
  const authorization = await getAuthorization();
  if (!authorization) throw new Error("Login required.");
  const companyId = requireCompanyId(authorization);

  // Only HR / full integrity editors can flip the master toggle.
  if (!hasPermission(authorization, "location_integrity", "edit")) {
    redirect("/attendance/location-integrity?error=" + encodeURIComponent("You don't have permission to change this setting."));
  }
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");

  const enabled = clean(formData.get("location_integrity_enabled")) === "true";

  // Only update this one column — never touch any other hr_company_settings column here.
  const result = await supabaseAdmin
    .from("hr_company_settings")
    .update({ location_integrity_enabled: enabled })
    .eq("company_id", companyId)
    .select("company_id");

  if (result.error) {
    if (/column.*does not exist|schema cache/i.test(result.error.message)) {
      redirect("/attendance/location-integrity?error=" + encodeURIComponent("Run the location_integrity migration in Supabase first."));
    }
    throw new Error(result.error.message);
  }

  if (!result.data?.length) {
    redirect("/attendance/location-integrity?error=" + encodeURIComponent("No company settings row found — contact engineering to initialize it."));
  }

  revalidatePath("/attendance/location-integrity");
  revalidatePath("/ops-pulse/attendance/location-integrity");
  redirect("/attendance/location-integrity?notice=" + encodeURIComponent(enabled ? "Location Integrity monitoring enabled." : "Location Integrity monitoring disabled."));
}

export async function saveStationLocationTracking(formData: FormData) {
  const authorization = await getAuthorization();
  if (!authorization) throw new Error("Login required.");
  const companyId = requireCompanyId(authorization);

  const rawReturn = clean(formData.get("return_path"));
  const allowedReturnPaths = ["/attendance/location-integrity", "/master/location"];
  const returnPath = allowedReturnPaths.includes(rawReturn) ? rawReturn : "/attendance/location-integrity";

  const canEdit =
    hasPermission(authorization, "location_integrity", "edit") ||
    hasPermission(authorization, "master_locations", "edit");
  if (!canEdit) {
    const errParam = returnPath === "/master/location" ? "locationError" : "error";
    redirect(returnPath + "?" + errParam + "=" + encodeURIComponent("You don't have permission to change station tracking settings."));
  }
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");

  const stationId = clean(formData.get("station_id"));
  const enabled = clean(formData.get("tracking_enabled")) === "true";

  if (!stationId) throw new Error("Station ID is required.");

  const result = await supabaseAdmin
    .from("stations")
    .update({ attendance_location_tracking_enabled: enabled })
    .eq("id", stationId)
    .eq("company_id", companyId)
    .select("id");

  if (result.error) {
    if (/column.*does not exist|schema cache/i.test(result.error.message)) {
      const errParam = returnPath === "/master/location" ? "locationError" : "error";
      redirect(returnPath + "?" + errParam + "=" + encodeURIComponent("Run attendance_gps_integrity_v1.sql in Supabase first."));
    }
    throw new Error(result.error.message);
  }

  revalidatePath("/attendance/location-integrity");
  revalidatePath("/master/location");
  const noticeParam = returnPath === "/master/location" ? "locationNotice" : "notice";
  redirect(returnPath + "?" + noticeParam + "=" + encodeURIComponent(
    enabled
      ? "Location tracking enabled for station."
      : "Location tracking disabled for station."
  ));
}
