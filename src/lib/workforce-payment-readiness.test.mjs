import test from "node:test";
import assert from "node:assert/strict";
import { paymentReadiness } from "./workforce-payment-readiness.ts";

const options = { sources: { gaps: [], clearanceOff: false }, limited: false, canMap: true };
const bank = { eligible: true, paidAmount: 0, processingAmount: 0, availableToPay: 4000 };
const production = { componentType: "production", code: "DELIVERY", rate: 20, count: 100, amount: 2000 };
const day = (n, line = production) => ({ date: "2026-01-0" + n, lines: [line] });
const row = {
  id: "a", reviewSubjectId: "worker", location: "A", provider: "Amazon", mappingStatus: "Mapped",
  workDays: 0, workDaysSource: "Biometric", dailyBreakdown: [day(1), day(2)],
  paymentSummary: bank, publicationTargetAmount: 4000, netAmount: 4000, grossPayment: 4000, baseAmount: 4000,
  paymentDetailsAvailable: true, deductions: 0, deductionBreakdown: []
};
const inspect = patch => paymentReadiness([{ ...row, ...patch }], options).results[0];
const reasons = patch => inspect(patch).issues.map(i => i.reason);

test("show cross-station pay dates separately from pending attendance without changing amounts", () => {
  const flagged = { ...row, crossStationPay: { dates: ["2026-01-01"], pendingDates: ["2026-01-02"] } };
  const copy = structuredClone(flagged);
  const audit = paymentReadiness([flagged], options);
  assert.deepEqual(audit.results[0].issues.map(i => i.reason), ["Fixed and per-packet pay", "Per-packet pay with attendance pending"]);
  assert.equal(audit.attention, 1);
  assert.equal(audit.flaggedNet, 4000);
  assert.deepEqual(flagged, copy);
});
test("credit distinct verified production dates only, leaving the worksheet unchanged", () => {
  const original = structuredClone(row);
  assert.deepEqual(reasons({}), []);
  assert.deepEqual(reasons({ workDays: 1 }), []);
  assert.deepEqual(reasons({ dailyBreakdown: [day(1), day(1)] }), ["High daily average"]);
  assert.deepEqual(row, original);
});
test("excluded, KM, unverified rate and supplemental earnings cannot explain zero attendance", () => {
  const excluded = { ...day(1), exclusion: { reason: "paid" } };
  for (const patch of [
    { dailyBreakdown: [excluded, day(2)] },
    { dailyBreakdown: [day(1, { ...production, code: "KM_RUN" }), day(2)] },
    { dailyBreakdown: [day(1, { ...production, rate: 10 }), day(2)] },
    { additions: 50, baseAmount: 3950 },
    { dailyBreakdown: [], production: 4000 }
  ]) assert.ok(reasons(patch).includes("Pay without verified days"));
  assert.deepEqual(reasons({ dailyBreakdown: [{ ...excluded, lines: [{ ...production, inclusionBaseCount: 0 }] }, day(2)] }), []);
});
test("a paise, failed payment, hold, dispute, excessive settlement or processing is visible", () => {
  assert.deepEqual(reasons({ publicationTargetAmount: 3999.99 }), ["Net changed"]);
  for (const patch of [
    { eligible: false, paidAmount: 4000.01 }, { eligible: false, paidAmount: 3000, processingAmount: 1001 }, { status: "Payment Failed" },
    ...["payment_on_hold","payout_dispute_open","beneficiary_ifsc_invalid","pan_not_linked"].map(eligibilityCode => ({ eligibilityCode, eligible: false }))
  ]) assert.equal(reasons({ paymentSummary: { ...bank, ...patch } }).length, 1);
  assert.deepEqual(reasons({ paymentSummary: { ...bank, availableToPay: 4000.01 } }), ["Balance mismatch"]);
  assert.deepEqual(reasons({ bankFileStatus: "Blocked" }), ["Worksheet restriction"]);
  assert.equal(inspect({ paymentSummary: { ...bank, paidAmount: 4000, availableToPay: 0, status: "Paid" } }).state, "Paid");
});
test("missing previews and unavailable evidence never report eligibility", () => {
  assert.equal(inspect({ paymentSummary: undefined }).state, "Incomplete");
  assert.equal(paymentReadiness([row], { ...options, sources: null }).results[0].state, "Incomplete");
  assert.equal(inspect({ paymentSummary: { ...bank, eligibilityCode: "publication_missing", eligible: false },
    publicationTargetAmount: null }).state, "Awaiting publish");
});
test("overlapping issues count the same payout only once, include every affected row", () => {
  const rows = Array.from({length: 102}, (_, i) => ({ ...row, id: String(i), deductions: 4200,
    mappingStatus: "Payment setup conflict", readinessDates: ["2026-01-02"] }));
  const audit = paymentReadiness(rows, options);
  assert.equal(audit.attention, 102);
  assert.equal(audit.flaggedNet, 408000);
  assert.deepEqual(audit.results[101].issues.map(i => i.reason), ["Station decision", "Deductions above gross"]);
});
test("feed gaps match station and provider only and zero pay surfaces other rows", () => {
  const audit = paymentReadiness([row, { ...row, id: "b", location: "B", workDays: 0.5, grossPayment: 0 },
    { ...row, id: "c", provider: "Flipkart" }], { ...options, sources: { gaps: [
      { kind: "detail", station: "A", provider: "Amazon" }, { kind: "excluded", station: "B", provider: "Amazon" }] } });
  assert.deepEqual(audit.results[0].issues.map(i => i.reason), ["Check imports"]);
  assert.match(audit.results[1].issues[0].action, /another row/);
  assert.deepEqual(audit.results[2].issues, []);
  assert.ok(reasons({ mappingStatus: "ID not mapped" }).includes("ID not mapped"));
  assert.deepEqual(reasons({ mappingStatus: "Nill mapped", netAmount: 0, grossPayment: 0, publicationTargetAmount: null }), []);
});
