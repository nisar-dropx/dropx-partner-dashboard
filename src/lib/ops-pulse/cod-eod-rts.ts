import { rtsTotals, type RtsRow } from "./rts-report.ts";
import { COD_EOD_INCOMPLETE_ALERT_MS } from "./cod-eod-core.ts";

/** Station-board RTS: complete only when a real snapshot exists and count is zero. */
export function rtsStationCompletion(params: {
  rtsVersion: number | null | undefined;
  rows: RtsRow[];
}) {
  if (Number(params.rtsVersion) !== 1) {
    return {
      complete: false,
      available: false,
      pendingCount: 0,
      pendingValue: 0,
      reason: "RTS snapshot unavailable (rtsVersion !== 1).",
    };
  }
  const totals = rtsTotals(params.rows);
  if (totals.count === 0) {
    return {
      complete: true,
      available: true,
      pendingCount: 0,
      pendingValue: 0,
      reason: "No BoardRTS pendency for this station.",
    };
  }
  return {
    complete: false,
    available: true,
    pendingCount: totals.count,
    pendingValue: totals.value,
    reason: `${totals.count} RTS shipment(s) still pending.`,
  };
}

export function rtsPendingAlert(params: {
  completion: ReturnType<typeof rtsStationCompletion>;
  reconDueReached: boolean;
  nowMs: number;
  lastAlertAt: number | null;
  alertIntervalMs?: number;
}) {
  if (!params.completion.available) {
    return { due: false as const, reason: params.completion.reason, pendingCount: 0, complete: false };
  }
  if (params.completion.complete) {
    return { due: false as const, reason: params.completion.reason, pendingCount: 0, complete: true };
  }
  if (!params.reconDueReached) {
    return {
      due: false as const,
      reason: "Before DA reconciliation closing time.",
      pendingCount: params.completion.pendingCount,
      complete: false,
    };
  }
  const interval = params.alertIntervalMs ?? COD_EOD_INCOMPLETE_ALERT_MS;
  if (params.lastAlertAt != null && Number.isFinite(params.lastAlertAt) && params.nowMs - params.lastAlertAt < interval) {
    return {
      due: false as const,
      reason: "Within the 15-minute RTS alert throttle.",
      pendingCount: params.completion.pendingCount,
      complete: false,
    };
  }
  return {
    due: true as const,
    reason: params.completion.reason,
    pendingCount: params.completion.pendingCount,
    complete: false,
  };
}
