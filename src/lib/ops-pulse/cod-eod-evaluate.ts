import { istMinutes, normalizeDriverId, normalizeDriverKey, parseHhMm, round } from "./cod-eod-core.ts";
import { incompleteEntryAlert, opsPulseStatusForDriver, type OpsPulseEntryRow } from "./cod-eod-incomplete.ts";
import { missingFromSccDrivers, missingSccAlert, sccStatusForAssociate, type MissingSccCandidate } from "./cod-eod-missing-scc.ts";
import { resolveRouteCompletedAt, routeGraceEndsAt } from "./cod-eod-route-clock.ts";
import { regionForStation } from "./station-board-regions.ts";
import { rtsPendingAlert, rtsStationCompletion } from "./cod-eod-rts.ts";
import { COD_EOD_CERTIFICATE_CUTOFF_MINUTES, eodCertificateReady, type DenominationCounts } from "./cod-eod-certificate.ts";
import {
  depositSummaryStageAlert,
  driverValidationStageAlert,
  isDriverCleared,
  rememberStageTimestamp,
} from "./cod-eod-stages.ts";
import type { RtsRow } from "./rts-report.ts";

export type CodEodJourneyInput = {
  driverId: string;
  closed: boolean;
  lastStopAt: number | null;
};

export type CodEodAssociateInput = {
  providerEmployeeId: string;
  name: string;
  expected: number;
  pendingRecon: number;
};

export type CodEodStoredDriverState = {
  driverId: string;
  routeCompletedAt: number | null;
  lastIncompleteAlertAt: number | null;
  incompleteAlertCount?: number;
  missingSccAlertedAt: number | null;
};

export function buildEodDriverRows(params: {
  associates: CodEodAssociateInput[];
  expectedByDriver: MissingSccCandidate[];
  entries: OpsPulseEntryRow[];
  journeys: CodEodJourneyInput[];
  stored: CodEodStoredDriverState[];
  nowMs: number;
}) {
  const journeyById = new Map(params.journeys.map((j) => [normalizeDriverKey(j.driverId), j]));
  const storedById = new Map(params.stored.map((s) => [normalizeDriverKey(s.driverId), s]));
  const missingIds = new Set(missingFromSccDrivers(params.expectedByDriver).map((r) => normalizeDriverKey(r.driverId)));

  const byId = new Map<string, {
    driverId: string;
    driverName: string;
    expectedAmount: number;
    pendingRecon: number;
    foundOnRoster: boolean;
  }>();

  for (const row of params.associates) {
    const driverId = normalizeDriverId(row.providerEmployeeId);
    if (!driverId || driverId === "__other__") continue;
    const key = normalizeDriverKey(driverId);
    const expected = round(Number(row.expected) || 0);
    const pending = round(Number(row.pendingRecon) || 0);
    const existing = byId.get(key);
    if (existing) {
      existing.expectedAmount = round(existing.expectedAmount + expected);
      existing.pendingRecon = round(Math.max(existing.pendingRecon, pending));
      continue;
    }
    byId.set(key, {
      driverId,
      driverName: row.name || driverId,
      expectedAmount: expected,
      pendingRecon: pending,
      foundOnRoster: true,
    });
  }

  for (const row of params.expectedByDriver) {
    if (row.isAccessPoint) continue;
    const amount = round(Number(row.amount) || 0);
    if (!(amount > 0.01)) continue;
    const driverId = normalizeDriverId(row.driverId || row.tasId || "");
    const key = normalizeDriverKey(driverId || row.driverName || `amt:${amount}`);
    const existing = byId.get(key);
    if (existing) {
      if (!(existing.expectedAmount > 0.01)) existing.expectedAmount = amount;
      if (row.driverName && (!existing.driverName || existing.driverName.startsWith("Unmapped"))) {
        existing.driverName = row.driverName;
      }
      continue;
    }
    byId.set(key, {
      driverId: driverId || key,
      driverName: String(row.driverName || "").trim() || (driverId ? `Unmapped driver (${driverId})` : "Unmapped driver"),
      expectedAmount: amount,
      pendingRecon: 0,
      foundOnRoster: row.mappedToActiveDriver === true,
    });
  }

  return [...byId.values()]
    .filter((row) => row.expectedAmount > 0.01 || missingIds.has(normalizeDriverKey(row.driverId)))
    .map((row) => {
      const key = normalizeDriverKey(row.driverId);
      const journey = journeyById.get(key);
      const stored = storedById.get(key);
      const routeCompletedAt = resolveRouteCompletedAt({
        previouslyStored: stored?.routeCompletedAt ?? null,
        closed: !!journey?.closed,
        lastStopAt: journey?.lastStopAt ?? null,
        firstSeenAt: params.nowMs,
      });
      const opsPulseStatus = opsPulseStatusForDriver(row.driverId, params.entries, row.expectedAmount);
      const entry = params.entries.find((e) => String(e.providerEmployeeId ?? "").trim().toUpperCase() === key);
      const collectedAmount = entry?.collectedAmount == null ? null : round(Number(entry.collectedAmount) || 0);
      const sccStatus = sccStatusForAssociate({
        pendingRecon: row.pendingRecon,
        foundOnRoster: row.foundOnRoster,
        missingFromScc: missingIds.has(key),
      });
      const incomplete = incompleteEntryAlert({
        expectedAmount: row.expectedAmount,
        opsPulseStatus,
        routeCompletedAt,
        nowMs: params.nowMs,
        lastAlertAt: stored?.lastIncompleteAlertAt ?? null,
        alertCount: stored?.incompleteAlertCount,
      });
      return {
        ...row,
        collectedAmount,
        opsPulseStatus,
        sccStatus,
        routeCompletedAt,
        graceEndsAt: routeGraceEndsAt(routeCompletedAt),
        incomplete,
        missingSccAlertedAt: stored?.missingSccAlertedAt ?? null,
      };
    })
    .sort((a, b) => a.driverName.localeCompare(b.driverName));
}

