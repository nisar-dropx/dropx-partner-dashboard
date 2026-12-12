import { NextResponse } from "next/server";
import { requirePagePermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { istDate } from "@/lib/ops-pulse/cod-eod-core";
import { runCodEodReconciliation } from "@/lib/ops-pulse/cod-eod-runner";
import { parseCashSubmittedAt } from "@/lib/ops-pulse/cod-eod-stages";
import {
  applyLiveCashOverlays,
  applyLiveDayClosureOverlays,
  emptyCodEodStationShell,
  mergeCashOnlyStations,
  summarizeCodEodAlertState,
  summarizeCodEodNetworkTotals,
} from "@/lib/ops-pulse/cod-eod-status-summary";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** EOD cash · RTS page data (permission-scoped), including DA detail for station drill-down. */
export async function GET(request: Request) {
  const auth = await requirePagePermission("cod_reports", "access");
  const companyId = requireCompanyId(auth);
  if (!supabaseAdmin) return NextResponse.json({ error: "Database unavailable." }, { status: 500 });

  const url = new URL(request.url);
  const businessDate = url.searchParams.get("date") || istDate();
  const stationFilter = String(url.searchParams.get("station") || "").trim().toUpperCase();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    return NextResponse.json({ error: "Invalid date." }, { status: 400 });
  }

  if (!auth.hasAllLocationAccess && !auth.locationScopeIds.length) {
    return NextResponse.json({
      date: businessDate,
      stations: [],
      totals: summarizeCodEodNetworkTotals([]),
    });
  }

  let query = supabaseAdmin
    .from("cod_eod_alert_state")
    .select("location_id,station_code,driver_id,driver_name,expected_amount,route_completed_at,grace_ends_at,ops_pulse_status,scc_status,last_incomplete_alert_at,incomplete_alert_count,missing_scc_alerted_at,rts_pending_count,rts_complete,eod_certificate_sent_at,last_evaluated_at,cash_submitted_at,driver_cleared_at,cash_submission_status,driver_check_status,deposit_check_status,final_submitted,final_submitted_at")
    .eq("company_id", companyId)
    .eq("business_date", businessDate);

  if (!auth.hasAllLocationAccess) {
    query = query.in("location_id", auth.locationScopeIds);
  }

  const { data, error } = await query.limit(5000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  let summarized = summarizeCodEodAlertState(data ?? []).filter((station) =>
    auth.hasAllLocationAccess || auth.locationScopeIds.includes(station.locationId),
  );

  // Load today's cash for the whole permission scope (not only locations that
  // already have alert_state), so money KPIs appear before the first evaluation.
  let cashQuery = supabaseAdmin
    .from("cod_executive_reconciliations")
    .select("location_id,station_code,expected_amount,collected_amount")
    .eq("company_id", companyId)
    .eq("business_date", businessDate)
    .limit(5000);
  if (!auth.hasAllLocationAccess) {
    cashQuery = cashQuery.in("location_id", auth.locationScopeIds);
  }
  const { data: cashData, error: cashError } = await cashQuery;
  if (cashError) return NextResponse.json({ error: cashError.message }, { status: 500 });

  const cashRows = (cashData ?? []).map((row) => ({
    location_id: String(row.location_id),
    station_code: (row.station_code as string | null) ?? null,
    expected_amount: row.expected_amount as number | string | null,
    collected_amount: row.collected_amount as number | string | null,
  }));

  summarized = mergeCashOnlyStations(summarized, cashRows);

  if (stationFilter) {
    summarized = summarized.filter((station) => station.stationCode.toUpperCase() === stationFilter);
    if (!summarized.length) {
      // Authorized station with no evaluation and no cash yet — return an empty shell
      // instead of 404 so the drill-down page can still render.
      let stationLookup = supabaseAdmin
        .from("stations")
        .select("id,station_code")
        .eq("company_id", companyId)
        .eq("station_code", stationFilter)
        .eq("is_active", true)
        .limit(1);
      if (!auth.hasAllLocationAccess) {
        stationLookup = stationLookup.in("id", auth.locationScopeIds);
      }
      const { data: stationRows, error: stationError } = await stationLookup;
      if (stationError) return NextResponse.json({ error: stationError.message }, { status: 500 });
      const match = stationRows?.[0];
      if (!match) {
        return NextResponse.json({ error: "Station not found or not in your location scope." }, { status: 404 });
      }
      summarized = [emptyCodEodStationShell(String(match.id), String(match.station_code).toUpperCase())];
    }
  }

  const locationIds = [...new Set(summarized.map((station) => station.locationId))];
  let overlays: Array<{
    locationId: string;
    submissionStatus: string | null;
    cashSubmittedAtLive: number | null;
    driverCheckStatus: string | null;
    depositCheckStatus: string | null;
    finalSubmitted: boolean;
  }> = [];

  if (locationIds.length) {
    const { data: closures, error: closureError } = await supabaseAdmin
      .from("cod_day_closures")
      .select("location_id,is_final_submitted,submission_status,validation_snapshot,driver_check_status,deposit_check_status")
      .eq("company_id", companyId)
      .eq("business_date", businessDate)
      .in("location_id", locationIds);
    if (closureError) return NextResponse.json({ error: closureError.message }, { status: 500 });

    overlays = (closures ?? []).map((row) => {
      const snapshot = row.validation_snapshot && typeof row.validation_snapshot === "object" && !Array.isArray(row.validation_snapshot)
        ? row.validation_snapshot as Record<string, unknown>
        : null;
      return {
        locationId: String(row.location_id),
        submissionStatus: (row.submission_status as string | null) ?? null,
        cashSubmittedAtLive: parseCashSubmittedAt({
          submissionStatus: row.submission_status as string | null,
          validationSnapshot: snapshot,
        }),
        driverCheckStatus: (row.driver_check_status as string | null) ?? null,
        depositCheckStatus: (row.deposit_check_status as string | null) ?? null,
        finalSubmitted: !!row.is_final_submitted,
      };
    });
  }

  const stations = applyLiveCashOverlays(
    applyLiveDayClosureOverlays(summarized, overlays),
    cashRows,
  );
  const totals = summarizeCodEodNetworkTotals(stations);

  return NextResponse.json({ date: businessDate, stations, totals });
}

/** On-demand EOD evaluation for the current user's scoped stations when cron rows aren't populated yet. */
export async function POST() {
  const auth = await requirePagePermission("cod_reports", "access");
  requireCompanyId(auth);
  if (!auth.hasAllLocationAccess && !auth.locationScopeIds.length) {
    return NextResponse.json({ ok: true, stations: 0, sent: 0, skipped: 0, errors: [] });
  }
  try {
    const result = await runCodEodReconciliation({
      testMode: false,
      forceMode: false,
      locationFilter: auth.hasAllLocationAccess ? undefined : auth.locationScopeIds,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "EOD evaluation failed." },
      { status: 500 },
    );
  }
}
