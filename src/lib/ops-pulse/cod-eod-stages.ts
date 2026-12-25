import { COD_EOD_INCOMPLETE_ALERT_MS, round } from "./cod-eod-core.ts";

/** Wait after a stage completes before nagging the next unfinished step. */
export const COD_EOD_STAGE_GRACE_MS = 30 * 60 * 1000;

export type CodGateLike = string | null | undefined;

export function isDriverCleared(status: CodGateLike) {
  const value = String(status ?? "").trim();
  return value === "Passed" || value === "Exception approved";
}

export function isDepositCleared(status: CodGateLike) {
  const value = String(status ?? "").trim();
  return value === "Passed" || value === "Exception approved";
}

export function parseCashSubmittedAt(params: {
  submissionStatus: string | null | undefined;
  validationSnapshot: Record<string, unknown> | null | undefined;
}) {
  if (String(params.submissionStatus ?? "").trim() === "Draft") return null;
  const cash = params.validationSnapshot?.cash_submission;
  if (!cash || typeof cash !== "object" || Array.isArray(cash)) return null;
  const submittedAt = Date.parse(String((cash as Record<string, unknown>).submitted_at ?? ""));
  return Number.isFinite(submittedAt) ? submittedAt : null;
}

/** First-seen timestamps: keep earlier stamp when still true; clear when stage rolls back. */
export function rememberStageTimestamp(params: {
  stillTrue: boolean;
  previouslyStored: number | null;
  nowMs: number;
}) {
  if (!params.stillTrue) return null;
  if (params.previouslyStored != null && Number.isFinite(params.previouslyStored)) return params.previouslyStored;
  return params.nowMs;
}

function throttleOk(nowMs: number, lastAlertAt: number | null, intervalMs: number) {
  if (lastAlertAt == null || !Number.isFinite(lastAlertAt)) return true;
  return nowMs - lastAlertAt >= intervalMs;
}

/**
 * After cash sheet is submitted, wait 30 minutes then remind at most twice until driver validation is cleared.
 * Stops once driver is cleared or day is finally submitted.
 */
export function driverValidationStageAlert(params: {
  cashSubmittedAt: number | null;
  driverCleared: boolean;
  finalSubmitted: boolean;
  nowMs: number;
  lastAlertAt: number | null;
  graceMs?: number;
  alertIntervalMs?: number;
  alertCount?: number;
}) {
  if (params.finalSubmitted) {
    return { due: false as const, reason: "Day already finally submitted." };
  }
  if (params.driverCleared) {
    return { due: false as const, reason: "Driver validation already cleared." };
  }
  if (params.cashSubmittedAt == null) {
    return { due: false as const, reason: "Cash sheet not submitted yet." };
  }
  const grace = params.graceMs ?? COD_EOD_STAGE_GRACE_MS;
  const elapsed = params.nowMs - params.cashSubmittedAt;
  if (elapsed < grace) {
    return {
      due: false as const,
      reason: `Waiting ${Math.ceil((grace - elapsed) / 60000)} more minute(s) after cash submit.`,
    };
  }
  if ((params.alertCount ?? 0) >= 2) return { due: false as const, reason: "Stage reminder and follow-up already sent." };
  const interval = params.alertIntervalMs ?? COD_EOD_INCOMPLETE_ALERT_MS;
  if (!throttleOk(params.nowMs, params.lastAlertAt, interval)) {
    return { due: false as const, reason: "Within the stage alert throttle." };
  }
  return {
    due: true as const,
    reason: "Cash sheet submitted over 30 minutes ago; driver validation still open.",
    waitingMinutes: round(elapsed / 60000),
  };
}

/**
 * After driver validation clears, wait 30 minutes then remind at most twice until deposit & summary final submit.
 */
export function depositSummaryStageAlert(params: {
  driverClearedAt: number | null;
  driverCleared: boolean;
  finalSubmitted: boolean;
  nowMs: number;
  lastAlertAt: number | null;
  graceMs?: number;
  alertIntervalMs?: number;
  alertCount?: number;
}) {
  if (params.finalSubmitted) {
    return { due: false as const, reason: "Day already finally submitted." };
  }
  if (!params.driverCleared || params.driverClearedAt == null) {
    return { due: false as const, reason: "Driver validation not cleared yet." };
  }
  const grace = params.graceMs ?? COD_EOD_STAGE_GRACE_MS;
  const elapsed = params.nowMs - params.driverClearedAt;
  if (elapsed < grace) {
    return {
      due: false as const,
      reason: `Waiting ${Math.ceil((grace - elapsed) / 60000)} more minute(s) after driver validation.`,
    };
  }
  if ((params.alertCount ?? 0) >= 2) return { due: false as const, reason: "Stage reminder and follow-up already sent." };
  const interval = params.alertIntervalMs ?? COD_EOD_INCOMPLETE_ALERT_MS;
  if (!throttleOk(params.nowMs, params.lastAlertAt, interval)) {
    return { due: false as const, reason: "Within the stage alert throttle." };
  }
  return {
    due: true as const,
    reason: "Driver validation cleared over 30 minutes ago; deposit & summary still open.",
    waitingMinutes: round(elapsed / 60000),
  };
}
