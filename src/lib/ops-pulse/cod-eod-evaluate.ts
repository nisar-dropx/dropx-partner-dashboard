import { normalizeDriverId, normalizeDriverKey, round } from "./cod-eod-core.ts";
import { incompleteEntryAlert, opsPulseStatusForDriver, type OpsPulseEntryRow } from "./cod-eod-incomplete.ts";
import { missingFromSccDrivers, missingSccAlert, sccStatusForAssociate, type MissingSccCandidate } from "./cod-eod-missing-scc.ts";
import { resolveRouteCompletedAt, routeGraceEndsAt } from "./cod-eod-route-clock.ts";
import { rtsPendingAlert, rtsStationCompletion } from "./cod-eod-rts.ts";
import { eodCertificateReady, type DenominationCounts } from "./cod-eod-certificate.ts";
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
      });
      return {
        ...row,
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
  };
  rtsVersion: number | null | undefined;
  rtsRows: RtsRow[];
  denominationRows: DenominationCounts[];
  expectedCashTotal: number;
  dayClosureFinalSubmitted: boolean;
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

  const incompleteDue = drivers.filter((d) => d.incomplete.due);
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
  const missing = missingSccAlert({ candidates: missingCandidates, alreadyAlertedIds: alreadyAlerted });

  const rtsCompletion = rtsStationCompletion({ rtsVersion: params.rtsVersion, rows: params.rtsRows });
  const dueMinutes = params.driverReconDueTime;
  const reconDueReached = (() => {
    const match = String(dueMinutes ?? "").trim().match(/^([01]\d|2[0-3]):([0-5]\d)/);
    if (!match) return false;
    const need = Number(match[1]) * 60 + Number(match[2]);
    const ist = new Date(nowMs + 330 * 60000);
    return ist.getUTCHours() * 60 + ist.getUTCMinutes() >= need;
  })();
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

  return {
    drivers,
    incompleteDue,
    missing,
    rtsCompletion,
    rtsAlert,
    certificate,
    reconDueReached,
  };
}
