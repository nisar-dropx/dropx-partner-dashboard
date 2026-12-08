import { COD_EOD_ROUTE_GRACE_MS } from "./cod-eod-core.ts";

/** Cortex route stubs: every stub must expose an explicit remaining count of 0. */
export function cortexRouteClosed(stubs: Array<{ packageSummary?: unknown; ndPackageSummary?: unknown } | null | undefined>) {
  if (!Array.isArray(stubs) || !stubs.length) return false;
  return stubs.every((stub) => {
    const summary = (stub?.packageSummary || stub?.ndPackageSummary) as { REMAINING?: unknown; remaining?: unknown } | null | undefined;
    if (!summary || typeof summary !== "object") return false;
    const remaining = summary.REMAINING ?? summary.remaining;
    if (remaining == null) return false;
    const n = Number(remaining);
    return Number.isFinite(n) && n === 0;
  });
}

/**
 * Persist the first route-complete observation. Prefer Cortex last delivery scan as T0;
 * fall back to firstSeenAt only when lastStopAt is unavailable after a confirmed close.
 */
export function resolveRouteCompletedAt(params: {
  previouslyStored: number | null;
  closed: boolean;
  lastStopAt: number | null;
  firstSeenAt: number;
}) {
  if (params.previouslyStored != null && Number.isFinite(params.previouslyStored)) return params.previouslyStored;
  if (!params.closed) return null;
  if (params.lastStopAt != null && Number.isFinite(params.lastStopAt) && params.lastStopAt > 0) return params.lastStopAt;
  return params.firstSeenAt;
}

export function routeGraceEndsAt(routeCompletedAt: number | null, graceMs = COD_EOD_ROUTE_GRACE_MS) {
  if (routeCompletedAt == null || !Number.isFinite(routeCompletedAt)) return null;
  return routeCompletedAt + graceMs;
}

export function routeGraceElapsed(routeCompletedAt: number | null, nowMs: number, graceMs = COD_EOD_ROUTE_GRACE_MS) {
  const ends = routeGraceEndsAt(routeCompletedAt, graceMs);
  return ends != null && nowMs >= ends;
}
