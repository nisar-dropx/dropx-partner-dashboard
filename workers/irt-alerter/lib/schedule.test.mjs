import test from "node:test";
import assert from "node:assert/strict";
import { activeDailySlot, dailySlots, dueDailyJobs, formatSlotMin, jobKey, pollSlotMs, stowPollDue } from "./schedule.mjs";
import { IST } from "./fixtures.mjs";

const stores = ["TCD4", "TTA5"];
const ids = (r) => r.map((d) => d.job.id);
const every2h = { intervalMin: 120, untilMin: 23 * 60, firstMin: 6 * 60, catchUpMin: 60 };

test("formatSlotMin and dailySlots cover 06:00 through 22:00 before 23:00", () => {
  assert.equal(formatSlotMin(360), "0600");
  assert.equal(formatSlotMin(1320), "2200");
  assert.deepEqual(dailySlots(every2h), [360, 480, 600, 720, 840, 960, 1080, 1200, 1320]);
  assert.deepEqual(dailySlots({ firstMin: 360, intervalMin: 0, untilMin: 1380 }), [360]);
});

test("nothing due before 06:00", () => {
  assert.deepEqual(dueDailyJobs({ nowMs: IST("2026-12-03T05:59:00"), stores, jobsDone: [], ...every2h }), []);
});

test("at 06:00 all three jobs share the slot; catch-up ends before the next slot", () => {
  const at0600 = dueDailyJobs({ nowMs: IST("2026-12-03T06:00:00"), stores, jobsDone: [], ...every2h });
  assert.deepEqual(ids(at0600), ["recon", "action", "iol"]);
  assert.equal(at0600[0].slotMin, 360);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T06:59:00"), stores, jobsDone: [], ...every2h })), ["recon", "action", "iol"]);
  assert.deepEqual(dueDailyJobs({ nowMs: IST("2026-12-03T07:00:00"), stores, jobsDone: [], ...every2h }), []);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T08:05:00"), stores, jobsDone: [], ...every2h })), ["recon", "action", "iol"]);
  assert.equal(dueDailyJobs({ nowMs: IST("2026-12-03T08:05:00"), stores, jobsDone: [], ...every2h })[0].slotMin, 480);
});

test("done stores are removed per slot; the next slot is a new send", () => {
  const done = new Set([jobKey("2026-12-03", "recon", "TCD4", 360)]);
  const r = dueDailyJobs({ nowMs: IST("2026-12-03T06:10:00"), stores, jobsDone: done, ...every2h });
  const recon = r.find((d) => d.job.id === "recon");
  assert.deepEqual(recon.stores, ["TTA5"]);
  done.add(jobKey("2026-12-03", "recon", "TTA5", 360));
  done.add(jobKey("2026-12-03", "action", "TCD4", 360));
  done.add(jobKey("2026-12-03", "action", "TTA5", 360));
  done.add(jobKey("2026-12-03", "iol", "TCD4", 360));
  done.add(jobKey("2026-12-03", "iol", "TTA5", 360));
  assert.deepEqual(dueDailyJobs({ nowMs: IST("2026-12-03T06:10:00"), stores, jobsDone: done, ...every2h }), []);
  // 08:00 slot is independent of the 06:00 done keys.
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T08:02:00"), stores, jobsDone: done, ...every2h })), ["recon", "action", "iol"]);
});

test("interval 0 restores once-daily staggered windows", () => {
  const once = { intervalMin: 0, catchUpMin: 60 };
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T06:00:00"), stores, jobsDone: [], ...once })), ["recon"]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T06:35:00"), stores, jobsDone: [], ...once })), ["recon", "action"]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T07:05:00"), stores, jobsDone: [], ...once })), ["action", "iol"]);
  assert.deepEqual(dueDailyJobs({ nowMs: IST("2026-12-03T09:00:00"), stores, jobsDone: [], ...once }), []);
});

test("a new day starts fresh", () => {
  const done = new Set([
    jobKey("2026-12-03", "recon", "TCD4", 360),
    jobKey("2026-12-03", "recon", "TTA5", 360),
  ]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-04T06:01:00"), stores, jobsDone: done, ...every2h })), ["recon", "action", "iol"]);
});

test("activeDailySlot picks the latest window when catch-up could overlap", () => {
  assert.equal(activeDailySlot({ nowMs: IST("2026-12-03T06:30:00"), ...every2h }), 360);
  assert.equal(activeDailySlot({ nowMs: IST("2026-12-03T07:30:00"), ...every2h }), null);
  assert.equal(activeDailySlot({ nowMs: IST("2026-12-03T22:30:00"), ...every2h }), 1320);
  assert.equal(activeDailySlot({ nowMs: IST("2026-12-03T23:00:00"), ...every2h }), null);
});

test("stow poll starts once an hour at :50 IST (default)", () => {
  const at = (hhmm, last) => stowPollDue({ nowMs: IST(`2026-12-03T${hhmm}:00`), lastPollAtMs: last ? IST(`2026-12-03T${last}:00`) : null });
  assert.equal(at("10:45", null), true); // first ever run polls right away
  assert.equal(at("10:45", "09:50"), false); // 09:50 slot done, next is 10:50
  assert.equal(at("10:50", "09:50"), true);
  assert.equal(at("10:53", "09:50"), true); // a tick a little late still polls
  assert.equal(at("10:53", "10:50"), false); // ...but only once per slot
  assert.equal(at("11:49", "10:53"), false);
  assert.equal(at("11:50", "10:53"), true);
});

test("stow poll catches up once after the VM slept through a slot and keeps slot ids distinct", () => {
  assert.equal(stowPollDue({ nowMs: IST("2026-12-03T14:20:00"), lastPollAtMs: IST("2026-12-03T09:50:00") }), true);
  assert.equal(stowPollDue({ nowMs: IST("2026-12-03T14:20:00"), lastPollAtMs: IST("2026-12-03T13:50:00") }), false);
  // A 01:02 catch-up belongs to the 00:50 slot, not the 01:50 slot.
  assert.equal(pollSlotMs(IST("2026-12-03T01:02:00"), 50), IST("2026-12-03T00:50:00"));
  assert.equal(pollSlotMs(IST("2026-12-03T01:50:00"), 50), IST("2026-12-03T01:50:00"));
});
