import "server-only";
import { deliverRoomReminder, isWarRoom, recordPriorityPost, RoomBusy } from "@/lib/report-bot/lm-room-spacing";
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
import { evaluateStationEod, isOdCgWarRoomPaused } from "@/lib/ops-pulse/cod-eod-evaluate";
import {
  combineClosingAlerts,
  type EodAlertMessage,
  formatDepositSummaryStageAlert,
  formatDriverValidationStageAlert,
  formatEodCertificateAlert,
  formatIncompleteEntryAlert,
  formatMissingSccAlert,
  formatRtsPendingAlert,
  resolveEodAlertTarget,
} from "@/lib/ops-pulse/cod-eod-alerts-format";
import { eodAlertSendBody } from "@/lib/ops-pulse/cod-eod-alert-images";
import { parseCashSubmittedAt } from "@/lib/ops-pulse/cod-eod-stages";
import { resolveTeamLeaderMentionNumbers } from "@/lib/report-bot/lm-dispatch-mentions";
import type { RtsRow } from "@/lib/ops-pulse/rts-report";

type StationGroup = {
  locationId: string;
  stationCode: string;
  state: string | null;
  companyId: string;
  waGroupId: string;
  groupId: string;
  liveRoom: boolean;
  driverReconDueTime: string | null;
};

function productionLive() {
  // Live war-room delivery is enabled by default; set COD_EOD_WAR_ROOM_LIVE=0 to hold in Dark Store Testing.
  return String(process.env.COD_EOD_WAR_ROOM_LIVE ?? "1").trim() !== "0";
}

async function loadWarRoomStations() {
  const admin = supabaseAdmin;
  const botDb = reportBotDb();
  if (!admin || !botDb) throw new Error("Database not configured.");

  const { data: groups, error: groupsErr } = await botDb
    .from("report_bot_groups")
    .select("id,wa_group_id,group_name,location_id,company_id,mode,bot_in_group")
    .eq("workspace", "last_mile")
    .eq("is_enabled", true)
    .not("location_id", "is", null);
  if (groupsErr) throw new Error(groupsErr.message);
  if (!groups?.length) return [] as StationGroup[];

  const locationIds = groups.map((g) => g.location_id as string);
  const { data: stationRows, error: locErr } = await admin
    .from("stations")
    .select("id,company_id,station_code,state")
    .in("id", locationIds)
    .limit(80);
  if (locErr) throw new Error(locErr.message);
  if (!stationRows?.length) return [] as StationGroup[];

  const { data: settings } = await admin
    .from("cod_station_settings")
    .select("location_id,driver_recon_due_time")
    .in("location_id", locationIds);

  const dueByLocation = new Map(
    (settings ?? []).map((row) => [row.location_id as string, (row.driver_recon_due_time as string | null)?.slice(0, 5) || null])
  );

  const stations: StationGroup[] = [];
  for (const station of stationRows) {
    const matches = groups.filter((g) => g.location_id === station.id && g.company_id === station.company_id && g.wa_group_id);
    const liveRoom = matches.find(g => isWarRoom(g.group_name) && g.mode === "live" && g.bot_in_group);
    const group = liveRoom ?? matches[0];
    if (!group) continue;
    stations.push({
      locationId: station.id as string,
      stationCode: station.station_code as string,
      state: (station.state as string | null) ?? null,
      companyId: station.company_id as string,
      waGroupId: group.wa_group_id as string,
      groupId: group.id as string,
      liveRoom: Boolean(liveRoom),
      driverReconDueTime: dueByLocation.get(station.id as string) ?? "21:00",
    });
  }
  return stations;
}

/** Active station TLs only — People assignment + last working day must still cover today. */
async function resolveActiveTlMentions(companyId: string, locationId: string, stationCode: string, day: string) {
  const numbers = await resolveTeamLeaderMentionNumbers(companyId, [{ id: locationId, station_code: stationCode }], day);
  return {
    jids: numbers.map((number) => `${number}@s.whatsapp.net`),
    tokens: numbers.map((number) => `@${number}`),
  };
}

