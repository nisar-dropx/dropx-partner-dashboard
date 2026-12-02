import { utcMonthStart } from "./clock.ts";

export class UsageError extends Error {}

export type BandwidthPoint = { t: number; mb: number };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * Parses one Render `/metrics/bandwidth` response. It is strict on purpose: a changed unit or
 * a malformed value would otherwise under-count and make the failover silently never fire.
 */
export function parseBandwidth(payload: unknown): BandwidthPoint[] {
  if (!Array.isArray(payload)) throw new UsageError("Bandwidth response was not a list of series.");
  const points: BandwidthPoint[] = [];
  for (const series of payload) {
    const unit = String((series as { unit?: unknown })?.unit ?? "").toLowerCase();
    if (unit !== "mb") throw new UsageError(`Unexpected bandwidth unit "${unit}" (expected MB).`);
    const values = (series as { values?: unknown })?.values;
    if (!Array.isArray(values)) throw new UsageError("Bandwidth series has no values.");
    for (const value of values) {
      const t = Date.parse(String((value as { timestamp?: unknown })?.timestamp ?? ""));
      const mb = Number((value as { value?: unknown })?.value);
      if (!Number.isFinite(t) || !Number.isFinite(mb) || mb < 0) throw new UsageError("Bandwidth series has an invalid point.");
      points.push({ t, mb });
    }
  }
  return points.sort((a, b) => a.t - b.t);
}

export function sumMb(points: BandwidthPoint[], fromMs = -Infinity, toMs = Infinity) {
  let total = 0;
  for (const point of points) if (point.t >= fromMs && point.t < toMs) total += point.mb;
  return total;
}

/**
 * Expected bandwidth for the next 24 hours of a whole workspace, from the hourly points of
 * every service combined. Takes the highest of the trailing 24 h, 72 h and month-to-date
 * daily rates, so a recent burst or a slow month cannot hide a risk, then applies a margin.
 * Windows are clipped to the month because the counter resets on the 1st (UTC).
 */
export function projectNextDayMb(points: BandwidthPoint[], now: Date, safetyFactor: number) {
  const monthStart = utcMonthStart(now).getTime();
  const nowMs = now.getTime();
  const elapsedMs = Math.max(nowMs - monthStart, HOUR_MS);
  const rate = (windowMs: number) => {
    const span = Math.min(windowMs, elapsedMs);
    return sumMb(points, Math.max(nowMs - span, monthStart), nowMs + 1) / (span / DAY_MS);
  };
  const perDay = Math.max(rate(DAY_MS), rate(3 * DAY_MS), rate(elapsedMs));
  return perDay * safetyFactor;
}

export function usedThisMonthMb(points: BandwidthPoint[], now: Date) {
  return sumMb(points, utcMonthStart(now).getTime(), now.getTime() + 1);
}
