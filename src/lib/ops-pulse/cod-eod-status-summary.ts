import { COD_EOD_STATION_DRIVER_ID } from "./cod-eod-core.ts";
import { isDepositCleared, isDriverCleared } from "./cod-eod-stages.ts";

export type CodEodAlertStateRow = {
  location_id: string;
  station_code: string;
  driver_id: string | null;
  driver_name?: string | null;
  expected_amount?: number | string | null;
  route_completed_at?: string | null;
  grace_ends_at?: string | null;
  ops_pulse_status?: string | null;
  scc_status?: string | null;
  last_incomplete_alert_at?: string | null;
  incomplete_alert_count?: number | null;
  missing_scc_alerted_at?: string | null;
  rts_pending_count?: number | null;
  rts_complete?: boolean | null;
  eod_certificate_sent_at?: string | null;
  last_evaluated_at?: string | null;
  cash_submitted_at?: string | null;
  driver_cleared_at?: string | null;
  cash_submission_status?: string | null;
  driver_check_status?: string | null;
  deposit_check_status?: string | null;
  final_submitted?: boolean | null;
  final_submitted_at?: string | null;
};

export type CodEodStationSummary = {
  locationId: string;
  stationCode: string;
  incomplete: number;
  missingScc: number;
  waitingGrace: number;
  completed: number;
  rtsPending: number | null;
  rtsComplete: boolean | null;
  certificateSent: boolean;
  cashSubmitted: boolean;
  driverCleared: boolean;
  depositCleared: boolean;
  finalSubmitted: boolean;
  driverValidationPending: boolean;
  depositSummaryPending: boolean;
  cashSubmittedAt: string | null;
  driverClearedAt: string | null;
  cashSubmissionStatus: string | null;
  driverCheckStatus: string | null;
  depositCheckStatus: string | null;
  lastEvaluatedAt: string | null;
  drivers: Array<{
    driverId: string;
    driverName: string | null;
    expectedAmount: number;
    opsPulseStatus: string | null;
    /** Display label: Missing → Pending for war-room/UI clarity. */
    opsPulseLabel: string | null;
    sccStatus: string | null;
    routeCompletedAt: string | null;
    graceEndsAt: string | null;
    incompleteAlertCount: number;
    cashSheetPending: boolean;
  }>;
};

function opsPulseLabel(status: string | null | undefined) {
  const value = String(status ?? "").trim();
  if (!value || value === "Missing") return "Pending";
  return value;
}

/**
 * Aggregate cron alert-state rows into station summaries.
 * Cash-sheet incomplete/grace counts stop once the station cash sheet is submitted
 * (pending then moves to driver validation → deposit & summary).
 */
export function summarizeCodEodAlertState(rows: CodEodAlertStateRow[], nowMs = Date.now()): CodEodStationSummary[] {
  type Acc = {
    locationId: string;
    stationCode: string;
    station?: CodEodAlertStateRow;
    drivers: CodEodAlertStateRow[];
  };
  const byLocation = new Map<string, Acc>();

  for (const row of rows) {
    const locationId = row.location_id;
    const acc = byLocation.get(locationId) ?? {
      locationId,
      stationCode: row.station_code,
      drivers: [] as CodEodAlertStateRow[],
    };
    if (String(row.driver_id ?? "") === COD_EOD_STATION_DRIVER_ID) {
      acc.station = row;
      acc.stationCode = row.station_code || acc.stationCode;
    } else {
      acc.drivers.push(row);
    }
    byLocation.set(locationId, acc);
  }

  return [...byLocation.values()].map((acc) => {
    const stationRow = acc.station;
    const cashSubmitted = !!stationRow?.cash_submitted_at;
    const driverCleared = isDriverCleared(stationRow?.driver_check_status);
    const depositCleared = isDepositCleared(stationRow?.deposit_check_status);
    const finalSubmitted = !!stationRow?.final_submitted || !!stationRow?.final_submitted_at;

    let incomplete = 0;
    let waitingGrace = 0;
    let completed = 0;
    let missingScc = 0;

    const drivers = acc.drivers.map((row) => {
      const ops = String(row.ops_pulse_status ?? "");
      const graceEnds = row.grace_ends_at ? Date.parse(row.grace_ends_at) : null;
      const cashSheetPending = ops !== "Completed";
      // After cash submit, DA cash-sheet pending no longer counts as incomplete KPI —
      // the station has moved to driver-validation / deposit stages.
      if (!cashSubmitted) {
        if (ops === "Completed") completed += 1;
        else if (graceEnds != null && nowMs >= graceEnds) incomplete += 1;
        else if (row.route_completed_at) waitingGrace += 1;
      } else if (ops === "Completed") {
        completed += 1;
      }

      // Count live SCC status only — alert stamps must not keep a fixed DA in the KPI forever.
      if (String(row.scc_status ?? "") === "Missing from SCC") {
        missingScc += 1;
      }

      return {
        driverId: String(row.driver_id ?? ""),
        driverName: (row.driver_name as string | null) ?? null,
        expectedAmount: Number(row.expected_amount) || 0,
        opsPulseStatus: row.ops_pulse_status ?? null,
        opsPulseLabel: opsPulseLabel(row.ops_pulse_status),
        sccStatus: row.scc_status ?? null,
        routeCompletedAt: row.route_completed_at ?? null,
        graceEndsAt: row.grace_ends_at ?? null,
        incompleteAlertCount: Number(row.incomplete_alert_count) || 0,
        cashSheetPending,
      };
    });

    return {
      locationId: acc.locationId,
      stationCode: acc.stationCode,
      incomplete,
      missingScc,
      waitingGrace,
      completed,
      rtsPending: stationRow?.rts_pending_count == null ? null : Number(stationRow.rts_pending_count),
      rtsComplete: stationRow?.rts_complete == null ? null : !!stationRow.rts_complete,
      certificateSent: !!stationRow?.eod_certificate_sent_at,
      cashSubmitted,
      driverCleared,
      depositCleared,
      finalSubmitted,
      driverValidationPending: cashSubmitted && !driverCleared && !finalSubmitted,
      depositSummaryPending: cashSubmitted && driverCleared && !finalSubmitted,
      cashSubmittedAt: stationRow?.cash_submitted_at ?? null,
      driverClearedAt: stationRow?.driver_cleared_at ?? null,
      cashSubmissionStatus: stationRow?.cash_submission_status ?? null,
      driverCheckStatus: stationRow?.driver_check_status ?? null,
      depositCheckStatus: stationRow?.deposit_check_status ?? null,
      lastEvaluatedAt: stationRow?.last_evaluated_at
        ?? acc.drivers.map((row) => row.last_evaluated_at).filter(Boolean).sort().at(-1)
        ?? null,
      drivers,
    };
  }).sort((a, b) => a.stationCode.localeCompare(b.stationCode));
}

