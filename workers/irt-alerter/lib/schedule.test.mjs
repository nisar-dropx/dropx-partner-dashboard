import test from "node:test";
import assert from "node:assert/strict";
import { dueDailyJobs, isQuietHour, jobKey, pollSlotMs, stowPollDue } from "./schedule.mjs";
import { IST } from "./fixtures.mjs";

const stores = ["TCD4", "TTA5"];
const ids = (r) => r.map((d) => d.job.id);

test("nothing due before 06:00", () => {
  assert.deepEqual(dueDailyJobs({ nowMs: IST("2026-12-03T05:59:00"), stores, jobsDone: [] }), []);
});

test("recon due from 06:00 for 60 minutes; action from 06:30; iol from 07:00", () => {
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T06:00:00"), stores, jobsDone: [] })), ["recon"]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T06:35:00"), stores, jobsDone: [] })), ["recon", "action"]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T07:05:00"), stores, jobsDone: [] })), ["action", "iol"]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-03T09:00:00"), stores, jobsDone: [] })), []);
});

test("done stores are removed; fully done jobs disappear", () => {
  const done = new Set([jobKey("2026-12-03", "recon", "TCD4")]);
  const r = dueDailyJobs({ nowMs: IST("2026-12-03T06:10:00"), stores, jobsDone: done });
  assert.deepEqual(r[0].stores, ["TTA5"]);
  done.add(jobKey("2026-12-03", "recon", "TTA5"));
  assert.deepEqual(dueDailyJobs({ nowMs: IST("2026-12-03T06:10:00"), stores, jobsDone: done }), []);
});

test("a new day starts fresh", () => {
  const done = new Set([jobKey("2026-12-03", "recon", "TCD4"), jobKey("2026-12-03", "recon", "TTA5")]);
  assert.deepEqual(ids(dueDailyJobs({ nowMs: IST("2026-12-04T06:01:00"), stores, jobsDone: done })), ["recon"]);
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

test("quiet hours (default 02:00-06:00 IST): active 06:00 -> midnight -> 02:00, silent for the 4 quiet hours", () => {
  const quietAt = (hhmm) => isQuietHour(IST(`2026-12-04T${hhmm}:00`));
  assert.equal(quietAt("00:50"), false);
  assert.equal(quietAt("01:50"), false); // last pull, delivers ~02:00 AM card
  assert.equal(quietAt("01:59"), false);
  assert.equal(quietAt("02:00"), true);
  assert.equal(quietAt("02:50"), true);
  assert.equal(quietAt("03:50"), true);
  assert.equal(quietAt("04:50"), true);
  assert.equal(quietAt("05:50"), true);
  assert.equal(quietAt("05:59"), true);
  assert.equal(quietAt("06:00"), false);
  assert.equal(quietAt("23:50"), false);

  // stowPollDue stays false across 02:00-05:59 even when never polled or overdue, and resumes at 06:00
  const last0150 = IST("2026-12-04T01:50:00");
  assert.equal(stowPollDue({ nowMs: IST("2026-12-04T01:50:00"), lastPollAtMs: IST("2026-12-04T00:50:00") }), true);
  for (const hhmm of ["02:00", "02:50", "03:50", "04:50", "05:50", "05:59"]) {
    assert.equal(stowPollDue({ nowMs: IST(`2026-12-04T${hhmm}:00`), lastPollAtMs: last0150 }), false, hhmm);
    assert.equal(stowPollDue({ nowMs: IST(`2026-12-04T${hhmm}:00`), lastPollAtMs: null }), false, `null at ${hhmm}`);
  }
  assert.equal(stowPollDue({ nowMs: IST("2026-12-04T06:00:00"), lastPollAtMs: last0150 }), true);

  // start === end disables quiet hours
  assert.equal(isQuietHour(IST("2026-12-04T03:30:00"), 0, 0), false);
});