async function loadStoredState(companyId: string, locationId: string, businessDate: string) {
  const admin = supabaseAdmin!;
  const { data, error } = await admin
    .from("cod_eod_alert_state")
    .select("driver_id,driver_name,route_completed_at,last_incomplete_alert_at,missing_scc_alerted_at,last_rts_alert_at,eod_certificate_sent_at,incomplete_alert_count,cash_submitted_at,driver_cleared_at,last_driver_validation_alert_at,driver_validation_alert_count,last_deposit_summary_alert_at,deposit_summary_alert_count,cash_submission_status,driver_check_status,deposit_check_status,final_submitted,final_submitted_at")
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

async function loadDayClosure(companyId: string, locationId: string, businessDate: string) {
  const admin = supabaseAdmin!;
  const { data, error } = await admin
    .from("cod_day_closures")
    .select("is_final_submitted,submission_status,validation_snapshot,driver_check_status,deposit_check_status")
    .eq("company_id", companyId)
    .eq("location_id", locationId)
    .eq("business_date", businessDate)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const snapshot = data?.validation_snapshot && typeof data.validation_snapshot === "object" && !Array.isArray(data.validation_snapshot)
    ? data.validation_snapshot as Record<string, unknown>
    : null;
  return {
    finalSubmitted: !!data?.is_final_submitted,
    submissionStatus: (data?.submission_status as string | null) ?? null,
    validationSnapshot: snapshot,
    driverCheckStatus: (data?.driver_check_status as string | null) ?? null,
    depositCheckStatus: (data?.deposit_check_status as string | null) ?? null,
    cashSubmittedAtLive: parseCashSubmittedAt({
      submissionStatus: data?.submission_status as string | null,
      validationSnapshot: snapshot,
    }),
  };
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
  if (params.to !== COD_EOD_TESTING_GROUP_JID && settings.mode !== "live") throw new Error("Report Bot is paused");
  const receipt = await workerRequest<{id:string|null}>(settings, "/send", {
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
  if (!receipt?.id) throw new Error("No closing alert receipt");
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
      const dayClosure = await loadDayClosure(station.companyId, station.locationId, businessDate);
      const dayClosureFinalSubmitted = dayClosure.finalSubmitted;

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
          incompleteAlertCount: Number(row.incomplete_alert_count ?? 0),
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
          driverValidationAlertCount: Number(stationRow?.driver_validation_alert_count ?? 0),
          depositSummaryAlertCount: Number(stationRow?.deposit_summary_alert_count ?? 0),
          lastRtsAlertAt: stationRow?.last_rts_alert_at ? Date.parse(stationRow.last_rts_alert_at as string) : null,
          eodCertificateSentAt: stationRow?.eod_certificate_sent_at ? Date.parse(stationRow.eod_certificate_sent_at as string) : null,
          cashSubmittedAt: stationRow?.cash_submitted_at ? Date.parse(stationRow.cash_submitted_at as string) : null,
          driverClearedAt: stationRow?.driver_cleared_at ? Date.parse(stationRow.driver_cleared_at as string) : null,
          lastDriverValidationAlertAt: stationRow?.last_driver_validation_alert_at
            ? Date.parse(stationRow.last_driver_validation_alert_at as string)
            : null,
          lastDepositSummaryAlertAt: stationRow?.last_deposit_summary_alert_at
            ? Date.parse(stationRow.last_deposit_summary_alert_at as string)
            : null,
        },
        rtsVersion: boardByCode.get(station.stationCode)?.rtsVersion ?? null,
        rtsRows: rtsRowsByCode.get(station.stationCode) ?? [],
        denominationRows: entries,
        expectedCashTotal: round(Number(recon.expectedCash?.totalReceived) || 0),
        dayClosureFinalSubmitted,
        cashSubmittedAtLive: dayClosure.cashSubmittedAtLive,
        cashSubmissionStatus: dayClosure.submissionStatus,
        driverCheckStatus: dayClosure.driverCheckStatus,
        depositCheckStatus: dayClosure.depositCheckStatus,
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

      let lastDriverValidationAlertAt = stationRow?.last_driver_validation_alert_at
        ? Date.parse(stationRow.last_driver_validation_alert_at as string)
        : null;
      let driverValidationAlertCount = Number(stationRow?.driver_validation_alert_count ?? 0);
      let lastDepositSummaryAlertAt = stationRow?.last_deposit_summary_alert_at
        ? Date.parse(stationRow.last_deposit_summary_alert_at as string)
        : null;
      let depositSummaryAlertCount = Number(stationRow?.deposit_summary_alert_count ?? 0);

      const stationStageFields = () => ({
        cash_submitted_at: evaluation.stages.cashSubmittedAt
          ? new Date(evaluation.stages.cashSubmittedAt).toISOString()
          : null,
        driver_cleared_at: evaluation.stages.driverClearedAt
          ? new Date(evaluation.stages.driverClearedAt).toISOString()
          : null,
        last_driver_validation_alert_at: lastDriverValidationAlertAt
          ? new Date(lastDriverValidationAlertAt).toISOString()
          : null,
        driver_validation_alert_count: driverValidationAlertCount,
        last_deposit_summary_alert_at: lastDepositSummaryAlertAt
          ? new Date(lastDepositSummaryAlertAt).toISOString()
          : null,
        deposit_summary_alert_count: depositSummaryAlertCount,
        cash_submission_status: dayClosure.submissionStatus,
        driver_check_status: evaluation.stages.driverCheckStatus,
        deposit_check_status: evaluation.stages.depositCheckStatus,
        final_submitted: dayClosureFinalSubmitted,
        final_submitted_at: dayClosureFinalSubmitted
          ? (stationRow?.final_submitted_at ?? stamp)
          : null,
      });

      // Persist stage clocks before any WhatsApp work so pending KPIs move even if a send throws.
      if (
        evaluation.stages.cashSubmittedAt != null
        || evaluation.stages.driverClearedAt != null
        || dayClosureFinalSubmitted
        || stationRow?.cash_submitted_at
        || stationRow?.driver_cleared_at
        || stationRow?.final_submitted
      ) {
        await upsertState({
          company_id: station.companyId,
          location_id: station.locationId,
          station_code: station.stationCode,
          business_date: businessDate,
          driver_id: COD_EOD_STATION_DRIVER_ID,
          driver_name: station.stationCode,
          expected_amount: round(Number(recon.expectedCash?.totalReceived) || 0),
          ...stationStageFields(),
          last_evaluated_at: stamp,
          updated_at: stamp,
        });
      }

      if (
        isOdCgWarRoomPaused({
          stationCode: station.stationCode,
          state: station.state,
          businessDate,
          testMode: params.testMode,
        })
      ) {
        continue;
      }

      const saveUnsentStatus = () => upsertState({
        company_id: station.companyId, location_id: station.locationId,
        station_code: station.stationCode, business_date: businessDate,
        driver_id: COD_EOD_STATION_DRIVER_ID, driver_name: station.stationCode,
        expected_amount: round(Number(recon.expectedCash?.totalReceived) || 0),
        ...stationStageFields(),
        rts_pending_count: evaluation.rtsCompletion.pendingCount,
        rts_complete: evaluation.rtsCompletion.available ? evaluation.rtsCompletion.complete : null,
        last_evaluated_at: stamp, updated_at: stamp,
      });
      // Keep the station KPIs current without falling back to an unrelated chat.
      if (!station.liveRoom && target !== COD_EOD_TESTING_GROUP_JID) {
        await saveUnsentStatus();
        summary.skipped++;
        continue;
      }
      const needsSend = Boolean(
        evaluation.incompleteDue.length
        || (evaluation.missing.due && evaluation.missing.rows.length)
        || evaluation.stages.driverValidationAlert.due
        || evaluation.stages.depositSummaryAlert.due
        || evaluation.rtsAlert.due
        || (evaluation.certificate.due && "payload" in evaluation.certificate),
      );
      // Same pattern as Final DSR: active station TLs only, @numbers in caption + WhatsApp mentions.
      const tl = needsSend
        ? await resolveActiveTlMentions(station.companyId, station.locationId, station.stationCode, businessDate)
        : { jids: [] as string[], tokens: [] as string[] };
      const mentionToken = tl.tokens.length ? tl.tokens.join(" ") : null;
      const mentionJids = tl.jids.length ? tl.jids : undefined;

      const messages:EodAlertMessage[] = [];
      if (evaluation.incompleteDue.length) {
        messages.push(formatIncompleteEntryAlert({
          stationCode: station.stationCode,
          businessDate,
          rows: evaluation.incompleteDue.map((row) => ({
            driverId: row.driverId,
            driverName: row.driverName,
            expectedAmount: row.expectedAmount,
            collectedAmount: row.collectedAmount,
            opsPulseStatus: row.opsPulseStatus,
            sccStatus: row.sccStatus,
            pendingRecon: row.pendingRecon,
            routeCompletedAt: row.routeCompletedAt,
          })),
          mentionToken,
        }));
      }
      if (evaluation.missing.due && evaluation.missing.rows.length) {
        messages.push(formatMissingSccAlert({
          stationCode: station.stationCode,
          businessDate,
          rows: evaluation.missing.rows,
          mentionToken,
        }));
      }
      if (evaluation.stages.driverValidationAlert.due && evaluation.stages.cashSubmittedAt != null) {
        messages.push(formatDriverValidationStageAlert({
          stationCode: station.stationCode,
          businessDate,
          waitingMinutes: "waitingMinutes" in evaluation.stages.driverValidationAlert
            ? Number(evaluation.stages.driverValidationAlert.waitingMinutes) || 30
            : 30,
          cashSubmittedAt: evaluation.stages.cashSubmittedAt,
          mentionToken,
        }));
      }
      if (evaluation.stages.depositSummaryAlert.due && evaluation.stages.driverClearedAt != null) {
        messages.push(formatDepositSummaryStageAlert({
          stationCode: station.stationCode,
          businessDate,
          waitingMinutes: "waitingMinutes" in evaluation.stages.depositSummaryAlert
            ? Number(evaluation.stages.depositSummaryAlert.waitingMinutes) || 30
            : 30,
          driverClearedAt: evaluation.stages.driverClearedAt,
          depositCheckStatus: evaluation.stages.depositCheckStatus,
          mentionToken,
        }));
      }
      if (evaluation.rtsAlert.due) {
        messages.push(formatRtsPendingAlert({
          stationCode: station.stationCode,
          businessDate,
          pendingCount: evaluation.rtsAlert.pendingCount,
          pendingValue: evaluation.rtsCompletion.pendingValue,
          mentionToken,
        }));
      }
      if (evaluation.certificate.due && "payload" in evaluation.certificate) {
        messages.push(formatEodCertificateAlert({
          stationCode: station.stationCode,
          businessDate,
          dueTime: station.driverReconDueTime || "21:00",
          summary: evaluation.certificate.payload,
          mentionToken,
        }));
      }

      if (messages.length) {
        const message = combineClosingAlerts(station.stationCode, messages, mentionToken);
        const post = async () => {
          const body = await eodAlertSendBody(message, params.testMode);
          await sendWhatsApp({
            companyId: station.companyId, to: target,
            clientRef: `eod-close-${station.stationCode}-${businessDate}-${Math.floor(now.getTime()/900000)}${params.testMode ? "-t" : ""}`,
            mentions: mentionJids, ...body,
          });
        };
        const room = {
          company:station.companyId, location:station.locationId,
          group:station.groupId, day:businessDate,
        };
        if (target === COD_EOD_TESTING_GROUP_JID) await post();
        else if (evaluation.urgentMissing || evaluation.certificate.due) {
          await post();
          await recordPriorityPost(reportBotDb(), room, "closing");
        } else {
          try {
            await deliverRoomReminder(reportBotDb(), room, "closing", post);
          } catch(error) {
            if (!(error instanceof RoomBusy)) throw error;
            summary.skipped++;
            if(params.debugMode) summary.debug.push({station:station.stationCode, deferred:error.message});
            await saveUnsentStatus();
            continue;
          }
        }
        summary.sent++;
      }
      // Update each individual counter only after the combined message is acknowledged.
      if (evaluation.incompleteDue.length) {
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
      if (evaluation.stages.driverValidationAlert.due && evaluation.stages.cashSubmittedAt != null) {
        lastDriverValidationAlertAt = now.getTime();
        driverValidationAlertCount += 1;
      }
      if (evaluation.stages.depositSummaryAlert.due && evaluation.stages.driverClearedAt != null) {
        lastDepositSummaryAlertAt = now.getTime();
        depositSummaryAlertCount += 1;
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
        ...stationStageFields(),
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
