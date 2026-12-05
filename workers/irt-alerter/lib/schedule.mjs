/**
 * Which jobs are due. Task Scheduler runs the worker every 5 minutes; this decides what (if anything) to do.
 * All times IST.
 *
 *   recon / action / iol  every DAILY_REPEAT_INTERVAL_MIN from DAILY_FIRST_MIN through the last slot at or
 *                         before DAILY_REPEAT_UNTIL_MIN (defaults: 06:00, 08:00, … 22:00; until 23:00).
 *                         Action Needed still skips a store with no high-value pending ACKs.
 *   poll                  hourly at :50 (STOW_POLL_MINUTE), 24/7 - start pulling before the hour so all stores
 *                         finish and WhatsApp messages go out by :05 after the full fetch, then post dashboard
 *
 * A slot runs on the first tick at/after its time and stays eligible for CATCH_UP_MIN minutes (so a VM that was
 * asleep at 06:00 still sends at 06:20, but a 06:00 slot is never sent after that window). Set
 * DAILY_REPEAT_INTERVAL_MIN=0 for the old once-per-day times (recon 06:00 / action 06:30 / iol 07:00).
 */
import { istDate, istMinuteOfDay } from "./model.mjs";

export const DAILY_JOBS = Object.freeze([
  { id: "recon", at: 6 * 60, type: "irt_recon_status" },
  { id: "action", at: 6 * 60, type: "irt_action_needed" },
  { id: "iol", at: 6 * 60, type: "irt_iol_ageing" },
]);

/** Once-daily staggered times used when DAILY_REPEAT_INTERVAL_MIN=0. */
export const ONCE_DAILY_AT = Object.freeze({
  recon: 6 * 60,
  action: 6 * 60 + 30,
  iol: 7 * 60,
});

export const JOB_BY_ID = Object.fromEntries(DAILY_JOBS.map((j) => [j.id, j]));

/** Format minute-of-day as HHMM for job keys / client_refs (e.g. 360 → "0600"). */
export function formatSlotMin(slotMin) {
  const n = Math.max(0, Math.min(24 * 60 - 1, Math.floor(Number(slotMin) || 0)));
  const h = Math.floor(n / 60);
  const m = n % 60;
  return `${String(h).padStart(2, "0")}${String(m).padStart(2, "0")}`;
}

/**
 * Slot minute-of-day list: first, first+interval, … while <= untilMin.
 * intervalMin <= 0 → single slot at firstMin.
 */
export function dailySlots({ firstMin = 6 * 60, intervalMin = 120, untilMin = 23 * 60 } = {}) {
  const first = Math.max(0, Math.floor(Number(firstMin) || 0));
  const until = Math.max(first, Math.floor(Number(untilMin) || first));
  const interval = Math.floor(Number(intervalMin) || 0);
  if (interval <= 0) return [first];
  const out = [];
  for (let t = first; t <= until; t += interval) out.push(t);
  return out;
}

/**
 * @param {number} [slotMin]  when set (repeating mode), key is date|job|store|HHMM
 */
export function jobKey(date, jobId, store, slotMin) {
  if (slotMin == null) return `${date}|${jobId}|${store}`;
  return `${date}|${jobId}|${store}|${formatSlotMin(slotMin)}`;
}

/**
 * Latest slot that is currently in its catch-up window, or null.
 * Windows are [slot, slot + catchUpMin). When windows could overlap, the latest slot wins.
 */
export function activeDailySlot({ nowMs, firstMin = 6 * 60, intervalMin = 120, untilMin = 23 * 60, catchUpMin = 60 }) {
  const minute = istMinuteOfDay(nowMs);
  const slots = dailySlots({ firstMin, intervalMin, untilMin });
  let active = null;
  for (const slot of slots) {
    if (minute >= slot && minute < slot + catchUpMin) active = slot;
  }
  return active;
}

/**
 * @param jobsDone  Set/array of jobKey strings already completed
 * @param intervalMin  >0 = every N minutes from firstMin until untilMin; <=0 = once at ONCE_DAILY_AT / job.at
 * @returns {{job, stores: string[], slotMin: number}[]}
 */
export function dueDailyJobs({
  nowMs,
  stores,
  jobsDone,
  catchUpMin = 60,
  intervalMin = 120,
  untilMin = 23 * 60,
  firstMin = 6 * 60,
}) {
  const done = jobsDone instanceof Set ? jobsDone : new Set(jobsDone ?? []);
  const date = istDate(nowMs);
  const minute = istMinuteOfDay(nowMs);
  const out = [];
  const interval = Math.floor(Number(intervalMin) || 0);

  if (interval <= 0) {
    for (const job of DAILY_JOBS) {
      const at = ONCE_DAILY_AT[job.id] ?? job.at;
      if (minute < at || minute >= at + catchUpMin) continue;
      const pending = stores.filter((s) => !done.has(jobKey(date, job.id, s, at)));
      if (pending.length) out.push({ job, stores: pending, slotMin: at });
    }
    return out;
  }

  const slotMin = activeDailySlot({ nowMs, firstMin, intervalMin: interval, untilMin, catchUpMin });
  if (slotMin == null) return out;

  for (const job of DAILY_JOBS) {
    const pending = stores.filter((s) => !done.has(jobKey(date, job.id, s, slotMin)));
    if (pending.length) out.push({ job, stores: pending, slotMin });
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
 * Stow poll: once an hour at `minute` past (IST, default :50 so the full 6-store fetch finishes and sends by :05).
 * Each slot is run by the first tick at or after it, so a tick that is 0-4 minutes late still polls once, and a VM
 * that slept through a slot catches up at its next tick.
 */
export function stowPollDue({ nowMs, lastPollAtMs, minute = 50 }) {
  return !lastPollAtMs || lastPollAtMs < pollSlotMs(nowMs, minute);
}
