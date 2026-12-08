import { NextResponse } from "next/server";
import { requirePagePermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { COD_EOD_STATION_DRIVER_ID, istDate } from "@/lib/ops-pulse/cod-eod-core";

export const dynamic = "force-dynamic";

/** Compact EOD alert-state strip for COD Status (permission-scoped). */
export async function GET(request: Request) {
  const auth = await requirePagePermission("cod_reports", "access");
  const companyId = requireCompanyId(auth);
  if (!supabaseAdmin) return NextResponse.json({ error: "Database unavailable." }, { status: 500 });

  const url = new URL(request.url);
  const businessDate = url.searchParams.get("date") || istDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    return NextResponse.json({ error: "Invalid date." }, { status: 400 });
  }

  let query = supabaseAdmin
    .from("cod_eod_alert_state")
    .select("location_id,station_code,driver_id,driver_name,expected_amount,route_completed_at,grace_ends_at,ops_pulse_status,scc_status,last_incomplete_alert_at,incomplete_alert_count,missing_scc_alerted_at,rts_pending_count,rts_complete,eod_certificate_sent_at,last_evaluated_at")
    .eq("company_id", companyId)
    .eq("business_date", businessDate);

  if (!auth.hasAllLocationAccess) {
    if (!auth.locationScopeIds.length) return NextResponse.json({ date: businessDate, stations: [] });
    query = query.in("location_id", auth.locationScopeIds);
  }

  const { data, error } = await query.limit(5000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const byStation = new Map<string, {
    locationId: string;
    stationCode: string;
    incomplete: number;
    missingScc: number;
    waitingGrace: number;
    completed: number;
    rtsPending: number | null;
    rtsComplete: boolean | null;
    certificateSent: boolean;
    lastEvaluatedAt: string | null;
    drivers: Array<Record<string, unknown>>;
  }>();

  const now = Date.now();
  for (const row of data ?? []) {
    const locationId = row.location_id as string;
    const station = byStation.get(locationId) ?? {
      locationId,
      stationCode: row.station_code as string,
      incomplete: 0,
      missingScc: 0,
      waitingGrace: 0,
      completed: 0,
      rtsPending: null as number | null,
      rtsComplete: null as boolean | null,
      certificateSent: false,
      lastEvaluatedAt: null as string | null,
      drivers: [] as Array<Record<string, unknown>>,
    };

    if (String(row.driver_id ?? "") === COD_EOD_STATION_DRIVER_ID) {
      station.rtsPending = row.rts_pending_count == null ? null : Number(row.rts_pending_count);
      station.rtsComplete = row.rts_complete == null ? null : !!row.rts_complete;
      station.certificateSent = !!row.eod_certificate_sent_at;
      station.lastEvaluatedAt = (row.last_evaluated_at as string | null) ?? station.lastEvaluatedAt;
      byStation.set(locationId, station);
      continue;
    }

    const graceEnds = row.grace_ends_at ? Date.parse(row.grace_ends_at as string) : null;
    const ops = String(row.ops_pulse_status ?? "");
    if (ops === "Completed") station.completed += 1;
    else if (graceEnds != null && now >= graceEnds) station.incomplete += 1;
    else if (row.route_completed_at) station.waitingGrace += 1;

    if (String(row.scc_status ?? "") === "Missing from SCC" || row.missing_scc_alerted_at) {
      station.missingScc += 1;
    }

    station.drivers.push({
      driverId: row.driver_id,
      driverName: row.driver_name,
      expectedAmount: Number(row.expected_amount) || 0,
      opsPulseStatus: row.ops_pulse_status,
      sccStatus: row.scc_status,
      routeCompletedAt: row.route_completed_at,
      graceEndsAt: row.grace_ends_at,
      incompleteAlertCount: row.incomplete_alert_count,
    });
    station.lastEvaluatedAt = (row.last_evaluated_at as string | null) ?? station.lastEvaluatedAt;
    byStation.set(locationId, station);
  }

  return NextResponse.json({
    date: businessDate,
    stations: [...byStation.values()].sort((a, b) => a.stationCode.localeCompare(b.stationCode)),
  });
}
