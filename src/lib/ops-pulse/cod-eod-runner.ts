import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { reportBotDb, loadReportBotSettings } from "@/lib/report-bot/settings";
import { workerRequest, WorkerError } from "@/lib/report-bot/worker-client";
import { fetchDriverReconciliation } from "@/lib/ops-pulse/cash-recon-worker";
import { fetchLoadFlashBoard, fetchLoadFlashTracking } from "@/lib/ops-pulse/edd-worker";
import { BOARD_TID_KIND_BUCKETS, mapBoardTidExportRows } from "@/lib/ops-pulse/station-board-tids";
import { CodRuntime } from "@/lib/report-bot/lm-cod-runtime";
import { loadCodJourneys } from "@/lib/report-bot/lm-cod-journeys";
import {
  COD_EOD_STATION_DRIVER_ID,
  COD_EOD_TESTING_GROUP_JID,
  istDate,
  normalizeDriverId,
  normalizeDriverKey,
  round,
} from "@/lib/ops-pulse/cod-eod-core";
import { evaluateStationEod } from "@/lib/ops-pulse/cod-eod-evaluate";
import {
  formatEodCertificateAlert,
  formatIncompleteEntryAlert,
  formatMissingSccAlert,
  formatRtsPendingAlert,
  resolveEodAlertTarget,
} from "@/lib/ops-pulse/cod-eod-alerts-format";
import { eodAlertSendBody } from "@/lib/ops-pulse/cod-eod-alert-images";
import type { RtsRow } from "@/lib/ops-pulse/rts-report";

type StationGroup = {
  locationId: string;
  stationCode: string;
  companyId: string;
  waGroupId: string;
  tlJid: string | null;
  driverReconDueTime: string | null;
};

function productionLive() {
  return String(process.env.COD_EOD_WAR_ROOM_LIVE || "").trim() === "1";
}

async function loadWarRoomStations() {
  const admin = supabaseAdmin;
  const botDb = reportBotDb();
  if (!admin || !botDb) throw new Error("Database not configured.");

  const { data: groups, error: groupsErr } = await botDb
    .from("report_bot_groups")
    .select("id,wa_group_id,group_name,location_id")
    .eq("workspace", "last_mile")
    .eq("is_enabled", true)
    .not("location_id", "is", null);
  if (groupsErr) throw new Error(groupsErr.message);
  if (!groups?.length) return [] as StationGroup[];

  const locationIds = groups.map((g) => g.location_id as string);
  const { data: stationRows, error: locErr } = await admin
    .from("stations")
    .select("id,company_id,station_code,station_manager_email")
    .in("id", locationIds)
    .limit(80);
  if (locErr) throw new Error(locErr.message);
  if (!stationRows?.length) return [] as StationGroup[];

  const companyIds = [...new Set(stationRows.map((s) => s.company_id as string))];
  const { data: settings } = await admin
    .from("cod_station_settings")
    .select("location_id,driver_recon_due_time")
    .in("location_id", locationIds);

  const dueByLocation = new Map(
    (settings ?? []).map((row) => [row.location_id as string, (row.driver_recon_due_time as string | null)?.slice(0, 5) || null])
  );

  const stations: StationGroup[] = [];
  for (const companyId of companyIds) {
    const companyStations = stationRows.filter((s) => s.company_id === companyId);
    const tlEmails = [...new Set(companyStations.map((s) => s.station_manager_email as string | null).filter(Boolean))] as string[];
    const { data: profileRows } = tlEmails.length
      ? await admin.from("profiles").select("email,mobile,mobile_country_code").eq("company_id", companyId).in("email", tlEmails)
      : { data: [] as Array<{ email: string; mobile: string | null; mobile_country_code: string | null }> };
    const profileByEmail = new Map((profileRows ?? []).map((p) => [p.email as string, p]));

    for (const station of companyStations) {
      const group = groups.find((g) => g.location_id === station.id && g.wa_group_id);
      if (!group) continue;
      const tlEmail = (station.station_manager_email as string | null) ?? null;
      const tlProfile = tlEmail ? profileByEmail.get(tlEmail) : null;
      const tlJid = tlProfile?.mobile && tlProfile?.mobile_country_code
        ? `${tlProfile.mobile_country_code}${tlProfile.mobile}@s.whatsapp.net`
        : null;
      stations.push({
        locationId: station.id as string,
        stationCode: station.station_code as string,
        companyId,
        waGroupId: group.wa_group_id as string,
        tlJid,
        driverReconDueTime: dueByLocation.get(station.id as string) ?? "21:00",
      });
    }
  }
  return stations;
}

