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
  /** Live COD money — filled by applyLiveCashOverlays (defaults 0 until overlaid). */
  totalExpected: number;
  totalCollected: number;
  shortExcess: number;
  cashEntryCount: number;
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

export type CodEodCashEntryRow = {
  location_id: string;
  station_code?: string | null;
  expected_amount?: number | string | null;
  collected_amount?: number | string | null;
};

export type CodEodNetworkTotals = {
  totalExpected: number;
  totalCollected: number;
  shortExcess: number;
  incomplete: number;
  missingScc: number;
  waitingGrace: number;
  driverValidationPending: number;
  depositSummaryPending: number;
  rtsPending: number;
  certificates: number;
  cashEntryCount: number;
  stationCount: number;
};

function roundMoney(value: number) {
  return Number((Number(value) || 0).toFixed(2));
}

function alertStateExpected(station: CodEodStationSummary) {
  return roundMoney(station.drivers.reduce((sum, row) => sum + (Number(row.expectedAmount) || 0), 0));
}

function emptyMoneyFields(station: CodEodStationSummary): CodEodStationSummary {
  const expected = alertStateExpected(station);
  return {
    ...station,
    totalExpected: expected,
    totalCollected: 0,
    shortExcess: roundMoney(0 - expected),
    cashEntryCount: 0,
  };
}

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

    const driversExpected = roundMoney(
      drivers.reduce((sum, row) => sum + (Number(row.expectedAmount) || 0), 0),
    );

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
      // Default to Amazon alert-state expected until applyLiveCashOverlays runs.
      totalExpected: driversExpected,
      totalCollected: 0,
      shortExcess: roundMoney(0 - driversExpected),
      cashEntryCount: 0,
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

/** Empty station shell used when cash exists before the first EOD evaluation. */
export function emptyCodEodStationShell(locationId: string, stationCode: string): CodEodStationSummary {
  return {
    locationId,
    stationCode,
    incomplete: 0,
    missingScc: 0,
    waitingGrace: 0,
    completed: 0,
    rtsPending: null,
    rtsComplete: null,
    certificateSent: false,
    cashSubmitted: false,
    driverCleared: false,
    depositCleared: false,
    finalSubmitted: false,
    driverValidationPending: false,
    depositSummaryPending: false,
    cashSubmittedAt: null,
    driverClearedAt: null,
    cashSubmissionStatus: null,
    driverCheckStatus: null,
    depositCheckStatus: null,
    lastEvaluatedAt: null,
    totalExpected: 0,
    totalCollected: 0,
    shortExcess: 0,
    cashEntryCount: 0,
    drivers: [],
  };
}

function aggregateCashByLocation(cashRows: CodEodCashEntryRow[]) {
  type Acc = { expected: number; collected: number; count: number; stationCode: string };
  const byLocation = new Map<string, Acc>();
  for (const row of cashRows) {
    const locationId = String(row.location_id ?? "").trim();
    if (!locationId) continue;
    const current = byLocation.get(locationId) ?? {
      expected: 0,
      collected: 0,
      count: 0,
      stationCode: String(row.station_code ?? "").trim().toUpperCase(),
    };
    current.expected += Number(row.expected_amount) || 0;
    current.collected += Number(row.collected_amount) || 0;
    current.count += 1;
    if (!current.stationCode) {
      current.stationCode = String(row.station_code ?? "").trim().toUpperCase();
    }
    byLocation.set(locationId, current);
  }
  return byLocation;
}

/**
 * Include stations that already have cash entries but no cod_eod_alert_state yet,
 * so live money KPIs appear before the first evaluation/cron run.
 */
export function mergeCashOnlyStations(
  stations: CodEodStationSummary[],
  cashRows: CodEodCashEntryRow[],
): CodEodStationSummary[] {
  if (!cashRows.length) return stations;
  const known = new Set(stations.map((row) => row.locationId));
  const extras: CodEodStationSummary[] = [];
  for (const [locationId, cash] of aggregateCashByLocation(cashRows)) {
    if (known.has(locationId) || !cash.stationCode) continue;
    extras.push(emptyCodEodStationShell(locationId, cash.stationCode));
  }
  if (!extras.length) return stations;
  return [...stations, ...extras].sort((a, b) => a.stationCode.localeCompare(b.stationCode));
}

