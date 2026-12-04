/**
 * Which jobs are due. Task Scheduler runs the worker every 5 minutes; this decides what (if anything) to do.
 * All times IST.
 *
 *   recon   06:00  Alert 4 - Recon Status (always)
 *   action  06:30  Alert 1 - Action Needed (only when pending ACKs exist)
 *   iol     07:00  Alert 3 - IOL Ageing (always)
 *   poll    hourly at :50 (STOW_POLL_MINUTE), 06:00–02:00 IST (quiet 02:00–06:00 IST) - start pulling data before
 *           the hour so all stores finish and WhatsApp messages go out by :05 after the full fetch, then post dashboard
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

const IST_OFFSET_MS = 330 * 60_000;
const HOUR_MS = 3_600_000;

/**
 * Start timestamp of the most recent hourly poll slot at or before `nowMs` (IST, default :50).
 * Using this slot timestamp (rather than wall-clock hour) keeps a late catch-up run (e.g. 01:02 for the 00:50 slot)
 * distinct from the next real slot (01:50) in dedupe / client_ref keys.
 */
export function pollSlotMs(nowMs, minute = 50) {
  const hourStart = Math.floor((nowMs + IST_OFFSET_MS) / HOUR_MS) * HOUR_MS - IST_OFFSET_MS;
  let slot = hourStart + minute * 60_000;
  if (slot > nowMs) slot -= HOUR_MS;
  return slot;
}

/**
 * True when `nowMs` falls inside the IST quiet window [quietStartHour, quietEndHour).
 * Default 02:00–06:00 IST (4 quiet hours; messages run 06:00 → midnight → 02:00).
 * Set start === end to disable quiet hours.
 */
export function isQuietHour(nowMs, quietStartHour = 2, quietEndHour = 6) {
  if (quietStartHour == null || quietEndHour == null || quietStartHour === quietEndHour) return false;
  const h = Math.floor(istMinuteOfDay(nowMs) / 60);
  if (quietStartHour < quietEndHour) return h >= quietStartHour && h < quietEndHour;
  return h >= quietStartHour || h < quietEndHour;
}

/**
 * Stow poll: once an hour at `minute` past (IST, default :50 so the full 6-store fetch finishes and sends by :05),
 * skipped during quiet hours (default 02:00–06:00 IST).
 * Each active slot is run by the first tick at or after it, so a tick that is 0-4 minutes late still polls once,
 * and a VM that slept through an active slot catches up at its next active tick.
 */
export function stowPollDue({ nowMs, lastPollAtMs, minute = 50, quietStartHour = 2, quietEndHour = 6 }) {
  if (isQuietHour(nowMs, quietStartHour, quietEndHour)) return false;
  return !lastPollAtMs || lastPollAtMs < pollSlotMs(nowMs, minute);
}
