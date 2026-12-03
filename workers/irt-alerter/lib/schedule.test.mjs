import test from "node:test";
import assert from "node:assert/strict";
import { dueDailyJobs, jobKey, stowPollDue } from "./schedule.mjs";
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

test("stow poll runs once an hour at :05 IST", () => {
  const at = (hhmm, last) => stowPollDue({ nowMs: IST(`2026-12-03T${hhmm}:00`), lastPollAtMs: last ? IST(`2026-12-03T${last}:00`) : null });
  assert.equal(at("10:02", null), true); // first ever run polls right away
  assert.equal(at("10:02", "09:05"), false); // 09:05 slot done, next is 10:05
  assert.equal(at("10:05", "09:05"), true);
  assert.equal(at("10:07", "09:05"), true); // a tick a little late still polls
  assert.equal(at("10:07", "10:05"), false); // ...but only once per slot
  assert.equal(at("11:04", "10:07"), false);
  assert.equal(at("11:05", "10:07"), true);
});

test("stow poll catches up once after the VM slept through a slot", () => {
  assert.equal(stowPollDue({ nowMs: IST("2026-12-03T14:20:00"), lastPollAtMs: IST("2026-12-03T09:05:00") }), true);
  assert.equal(stowPollDue({ nowMs: IST("2026-12-03T14:20:00"), lastPollAtMs: IST("2026-12-03T14:05:00") }), false);
});