/**
 * Overlay saved executive-reconciliation cash onto station summaries.
 * Collected always comes from saved rows. Expected keeps Amazon alert-state dues
 * when evaluation exists so partial cash entry cannot understate remaining COD;
 * falls back to saved expected when there is no Amazon expected yet.
 */
export function applyLiveCashOverlays(
  stations: CodEodStationSummary[],
  cashRows: CodEodCashEntryRow[],
): CodEodStationSummary[] {
  if (!stations.length) return stations;

  const byLocation = aggregateCashByLocation(cashRows);

  return stations.map((station) => {
    const cash = byLocation.get(station.locationId);
    const amazonExpected = alertStateExpected(station);
    if (!cash || cash.count === 0) return emptyMoneyFields(station);
    const savedExpected = roundMoney(cash.expected);
    const totalCollected = roundMoney(cash.collected);
    const totalExpected = amazonExpected > 0.01
      ? roundMoney(Math.max(amazonExpected, savedExpected))
      : savedExpected;
    return {
      ...station,
      totalExpected,
      totalCollected,
      shortExcess: roundMoney(totalCollected - totalExpected),
      cashEntryCount: cash.count,
    };
  });
}

type CodEodTotalsInput = {
  totalExpected?: number | null;
  totalCollected?: number | null;
  shortExcess?: number | null;
  incomplete?: number | null;
  missingScc?: number | null;
  waitingGrace?: number | null;
  driverValidationPending?: boolean | null;
  depositSummaryPending?: boolean | null;
  rtsPending?: number | null;
  certificateSent?: boolean | null;
  cashEntryCount?: number | null;
};

/** Network money + stage totals for the permission-scoped station list only. */
export function summarizeCodEodNetworkTotals(stations: CodEodTotalsInput[]): CodEodNetworkTotals {
  return {
    totalExpected: roundMoney(stations.reduce((sum, row) => sum + (Number(row.totalExpected) || 0), 0)),
    totalCollected: roundMoney(stations.reduce((sum, row) => sum + (Number(row.totalCollected) || 0), 0)),
    shortExcess: roundMoney(stations.reduce((sum, row) => sum + (Number(row.shortExcess) || 0), 0)),
    incomplete: stations.reduce((sum, row) => sum + (Number(row.incomplete) || 0), 0),
    missingScc: stations.reduce((sum, row) => sum + (Number(row.missingScc) || 0), 0),
    waitingGrace: stations.reduce((sum, row) => sum + (Number(row.waitingGrace) || 0), 0),
    driverValidationPending: stations.filter((row) => row.driverValidationPending).length,
    depositSummaryPending: stations.filter((row) => row.depositSummaryPending).length,
    rtsPending: stations.reduce((sum, row) => sum + (row.rtsPending ?? 0), 0),
    certificates: stations.filter((row) => row.certificateSent).length,
    cashEntryCount: stations.reduce((sum, row) => sum + (Number(row.cashEntryCount) || 0), 0),
    stationCount: stations.length,
  };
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
  // Cash-only / empty shells before the first evaluation stay "Not evaluated"
  // instead of looking like an in-progress EOD day.
  if (
    !station.lastEvaluatedAt
    && !station.cashSubmitted
    && station.waitingGrace === 0
    && station.rtsPending == null
  ) {
    return "unavailable";
  }
  if (!station.cashSubmitted || !station.driverCleared || !station.finalSubmitted) return "waiting";
  if (station.waitingGrace > 0) return "waiting";
  if (station.finalSubmitted && station.rtsComplete === true) return "clear";
  if (station.certificateSent && station.rtsComplete === true) return "clear";
  if (station.lastEvaluatedAt) return "waiting";
  return "unavailable";
}