export function evaluateStationEod(params: {
  associates: CodEodAssociateInput[];
  expectedByDriver: MissingSccCandidate[];
  entries: OpsPulseEntryRow[];
  journeys: CodEodJourneyInput[];
  storedDrivers: CodEodStoredDriverState[];
  storedStation: {
    lastRtsAlertAt: number | null;
    eodCertificateSentAt: number | null;
    cashSubmittedAt: number | null;
    driverClearedAt: number | null;
    lastDriverValidationAlertAt: number | null;
    lastDepositSummaryAlertAt: number | null;
    driverValidationAlertCount?: number;
    depositSummaryAlertCount?: number;
  };
  rtsVersion: number | null | undefined;
  rtsRows: RtsRow[];
  denominationRows: DenominationCounts[];
  expectedCashTotal: number;
  dayClosureFinalSubmitted: boolean;
  /** Live cash-sheet submit timestamp from day closure (null if draft / not submitted). */
  cashSubmittedAtLive: number | null;
  /** Day-closure submission_status — non-Draft keeps a prior cash stamp if the snapshot briefly fails to parse. */
  cashSubmissionStatus?: string | null;
  driverCheckStatus: string | null | undefined;
  depositCheckStatus: string | null | undefined;
  driverReconDueTime: string | null | undefined;
  now: Date;
}) {
  const nowMs = params.now.getTime();
  const drivers = buildEodDriverRows({
    associates: params.associates,
    expectedByDriver: params.expectedByDriver,
    entries: params.entries,
    journeys: params.journeys,
    stored: params.storedDrivers,
    nowMs,
  });

  const driverCleared = isDriverCleared(params.driverCheckStatus);
  const cashStatus = String(params.cashSubmissionStatus ?? "").trim();
  const cashStillSubmitted = params.cashSubmittedAtLive != null
    || (cashStatus !== "" && cashStatus !== "Draft" && params.storedStation.cashSubmittedAt != null);
  const cashSubmittedAt = rememberStageTimestamp({
    stillTrue: cashStillSubmitted,
    previouslyStored: params.storedStation.cashSubmittedAt,
    nowMs: params.cashSubmittedAtLive ?? params.storedStation.cashSubmittedAt ?? nowMs,
  });
  // Prefer the live submit clock when present so 30m grace starts from actual submit.
  const cashSubmittedClock = params.cashSubmittedAtLive ?? cashSubmittedAt;
  const driverClearedAt = rememberStageTimestamp({
    stillTrue: driverCleared,
    previouslyStored: params.storedStation.driverClearedAt,
    nowMs,
  });

  // Once the station cash sheet is submitted, move nags to stage alerts (driver → deposit).
  const openEntries = params.dayClosureFinalSubmitted || cashSubmittedClock != null
    ? []
    : drivers.filter((d) => d.incomplete.due);
  const missingCandidates = missingFromSccDrivers(params.expectedByDriver);
  const alreadyAlerted = new Set(
    drivers
      .filter((d) => d.missingSccAlertedAt != null)
      .map((d) => normalizeDriverKey(d.driverId))
  );
  // Also treat previously alerted missing IDs from stored rows even if not in current associate list.
  for (const stored of params.storedDrivers) {
    if (stored.missingSccAlertedAt != null) alreadyAlerted.add(normalizeDriverKey(stored.driverId));
  }
  const freshMissing = missingSccAlert({ candidates: missingCandidates, alreadyAlertedIds: alreadyAlerted });

  const driverValidationAlert = driverValidationStageAlert({
    cashSubmittedAt: cashSubmittedClock,
    driverCleared,
    finalSubmitted: params.dayClosureFinalSubmitted,
    nowMs,
    lastAlertAt: params.storedStation.lastDriverValidationAlertAt,
    alertCount: params.storedStation.driverValidationAlertCount,
  });
  const depositSummaryAlert = depositSummaryStageAlert({
    driverClearedAt,
    driverCleared,
    finalSubmitted: params.dayClosureFinalSubmitted,
    nowMs,
    lastAlertAt: params.storedStation.lastDepositSummaryAlertAt,
    alertCount: params.storedStation.depositSummaryAlertCount,
  });

  const rtsCompletion = rtsStationCompletion({ rtsVersion: params.rtsVersion, rows: params.rtsRows });
  const deadline = parseHhMm(params.driverReconDueTime);
  const minutes = istMinutes(params.now);
  const reconDueReached = deadline != null && minutes >= deadline;
  const rtsAlert = rtsPendingAlert({
    completion: rtsCompletion,
    reconDueReached,
    nowMs,
    lastAlertAt: params.storedStation.lastRtsAlertAt,
  });
  const certificate = eodCertificateReady({
    now: params.now,
    driverReconDueTime: params.driverReconDueTime,
    alreadySentAt: params.storedStation.eodCertificateSentAt,
    expectedCashTotal: params.expectedCashTotal,
    denominationRows: params.denominationRows,
    dayClosureFinalSubmitted: params.dayClosureFinalSubmitted,
    rtsComplete: rtsCompletion.available ? rtsCompletion.complete : null,
  });

  // A route finishing or a new SCC mismatch can otherwise generate another
  // room-wide alert every 15 minutes, even when each DA is alerted only once.
  // Batch by station and topic, using only acknowledged timestamps. Rebuild
  // from live evidence each tick so corrections disappear before delivery.
  const recent = (field: "missingSccAlertedAt" | "lastIncompleteAlertAt") =>
    params.storedDrivers.some(row => {
      const at = row[field];
      return at != null && at <= nowMs && nowMs - at < 60 * 60_000;
    });
  const closing = (deadline != null && minutes >= deadline - 30)
    || minutes >= COD_EOD_CERTIFICATE_CUTOFF_MINUTES;
  const firstMissing = !params.storedDrivers.some(row => row.missingSccAlertedAt != null);
  const urgentMissing = freshMissing.due && (firstMissing || closing);
  const otherAction = driverValidationAlert.due || depositSummaryAlert.due
    || rtsAlert.due || certificate.due;
  const sendBatch = closing || otherAction || urgentMissing
    || (freshMissing.due && !recent("missingSccAlertedAt"))
    || (openEntries.length > 0 && !recent("lastIncompleteAlertAt"));
  // Include any other newly due rows on the same card. Never acknowledge
  // withheld rows, and never override the per-DA two-hour follow-up rule.
  const incompleteDue = sendBatch ? openEntries : [];
  const missing = !sendBatch && freshMissing.due
    ? { due: false as const, reason: "Waiting for the next station cash summary.", rows: [] }
    : freshMissing;

  return {
    drivers,
    incompleteDue,
    missing,
    urgentMissing,
    stages: {
      cashSubmittedAt: cashSubmittedClock,
      driverCleared,
      driverClearedAt,
      driverCheckStatus: params.driverCheckStatus ?? null,
      depositCheckStatus: params.depositCheckStatus ?? null,
      driverValidationAlert,
      depositSummaryAlert,
    },
    rtsCompletion,
    rtsAlert,
    certificate,
    reconDueReached,
  };
}

/** OD & CG war rooms start receiving live EOD WhatsApp alerts from this business date onwards. */
export const OD_CG_EOD_WAR_ROOM_RESUME_DATE = "2026-12-11";

export function isOdCgStation(stationCode: string, state?: string | null): boolean {
  if (regionForStation(stationCode) === "ODCG") return true;
  const normalizedState = String(state ?? "").trim().toLowerCase();
  return normalizedState === "odisha"
    || normalizedState === "orissa"
    || normalizedState === "chhattisgarh"
    || normalizedState === "od"
    || normalizedState === "cg";
}

export function isOdCgWarRoomPaused(params: {
  stationCode: string;
  state?: string | null;
  businessDate: string;
  testMode?: boolean;
}): boolean {
  if (params.testMode) return false;
  if (!isOdCgStation(params.stationCode, params.state)) return false;
  return String(params.businessDate ?? "").trim() < OD_CG_EOD_WAR_ROOM_RESUME_DATE;
}