async function loadStoredState(companyId: string, locationId: string, businessDate: string) {
  const admin = supabaseAdmin!;
  const { data, error } = await admin
    .from("cod_eod_alert_state")
    .select("driver_id,driver_name,route_completed_at,last_incomplete_alert_at,missing_scc_alerted_at,last_rts_alert_at,eod_certificate_sent_at,incomplete_alert_count")
    .eq("company_id", companyId)
    .eq("location_id", locationId)
    .eq("business_date", businessDate);
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function upsertState(row: Record<string, unknown>) {
  const admin = supabaseAdmin!;
  const { error } = await admin.from("cod_eod_alert_state").upsert(row, {
    onConflict: "company_id,location_id,business_date,driver_id",
  });
  if (error) throw new Error(error.message);
}

async function loadOpsPulseEntries(companyId: string, locationId: string, businessDate: string) {
  const admin = supabaseAdmin!;
  const { data, error } = await admin
    .from("cod_executive_reconciliations")
    .select("provider_employee_id,reconciliation_status,expected_amount,collected_amount,cash_500_count,cash_200_count,cash_100_count,cash_50_count,cash_20_count,cash_10_count,cash_other_amount,return_cash_500_count,return_cash_200_count,return_cash_100_count,return_cash_50_count,return_cash_20_count,return_cash_10_count,return_cash_other_amount")
    .eq("company_id", companyId)
    .eq("location_id", locationId)
    .eq("business_date", businessDate);
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function loadDayClosureFinal(companyId: string, locationId: string, businessDate: string) {
  const admin = supabaseAdmin!;
  const { data, error } = await admin
    .from("cod_day_closures")
    .select("is_final_submitted")
    .eq("company_id", companyId)
    .eq("location_id", locationId)
    .eq("business_date", businessDate)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return !!data?.is_final_submitted;
}

async function sendWhatsApp(params: {
  companyId: string;
  to: string;
  clientRef: string;
  mentions?: string[];
  caption: string;
  image_base64?: string;
  mime?: "image/png";
  text?: string;
}) {
  const settings = await loadReportBotSettings(params.companyId);
  await workerRequest(settings, "/send", {
    method: "POST",
    body: {
      to: params.to,
      client_ref: params.clientRef,
      ...(params.image_base64
        ? { image_base64: params.image_base64, mime: params.mime || "image/png", caption: params.caption }
        : { text: params.text || params.caption }),
      ...(params.mentions?.length ? { mentions: params.mentions } : {}),
    },
  });
}

export async function runCodEodReconciliation(params: {
  testMode: boolean;
  forceMode: boolean;
  debugMode?: boolean;
  now?: Date;
  locationFilter?: string[];
}) {
  const now = params.now ?? new Date();
  const businessDate = istDate(now);
  const stations = (await loadWarRoomStations()).filter((s) =>
    !params.locationFilter?.length || params.locationFilter.includes(s.locationId) || params.locationFilter.includes(s.stationCode)
  );

  const summary = {
    ok: true as const,
    businessDate,
    stations: stations.length,
    sent: 0,
    skipped: 0,
    errors: [] as string[],
    debug: [] as unknown[],
  };

  if (!stations.length) {
    return { ...summary, reason: "no last_mile war-room stations" };
  }

  // Preload RTS board once for today's codes.
  const codes = [...new Set(stations.map((s) => s.stationCode))];
  let boardByCode = new Map<string, { rtsVersion?: number }>();
  let rtsRowsByCode = new Map<string, RtsRow[]>();
  try {
    const board = await fetchLoadFlashBoard(businessDate, codes);
    boardByCode = new Map(
      board.stations
        .filter((s) => s.businessDate === businessDate)
        .map((s) => [s.stationCode, { rtsVersion: s.board?.rtsVersion }])
    );
    const ready = codes.filter((code) => Number(boardByCode.get(code)?.rtsVersion) === 1);
    if (ready.length) {
      const flash = await fetchLoadFlashTracking(businessDate, ready, { buckets: BOARD_TID_KIND_BUCKETS.rts });
      const mapped = mapBoardTidExportRows(flash, "rts") as RtsRow[];
      for (const row of mapped) {
        const list = rtsRowsByCode.get(row.stationCode) ?? [];
        list.push(row);
        rtsRowsByCode.set(row.stationCode, list);
      }
    }
  } catch (error) {
    summary.errors.push(`RTS board: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const station of stations) {
    try {
      const recon = await fetchDriverReconciliation({ stationCode: station.stationCode, date: businessDate });
      const entries = await loadOpsPulseEntries(station.companyId, station.locationId, businessDate);
      const stored = await loadStoredState(station.companyId, station.locationId, businessDate);
      const dayClosureFinalSubmitted = await loadDayClosureFinal(station.companyId, station.locationId, businessDate);

      const associates = [
        ...(recon.associates ?? []),
        ...(recon.missingFromDer ?? []).filter((row) => row.source === "extra" || row.source === "driver_only"),
      ].map((row) => ({
        providerEmployeeId: String(row.providerEmployeeId ?? ""),
        name: row.displayName || row.name || String(row.providerEmployeeId ?? ""),
        expected: round(Number(row.expected) || 0),
        pendingRecon: round(Number(row.pendingRecon) || 0),
      }));

      const expectedByDriver = (recon.expectedCash?.byDriver ?? []).map((row) => ({
        driverId: normalizeDriverId(row.employeeId ?? row.tasId ?? ""),
        driverName: String(row.driverName || "").trim(),
        amount: round(Number(row.totalReceived) || 0),
        mappedToActiveDriver: row.mappedToActiveDriver,
        mappedFromWorkforce: row.mappedFromWorkforce,
        isAccessPoint: row.isAccessPoint,
        tasId: row.tasId == null ? null : String(row.tasId),
      }));

      const driverIds = [...new Set([
        ...associates.map((a) => a.providerEmployeeId),
        ...expectedByDriver.map((d) => d.driverId),
      ].map(normalizeDriverId).filter(Boolean))];

      const runtime = new CodRuntime(Date.now() + 55_000, 24, 2);
      const journeys = await loadCodJourneys(
        station.companyId,
        station.locationId,
        businessDate,
        driverIds,
        runtime,
        process.env.COD_RETURN_ESTIMATE_URL || "https://dropx-amazon-sync.withered-voice-1c40.workers.dev/cod-return-estimate",
        15
      ).catch(() => new Map());

      const storedDrivers = stored
        .filter((row) => String(row.driver_id ?? "") !== COD_EOD_STATION_DRIVER_ID)
        .map((row) => ({
          driverId: String(row.driver_id ?? ""),
          routeCompletedAt: row.route_completed_at ? Date.parse(row.route_completed_at as string) : null,
          lastIncompleteAlertAt: row.last_incomplete_alert_at ? Date.parse(row.last_incomplete_alert_at as string) : null,
          missingSccAlertedAt: row.missing_scc_alerted_at ? Date.parse(row.missing_scc_alerted_at as string) : null,
        }));
      const stationRow = stored.find((row) => String(row.driver_id ?? "") === COD_EOD_STATION_DRIVER_ID);

      const evaluation = evaluateStationEod({
        associates,
        expectedByDriver,
        entries: entries.map((row) => ({
          providerEmployeeId: row.provider_employee_id as string | null,
          reconciliationStatus: row.reconciliation_status as string | null,
          expectedAmount: Number(row.expected_amount) || 0,
          collectedAmount: Number(row.collected_amount) || 0,
        })),
        journeys: [...journeys.values()].map((j) => ({
          driverId: j.driverId,
          closed: !!j.closed,
          lastStopAt: j.lastStopAt,
        })),
        storedDrivers,
        storedStation: {
          lastRtsAlertAt: stationRow?.last_rts_alert_at ? Date.parse(stationRow.last_rts_alert_at as string) : null,
          eodCertificateSentAt: stationRow?.eod_certificate_sent_at ? Date.parse(stationRow.eod_certificate_sent_at as string) : null,
        },
        rtsVersion: boardByCode.get(station.stationCode)?.rtsVersion ?? null,
        rtsRows: rtsRowsByCode.get(station.stationCode) ?? [],
        denominationRows: entries,
        expectedCashTotal: round(Number(recon.expectedCash?.totalReceived) || 0),
        dayClosureFinalSubmitted,
        driverReconDueTime: station.driverReconDueTime,
        now,
      });

      const target = resolveEodAlertTarget({
        testMode: params.testMode,
        forceMode: params.forceMode,
        warRoomJid: station.waGroupId,
        testingGroupJid: COD_EOD_TESTING_GROUP_JID,
        productionLive: productionLive(),
      });

      const stamp = now.toISOString();
      for (const driver of evaluation.drivers) {
        const prior = storedDrivers.find((s) => normalizeDriverKey(s.driverId) === normalizeDriverKey(driver.driverId));
        await upsertState({
          company_id: station.companyId,
          location_id: station.locationId,
          station_code: station.stationCode,
          business_date: businessDate,
          driver_id: driver.driverId,
          driver_name: driver.driverName,
          expected_amount: driver.expectedAmount,
          route_completed_at: driver.routeCompletedAt ? new Date(driver.routeCompletedAt).toISOString() : null,
          grace_ends_at: driver.graceEndsAt ? new Date(driver.graceEndsAt).toISOString() : null,
          ops_pulse_status: driver.opsPulseStatus,
          scc_status: driver.sccStatus,
          last_incomplete_alert_at: prior?.lastIncompleteAlertAt
            ? new Date(prior.lastIncompleteAlertAt).toISOString()
            : null,
          incomplete_alert_count: stored.find((r) => normalizeDriverKey(String(r.driver_id)) === normalizeDriverKey(driver.driverId))?.incomplete_alert_count ?? 0,
          missing_scc_alerted_at: prior?.missingSccAlertedAt
            ? new Date(prior.missingSccAlertedAt).toISOString()
            : null,
          last_evaluated_at: stamp,
          updated_at: stamp,
        });
      }

      if (evaluation.incompleteDue.length) {
        const message = formatIncompleteEntryAlert({
          stationCode: station.stationCode,
          businessDate,
          rows: evaluation.incompleteDue.map((row) => ({
            driverId: row.driverId,
            driverName: row.driverName,
            expectedAmount: row.expectedAmount,
            opsPulseStatus: row.opsPulseStatus,
            routeCompletedAt: row.routeCompletedAt,
          })),
        });
        const body = await eodAlertSendBody(message, params.testMode);
        await sendWhatsApp({
          companyId: station.companyId,
          to: target,
          clientRef: `eod-inc-${station.stationCode}-${businessDate.replace(/-/g, "")}-${now.getUTCHours()}${String(now.getUTCMinutes()).padStart(2, "0")}${params.testMode ? "-t" : ""}`,
          ...body,
        });
        summary.sent += 1;
        for (const row of evaluation.incompleteDue) {
          const prevCount = Number(stored.find((r) => normalizeDriverKey(String(r.driver_id)) === normalizeDriverKey(row.driverId))?.incomplete_alert_count ?? 0);
          await upsertState({
            company_id: station.companyId,
            location_id: station.locationId,
            station_code: station.stationCode,
            business_date: businessDate,
            driver_id: row.driverId,
            driver_name: row.driverName,
            expected_amount: row.expectedAmount,
            route_completed_at: row.routeCompletedAt ? new Date(row.routeCompletedAt).toISOString() : null,
            grace_ends_at: row.graceEndsAt ? new Date(row.graceEndsAt).toISOString() : null,
            ops_pulse_status: row.opsPulseStatus,
            scc_status: row.sccStatus,
            last_incomplete_alert_at: stamp,
            incomplete_alert_count: prevCount + 1,
            last_evaluated_at: stamp,
            updated_at: stamp,
          });
        }
      }

      if (evaluation.missing.due && evaluation.missing.rows.length) {
        const mentionToken = station.tlJid ? `@${station.tlJid.replace("@s.whatsapp.net", "")}` : "@TL";
        const message = formatMissingSccAlert({
          stationCode: station.stationCode,
          businessDate,
          rows: evaluation.missing.rows,
          mentionToken,
        });
        const body = await eodAlertSendBody(message, params.testMode);
        await sendWhatsApp({
          companyId: station.companyId,
          to: target,
          clientRef: `eod-scc-${station.stationCode}-${businessDate.replace(/-/g, "")}${params.testMode ? "-t" : ""}`,
          mentions: station.tlJid ? [station.tlJid] : undefined,
          ...body,
        });
        summary.sent += 1;
        for (const row of evaluation.missing.rows) {
          await upsertState({
            company_id: station.companyId,
            location_id: station.locationId,
            station_code: station.stationCode,
            business_date: businessDate,
            driver_id: row.driverId,
            driver_name: row.driverName,
            expected_amount: row.amount,
            missing_scc_alerted_at: stamp,
            scc_status: "Missing from SCC",
            last_evaluated_at: stamp,
            updated_at: stamp,
          });
        }
      }

      if (evaluation.rtsAlert.due) {
        const message = formatRtsPendingAlert({
          stationCode: station.stationCode,
          businessDate,
          pendingCount: evaluation.rtsAlert.pendingCount,
          pendingValue: evaluation.rtsCompletion.pendingValue,
        });
        const body = await eodAlertSendBody(message, params.testMode);
        await sendWhatsApp({
          companyId: station.companyId,
          to: target,
          clientRef: `eod-rts-${station.stationCode}-${businessDate.replace(/-/g, "")}-${now.getUTCHours()}${params.testMode ? "-t" : ""}`,
          ...body,
        });
        summary.sent += 1;
      }

      if (evaluation.certificate.due && "payload" in evaluation.certificate) {
        const message = formatEodCertificateAlert({
          stationCode: station.stationCode,
          businessDate,
          dueTime: station.driverReconDueTime || "21:00",
          summary: evaluation.certificate.payload,
        });
        const body = await eodAlertSendBody(message, params.testMode);
        await sendWhatsApp({
          companyId: station.companyId,
          to: target,
          clientRef: `eod-cert-${station.stationCode}-${businessDate.replace(/-/g, "")}${params.testMode ? "-t" : ""}`,
          ...body,
        });
        summary.sent += 1;
      }

      await upsertState({
        company_id: station.companyId,
        location_id: station.locationId,
        station_code: station.stationCode,
        business_date: businessDate,
        driver_id: COD_EOD_STATION_DRIVER_ID,
        driver_name: station.stationCode,
        expected_amount: round(Number(recon.expectedCash?.totalReceived) || 0),
        rts_pending_count: evaluation.rtsCompletion.pendingCount,
        rts_complete: evaluation.rtsCompletion.available ? evaluation.rtsCompletion.complete : null,
        last_rts_alert_at: evaluation.rtsAlert.due
          ? stamp
          : stationRow?.last_rts_alert_at ?? null,
        eod_certificate_sent_at: evaluation.certificate.due
          ? stamp
          : stationRow?.eod_certificate_sent_at ?? null,
        last_evaluated_at: stamp,
        updated_at: stamp,
      });

      if (params.debugMode) {
        summary.debug.push({
          station: station.stationCode,
          incomplete: evaluation.incompleteDue.length,
          missingScc: evaluation.missing.rows.length,
          rts: evaluation.rtsCompletion,
          certificateDue: evaluation.certificate.due,
          target,
        });
      }
    } catch (error) {
      const message = error instanceof WorkerError
        ? error.message
        : error instanceof Error ? error.message : String(error);
      summary.errors.push(`${station.stationCode}: ${message}`);
      summary.skipped += 1;
    }
  }

  return summary;
}
