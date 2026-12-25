import test from "node:test";
import assert from "node:assert/strict";
import {
  COD_EOD_STAGE_GRACE_MS,
  depositSummaryStageAlert,
  driverValidationStageAlert,
  isDriverCleared,
  parseCashSubmittedAt,
  rememberStageTimestamp,
} from "./cod-eod-stages.ts";

const HOUR = 60 * 60 * 1000;

test("cash submit stamp ignores Draft and missing snapshot", () => {
  assert.equal(parseCashSubmittedAt({ submissionStatus: "Draft", validationSnapshot: { cash_submission: { submitted_at: "2026-12-08T10:00:00.000Z" } } }), null);
  assert.equal(parseCashSubmittedAt({ submissionStatus: "Submitted", validationSnapshot: null }), null);
  assert.equal(
    parseCashSubmittedAt({
      submissionStatus: "Submitted",
      validationSnapshot: { cash_submission: { submitted_at: "2026-12-08T10:00:00.000Z" } },
    }),
    Date.parse("2026-12-08T10:00:00.000Z"),
  );
});

test("stage timestamps stick on first observation and clear on rollback", () => {
  assert.equal(rememberStageTimestamp({ stillTrue: true, previouslyStored: null, nowMs: 1000 }), 1000);
  assert.equal(rememberStageTimestamp({ stillTrue: true, previouslyStored: 500, nowMs: 1000 }), 500);
  assert.equal(rememberStageTimestamp({ stillTrue: false, previouslyStored: 500, nowMs: 1000 }), null);
});

test("driver validation nag waits 30 minutes after cash submit", () => {
  const cashAt = Date.parse("2026-12-08T10:00:00.000Z");
  assert.equal(driverValidationStageAlert({
    cashSubmittedAt: cashAt,
    driverCleared: false,
    finalSubmitted: false,
    nowMs: cashAt + COD_EOD_STAGE_GRACE_MS - 1,
    lastAlertAt: null,
  }).due, false);

  assert.equal(driverValidationStageAlert({
    cashSubmittedAt: cashAt,
    driverCleared: false,
    finalSubmitted: false,
    nowMs: cashAt + COD_EOD_STAGE_GRACE_MS,
    lastAlertAt: null,
  }).due, true);

  assert.equal(driverValidationStageAlert({
    cashSubmittedAt: cashAt,
    driverCleared: true,
    finalSubmitted: false,
    nowMs: cashAt + HOUR,
    lastAlertAt: null,
  }).due, false);

  assert.equal(driverValidationStageAlert({
    cashSubmittedAt: null,
    driverCleared: false,
    finalSubmitted: false,
    nowMs: cashAt + HOUR,
    lastAlertAt: null,
  }).due, false);
});

test("deposit & summary nag waits 30 minutes after driver clear", () => {
  const clearedAt = Date.parse("2026-12-08T12:00:00.000Z");
  assert.equal(depositSummaryStageAlert({
    driverClearedAt: clearedAt,
    driverCleared: true,
    finalSubmitted: false,
    nowMs: clearedAt + COD_EOD_STAGE_GRACE_MS - 1,
    lastAlertAt: null,
  }).due, false);

  assert.equal(depositSummaryStageAlert({
    driverClearedAt: clearedAt,
    driverCleared: true,
    finalSubmitted: false,
    nowMs: clearedAt + COD_EOD_STAGE_GRACE_MS,
    lastAlertAt: null,
  }).due, true);

  assert.equal(depositSummaryStageAlert({
    driverClearedAt: clearedAt,
    driverCleared: true,
    finalSubmitted: true,
    nowMs: clearedAt + HOUR,
    lastAlertAt: null,
  }).due, false);

  assert.ok(isDriverCleared("Exception approved"));
  assert.equal(isDriverCleared("Pending"), false);
});

test("each cash stage has one follow-up after two hours, then stops", () => {
  for (const [fn,stage] of [
    [driverValidationStageAlert,{cashSubmittedAt:1,driverCleared:false}],
    [depositSummaryStageAlert,{driverClearedAt:1,driverCleared:true}],
  ]) {
    const base={...stage,finalSubmitted:false,lastAlertAt:HOUR,alertCount:1};
    assert.equal(fn({...base,nowMs:3*HOUR-1}).due,false);
    assert.equal(fn({...base,nowMs:3*HOUR}).due,true);
    assert.equal(fn({...base,nowMs:6*HOUR,alertCount:2}).due,false);
  }
});
