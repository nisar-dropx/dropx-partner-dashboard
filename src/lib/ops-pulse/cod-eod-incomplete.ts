import { COD_EOD_INCOMPLETE_ALERT_MS, round } from "./cod-eod-core.ts";
import { routeGraceElapsed } from "./cod-eod-route-clock.ts";

export type OpsPulseEntryRow = {
  providerEmployeeId: string | null;
  reconciliationStatus: string | null;
  expectedAmount?: number | null;
  collectedAmount?: number | null;
};

export function opsPulseStatusForDriver(
  driverId: string,
  entries: OpsPulseEntryRow[],
  expectedAmount: number
) {
  const key = String(driverId ?? "").trim().toUpperCase();
  if (!key) return "Missing" as const;
  const match = entries.find((row) => String(row.providerEmployeeId ?? "").trim().toUpperCase() === key);
  if (!match) return expectedAmount > 0.01 ? ("Missing" as const) : ("Pending" as const);
  const status = String(match.reconciliationStatus ?? "").trim();
  if (status === "Completed") return "Completed" as const;
  if (status === "Pending" || status === "Pending Amount" || status === "Mismatch" || status === "Not applicable") {
    return status === "Pending" ? ("Pending" as const) : ("Other" as const);
  }
  return "Other" as const;
}

export function incompleteEntryAlert(params: {
  expectedAmount: number;
  opsPulseStatus: string;
  routeCompletedAt: number | null;
  nowMs: number;
  lastAlertAt: number | null;
  alertIntervalMs?: number;
  alertCount?: number;
}) {
  const amount = round(params.expectedAmount);
  if (!(amount > 0.01)) {
    return { due: false as const, reason: "No expected cash for this DA." };
  }
  if (params.opsPulseStatus === "Completed") {
    return { due: false as const, reason: "OpsPulse cash sheet is Completed." };
  }
  if (params.routeCompletedAt == null) {
    return { due: false as const, reason: "Cortex route is not closed yet." };
  }
  if (!routeGraceElapsed(params.routeCompletedAt, params.nowMs)) {
    return { due: false as const, reason: "Still inside the 1-hour post-route grace." };
  }
  if ((params.alertCount ?? 0) >= 2) return { due: false as const, reason: "Cash reminder and follow-up already sent." };
  const interval = params.alertIntervalMs ?? COD_EOD_INCOMPLETE_ALERT_MS;
  if (params.lastAlertAt != null && Number.isFinite(params.lastAlertAt) && params.nowMs - params.lastAlertAt < interval) {
    return { due: false as const, reason: "Within the two-hour alert throttle." };
  }
  return {
    due: true as const,
    reason: `Route closed + 1h elapsed and OpsPulse entry is ${params.opsPulseStatus || "Missing"}.`,
  };
}
