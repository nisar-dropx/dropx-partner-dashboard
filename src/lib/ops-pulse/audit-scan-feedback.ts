import type { StockItem } from "./physical-audit-policy.ts";
import { auditShipmentHandling } from "./physical-audit-handling.ts";
import { eddVerificationFromLookup } from "./edd-verification.ts";
import type { TrackingLookupResult } from "./tracking-lookup.ts";
export type AuditScanTone = "success" | "error" | "queued" | "dispatch" | "hold" | "return" | "review";
export type AuditScanFeedback = { tone: AuditScanTone; message: string; handling?: StockItem["handling"]; sourceStatus?: string; updatedAt?: string | null; shipmentType?: string | null; value?: number | null; paymentMethod?: string | null };
type FoundAuditLookup = Extract<TrackingLookupResult, {status: "found"}> & {observedAt?: string};
export function mergeAuditLookup(previous: FoundAuditLookup | undefined, incoming: FoundAuditLookup): FoundAuditLookup {
  if (!previous || previous.trackingId !== incoming.trackingId) return incoming;
  const oldTime = Date.parse(previous.lastUpdatedTime || ""), newTime = Date.parse(incoming.lastUpdatedTime || "");
  const [latest, fallback] = Number.isFinite(oldTime) && (!Number.isFinite(newTime) || oldTime > newTime) ? [previous, incoming] : [incoming, previous];
  const validAmount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  return { ...latest, orderAmount: validAmount(latest.orderAmount) ? latest.orderAmount : validAmount(fallback.orderAmount) ? fallback.orderAmount : null,
    paymentMethod: latest.paymentMethod || fallback.paymentMethod };
}
export function auditPaymentLabel(value: string | null | undefined) {
  const code = (value || "").trim().toUpperCase().replace(/[ -]+/g, "_");
  return ["CASH", "COD", "PAY_ON_DELIVERY", "CASH_ON_DELIVERY"].includes(code) ? "COD"
    : ["PREPAY", "PREPAID"].includes(code) ? "Prepaid" : value?.trim() || "Payment type unavailable";
}
/** Detail enrichment cannot change scan reconciliation or promote an extra to expected. */
export function auditFeedbackWithLookup<T extends AuditScanFeedback & { tid: string }>(scan: T, data: (Extract<TrackingLookupResult, {status: "found"}> & { observedAt?: string }) | undefined, station: string): T {
  if (!data || data.trackingId !== scan.tid || !data.packageStatus) return scan;
  const state = data.packageStatus.trim().toUpperCase();
  const amount = typeof data.orderAmount === "number" && Number.isFinite(data.orderAmount) && data.orderAmount >= 0 ? data.orderAmount : null;
  const savedTime = Date.parse(scan.updatedAt || ""), lookupTime = Date.parse(data.lastUpdatedTime || "");
  // SCC history may lag the station census. Fill missing static details without
  // rolling back the fresher status or its parcel-handling instruction.
  if (Number.isFinite(savedTime) && (!Number.isFinite(lookupTime) || lookupTime < savedTime ||
    (lookupTime === savedTime && scan.sourceStatus && state !== scan.sourceStatus.trim().toUpperCase()))) {
    return { ...scan, value: scan.value ?? amount, paymentMethod: scan.paymentMethod || data.paymentMethod };
  }
  const row: StockItem = { tid: scan.tid, state, value: data.orderAmount, updatedAt: data.lastUpdatedTime, driverId: data.driverId || null,
    shipmentType: scan.shipmentType, kind: /^(IN_TRANSIT.*|OUT_FOR_DELIVERY|DEPARTED|ON_ROAD_WITH_DELIVERY_ASSOCIATE|.*PICKUP_DONE|DELIVERY_FAILED|DELIVERY_ATTEMPTED|UNDELIVERABLE)$/.test(state) ? "route" : "expected" };
  const checkedAt = data.observedAt || new Date().toISOString();
  const handling = data.stationCode && data.stationCode !== station
    ? { code: "review" as const, label: "Wrong station · keep aside", detail: `SCC station: ${data.stationCode}`, colour: "red" as const, attempts: null, checkedAt }
    : auditShipmentHandling(row, { trackingId: scan.tid, state, verification: eddVerificationFromLookup(data) } as Parameters<typeof auditShipmentHandling>[1], checkedAt);
  return { ...scan, sourceStatus: state, updatedAt: data.lastUpdatedTime, value: amount ?? scan.value, paymentMethod: data.paymentMethod || scan.paymentMethod, handling };
}

export function auditScanFeedback(event: { tracking_id: string; duplicate?: boolean }, expected: (Pick<StockItem, "tid"> & Partial<StockItem>)[], custody: StockItem[] = [], scannedTid?: string): AuditScanFeedback {
  const item = expected.find((r) => r.tid === event.tracking_id);
  const source = item || custody.find(r => r.tid === scannedTid);
  const meta = { sourceStatus: source?.handling?.sourceStatus || source?.state, updatedAt: source?.handling?.sourceUpdatedAt ?? source?.updatedAt, shipmentType: source?.shipmentType, value: source?.value, paymentMethod: source?.paymentMethod };
  if (event.duplicate) return { ...meta, tone: "error", message: "Already scanned · duplicate ignored" };
  if (!item)
    return { ...meta, tone: "error", message: "Unexpected shipment · saved as extra, check this parcel", handling: source?.handling };
  if (item.handling) {
    const h = item.handling;
    const tone: AuditScanTone = h.colour === "red" ? "return" : h.colour === "blue" ? "dispatch" : h.colour === "amber" ? "hold" : "review";
    return { ...meta, tone, message: "Matched · saved", handling: h };
  }
  return { ...meta, tone: "success" as const, message: "Matched · saved" };
}

// frequency, duration and delay in seconds; distinct even on small speakers.
export const auditScanTones: Record<AuditScanTone, readonly (readonly [number, number, number])[]> = {
  success: [[1046, .11, 0]],
  error: [[240, .16, 0], [160, .2, .21]],
  queued: [[520, .08, 0], [520, .08, .14]],
  dispatch: [[784, .1, 0], [1046, .13, .13]],
  hold: [[660, .22, 0]],
  return: [[392, .12, 0], [294, .12, .15], [196, .16, .3]],
  review: [[440, .12, 0], [660, .12, .18], [440, .12, .36]],
};
