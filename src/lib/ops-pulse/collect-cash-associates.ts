import type {
  CashReconAssociate,
  CashReconDriver,
  CashReconPendingBreakdown
} from "./cash-recon-types.ts";
import {
  associateNamesMatch,
  requiresManualDriverName
} from "./cash-recon-types.ts";

export type CollectCashAssociateOption = {
  name: string;
  providerEmployeeId: string;
  tasId?: string | null;
  shipmentType: string;
  /** Prefill for Expected COD — from cash-recon paymentInfo.expected when matched. */
  pendingAmount: number;
  expectedAmount: number;
  pendingRecon: number;
  breakdown: CashReconPendingBreakdown[];
  /** Unmapped Amazon driver (tasId only) — ops must type employee name before save. */
  requiresManualName?: boolean;
  /** Ageing driver not in getDrivers but name resolved from workforce. */
  mappedFromWorkforce?: boolean;
  /** True when the associate came from the station DB shipment roster. */
  fromStationDb?: boolean;
};

export function manualOtherAssociateOption(): CollectCashAssociateOption {
  return {
    name: "Other",
    providerEmployeeId: "__other__",
    tasId: null,
    shipmentType: "Manual entry",
    pendingAmount: 0,
    expectedAmount: 0,
    pendingRecon: 0,
    breakdown: [],
    requiresManualName: true
  };
}

export function mapMissingFromDerToOptions(
  apiMissing: CashReconAssociate[]
): CollectCashAssociateOption[] {
  return apiMissing
    .filter((row) => String(row.providerEmployeeId ?? "").trim().toLowerCase() !== "__other__")
    .map((row) => {
      const employeeId = String(row.employeeId ?? "").trim();
      const fallbackId = String(row.providerEmployeeId ?? "").trim();
      const providerEmployeeId = employeeId && employeeId !== "0" ? employeeId : fallbackId;
      const tasId = String(row.tasId ?? "").trim() || null;
      const rawName = String(row.displayName || row.name || "").trim();
      const shipmentType = row.shipmentType || "Cash recon worker";
      const mappedFromWorkforce = row.mappedFromWorkforce === true
        || shipmentType.toLowerCase().includes("workforce");
      const requiresManualName = requiresManualDriverName({
        name: rawName,
        shipmentType,
        employeeId,
        mappedFromWorkforce
      });
      const name = requiresManualName && providerEmployeeId && /^Unmapped driver/i.test(rawName)
        ? `Unmapped · ${providerEmployeeId}`
        : rawName;
      return {
        name,
        providerEmployeeId,
        tasId,
        shipmentType,
        pendingAmount: Number(row.expected) || 0,
        expectedAmount: Number(row.expected) || 0,
        pendingRecon: Number(row.pendingRecon) || 0,
        breakdown: Array.isArray(row.breakdown) ? row.breakdown : [],
        requiresManualName,
        mappedFromWorkforce,
        fromStationDb: false
      } satisfies CollectCashAssociateOption;
    })
    .filter((row) => row.providerEmployeeId && row.name);
}

export function identityIdsForAssociate(
  row: { providerEmployeeId: string; tasId?: string | null; name?: string },
  drivers: CashReconDriver[]
): Set<string> {
  const ids = new Set<string>();
  const id = String(row.providerEmployeeId ?? "").trim().toUpperCase();
  if (id && id !== "__OTHER__") ids.add(id);
  const rowTasId = String(row.tasId ?? "").trim().toUpperCase();
  if (rowTasId && rowTasId !== "__OTHER__") ids.add(rowTasId);
  const name = String(row.name ?? "").trim();
  for (const driver of drivers) {
    const employeeId = String(driver.employeeId ?? "").trim().toUpperCase();
    const tasId = String(driver.tasId ?? "").trim().toUpperCase();
    const idHit = Boolean(id && (employeeId === id || tasId === id))
      || Boolean(rowTasId && (employeeId === rowTasId || tasId === rowTasId));
    const nameHit = Boolean(name) && associateNamesMatch(name, String(driver.driverName ?? ""));
    if (!idHit && !nameHit) continue;
    if (employeeId) ids.add(employeeId);
    if (tasId) ids.add(tasId);
  }
  return ids;
}

