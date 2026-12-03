/**
 * Which jobs are due. Task Scheduler runs the worker every 5 minutes; this decides what (if anything) to do.
 * All times IST.
 *
 *   recon   06:00  Alert 4 - Recon Status (always)
 *   action  06:30  Alert 1 - Action Needed (only when pending ACKs exist)
 *   iol     07:00  Alert 3 - IOL Ageing (always)
 *   poll    every STOW_POLL_MINUTES, 24/7 - refresh data, evaluate Stow Pendency (Alert 2), post dashboard snapshot
 *
 * A daily job runs on the first tick at/after its time and stays eligible for CATCH_UP_MIN minutes (so a VM
 * that was asleep at 06:00 still sends at 06:20, but never sends a 06:00 report at 09:00).
 */
import { istDate, istMinuteOfDay } from "./model.mjs";

export const DAILY_JOBS = Object.freeze([
  { id: "recon", at: 6 * 60, type: "irt_recon_status" },
  { id: "action", at: 6 * 60 + 30, type: "irt_action_needed" },
  { id: "iol", at: 7 * 60, type: "irt_iol_ageing" },
]);

export const JOB_BY_ID = Object.fromEntries(DAILY_JOBS.map((j) => [j.id, j]));

export function jobKey(date, jobId, store) {
  return `${date}|${jobId}|${store}`;
}

/**
 * @param jobsDone  Set/array of jobKey strings already completed
 * @returns {{job, stores: string[]}[]} daily jobs currently in their window with at least one store left
 */
export function dueDailyJobs({ nowMs, stores, jobsDone, catchUpMin = 60 }) {
  const done = jobsDone instanceof Set ? jobsDone : new Set(jobsDone ?? []);
  const date = istDate(nowMs);
  const minute = istMinuteOfDay(nowMs);
  const out = [];
  for (const job of DAILY_JOBS) {
    if (minute < job.at || minute >= job.at + catchUpMin) continue;
    const pending = stores.filter((s) => !done.has(jobKey(date, job.id, s)));
    if (pending.length) out.push({ job, stores: pending });
  }
  return out;
}

/** Poll is due when the last poll was >= interval ago (1 minute tolerance so a 30-min cadence is not skipped by jitter). */
export function pollDue({ nowMs, lastPollAtMs, intervalMin = 30 }) {
  if (!lastPollAtMs) return true;
  return nowMs - lastPollAtMs >= (intervalMin - 1) * 60_000;
}
