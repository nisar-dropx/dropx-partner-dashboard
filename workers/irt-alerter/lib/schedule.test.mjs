import test from "node:test";
import assert from "node:assert/strict";
import { dueDailyJobs, jobKey, pollDue } from "./schedule.mjs";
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

test("pollDue honours the interval with 1 minute tolerance", () => {
  const now = IST("2026-12-03T10:00:00");
  assert.equal(pollDue({ nowMs: now, lastPollAtMs: null }), true);
  assert.equal(pollDue({ nowMs: now, lastPollAtMs: now - 10 * 60_000 }), false);
  assert.equal(pollDue({ nowMs: now, lastPollAtMs: now - 29 * 60_000 }), true);
});