function isDuplicateAssociate(
  candidate: CollectCashAssociateOption,
  existing: CollectCashAssociateOption[],
  drivers: CashReconDriver[]
): boolean {
  const candidateIds = identityIdsForAssociate(candidate, drivers);
  return existing.some((row) => {
    const existingIds = identityIdsForAssociate(row, drivers);
    for (const id of candidateIds) {
      if (existingIds.has(id)) return true;
    }
    return associateNamesMatch(candidate.name, row.name);
  });
}

function isSavedAssociate(
  row: CollectCashAssociateOption,
  savedIdSet: Set<string>,
  drivers: CashReconDriver[]
): boolean {
  if (!savedIdSet.size) return false;
  const ids = identityIdsForAssociate(row, drivers);
  for (const id of ids) {
    if (savedIdSet.has(id)) return true;
  }
  return false;
}

/**
 * Combines station DB associates with all non-"Other" cash-recon / workforce / unmapped
 * associates into a single deduplicated Collect cash list, ordered so unsaved drivers with
 * expected COD > 0 appear first.
 */
export function mergeCollectCashAssociates(params: {
  enriched: CollectCashAssociateOption[];
  apiMissingFromDer: CashReconAssociate[];
  drivers: CashReconDriver[];
  savedProviderIds?: string[];
}): CollectCashAssociateOption[] {
  const { enriched, apiMissingFromDer, drivers, savedProviderIds = [] } = params;
  const merged: CollectCashAssociateOption[] = enriched.map((row) => ({
    ...row,
    fromStationDb: row.fromStationDb ?? true
  }));

  const extras = mapMissingFromDerToOptions(apiMissingFromDer);
  for (const extra of extras) {
    if (isDuplicateAssociate(extra, merged, drivers)) continue;
    merged.push(extra);
  }

  const savedIdSet = new Set(
    savedProviderIds.map((id) => String(id ?? "").trim().toUpperCase()).filter(Boolean)
  );

  return merged.sort((a, b) => {
    const aSaved = isSavedAssociate(a, savedIdSet, drivers) ? 1 : 0;
    const bSaved = isSavedAssociate(b, savedIdSet, drivers) ? 1 : 0;
    if (aSaved !== bSaved) return aSaved - bSaved;

    const aHasExpected = Number(a.expectedAmount) > 0.01 ? 0 : 1;
    const bHasExpected = Number(b.expectedAmount) > 0.01 ? 0 : 1;
    if (aHasExpected !== bHasExpected) return aHasExpected - bHasExpected;

    if (aHasExpected === 0 && bHasExpected === 0) {
      const diff = (Number(b.expectedAmount) || 0) - (Number(a.expectedAmount) || 0);
      if (Math.abs(diff) >= 0.01) return diff;
    }

    const aDb = a.fromStationDb ? 0 : 1;
    const bDb = b.fromStationDb ? 0 : 1;
    if (aDb !== bDb) return aDb - bDb;

    return a.name.localeCompare(b.name, "en-IN", { sensitivity: "base" });
  });
}

/**
 * Picks which associates "Add all drivers" should populate:
 * - Never includes "__other__" or already-saved associates.
 * - Prefers unsaved associates with expectedAmount > 0 when any exist (avoids spawning
 *   dozens of Rs 0 cards from the full Amazon station driver roster).
 * - Falls back to unsaved station DB associates when no associate has expected > 0.
 */
export function selectAssociatesForAddAll(
  associates: CollectCashAssociateOption[],
  savedProviderIds: string[]
): CollectCashAssociateOption[] {
  const savedSet = new Set(
    savedProviderIds.map((id) => String(id ?? "").trim().toUpperCase()).filter(Boolean)
  );
  const eligible = associates.filter((row) => {
    const id = row.providerEmployeeId.trim().toUpperCase();
    const tasId = String(row.tasId ?? "").trim().toUpperCase();
    if (!id || id === "__OTHER__") return false;
    if (savedSet.has(id)) return false;
    if (tasId && savedSet.has(tasId)) return false;
    return true;
  });
  if (!eligible.length) return [];

  const withExpected = eligible.filter((row) => Number(row.expectedAmount) > 0.01);
  if (withExpected.length) return withExpected;

  const fromDb = eligible.filter((row) => row.fromStationDb);
  if (fromDb.length) return fromDb;

  return eligible;
}