export type CodEodDayClosureOverlay = {
  locationId: string;
  submissionStatus?: string | null;
  cashSubmittedAtLive?: number | null;
  driverCheckStatus?: string | null;
  depositCheckStatus?: string | null;
  finalSubmitted?: boolean;
};

/**
 * Overlay live day-closure gates onto cron alert-state summaries so the EOD page
 * pending columns update as soon as Executive Reconciliation advances, without
 * waiting for the next 15-minute cron write.
 */
export function applyLiveDayClosureOverlays(
  stations: CodEodStationSummary[],
  overlays: CodEodDayClosureOverlay[],
): CodEodStationSummary[] {
  if (!overlays.length) return stations;
  const byLocation = new Map(overlays.map((row) => [row.locationId, row]));
  return stations.map((station) => {
    const live = byLocation.get(station.locationId);
    if (!live) return station;

    const liveStatus = String(live.submissionStatus ?? "").trim();
    const cashSubmitted = station.cashSubmitted
      || live.cashSubmittedAtLive != null
      || (liveStatus !== "" && liveStatus !== "Draft");
    const driverCheckStatus = live.driverCheckStatus ?? station.driverCheckStatus;
    const depositCheckStatus = live.depositCheckStatus ?? station.depositCheckStatus;
    const driverCleared = isDriverCleared(driverCheckStatus);
    const depositCleared = isDepositCleared(depositCheckStatus);
    const finalSubmitted = station.finalSubmitted || !!live.finalSubmitted;
    const cashSubmittedAt = station.cashSubmittedAt
      ?? (live.cashSubmittedAtLive != null ? new Date(live.cashSubmittedAtLive).toISOString() : null);

    return {
      ...station,
      cashSubmitted,
      driverCleared,
      depositCleared,
      finalSubmitted,
      cashSubmittedAt,
      cashSubmissionStatus: live.submissionStatus ?? station.cashSubmissionStatus,
      driverCheckStatus,
      depositCheckStatus,
      incomplete: cashSubmitted ? 0 : station.incomplete,
      waitingGrace: cashSubmitted ? 0 : station.waitingGrace,
      driverValidationPending: cashSubmitted && !driverCleared && !finalSubmitted,
      depositSummaryPending: cashSubmitted && driverCleared && !finalSubmitted,
    };
  });
}

export function toneForCodEodStation(station: {
  incomplete: number;
  missingScc: number;
  waitingGrace: number;
  rtsPending: number | null;
  rtsComplete: boolean | null;
  certificateSent: boolean;
  cashSubmitted?: boolean | null;
  driverCleared?: boolean | null;
  finalSubmitted?: boolean | null;
  lastEvaluatedAt: string | null;
}): "attention" | "waiting" | "clear" | "unavailable" {
  if (station.incomplete > 0 || station.missingScc > 0 || (station.rtsPending ?? 0) > 0) return "attention";
  if (!station.cashSubmitted || !station.driverCleared || !station.finalSubmitted) return "waiting";
  if (station.waitingGrace > 0) return "waiting";
  if (station.finalSubmitted && station.rtsComplete === true) return "clear";
  if (station.certificateSent && station.rtsComplete === true) return "clear";
  if (station.lastEvaluatedAt) return "waiting";
  return "unavailable";
}
