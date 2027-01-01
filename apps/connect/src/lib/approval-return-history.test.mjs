import assert from "node:assert/strict";
import test from "node:test";
import { lastExpenseReturnFromEvents, lastRosterReturn, previousLocationReturn, previousReturnFromFields } from "./approval-return-history.ts";

test("blank return notes are ignored", () => {
  assert.equal(previousReturnFromFields("   "), null);
  assert.equal(previousReturnFromFields(null, "2026-12-01"), null);
});

test("a return note keeps the recorded date", () => {
  assert.deepEqual(previousReturnFromFields("  Reattach CCTV  ", "2026-12-02T10:00:00Z"), {
    note: "Reattach CCTV",
    returnedAt: "2026-12-02T10:00:00Z",
    returnedBy: null
  });
});

test("roster history uses the latest returned round", () => {
  const history = [
    { planStatus: "returned", decisionNote: "First return", archivedAt: "2026-11-01T00:00:00Z", steps: [{ status: "returned", decision_note: "First return", decided_at: "2026-11-01T00:00:00Z" }] },
    { planStatus: "pending_approval", decisionNote: null, archivedAt: "2026-11-03T00:00:00Z", steps: [{ status: "approved", decision_note: "ok" }] },
    { planStatus: "returned", decisionNote: "Fix Friday cover", archivedAt: "2026-11-04T00:00:00Z", steps: [{ status: "returned", decision_note: "Fix Friday cover", decided_at: "2026-11-04T09:15:00Z" }] }
  ];
  assert.deepEqual(lastRosterReturn(history), {
    note: "Fix Friday cover",
    returnedAt: "2026-11-04T09:15:00Z",
    returnedBy: null
  });
});

test("roster history without a return stays empty", () => {
  assert.equal(lastRosterReturn([{ planStatus: "approved", steps: [{ status: "approved" }] }]), null);
  assert.equal(lastRosterReturn(null), null);
});

test("a later roster return with no note does not reuse an older note", () => {
  assert.equal(lastRosterReturn([
    { planStatus: "returned", decisionNote: "First return", archivedAt: "2026-11-01T00:00:00Z", steps: [{ status: "returned", decision_note: "First return" }] },
    { planStatus: "returned", decisionNote: "  ", archivedAt: "2026-11-04T00:00:00Z", steps: [{ status: "returned", decision_note: "" }] }
  ]), null);
});

test("a resubmitted location package keeps the last return while pending", () => {
  assert.equal(previousLocationReturn("pending", "  Take the selfie inside the station  ", "2026-12-03T08:00:00Z")?.note, "Take the selfie inside the station");
  assert.equal(previousLocationReturn("returned", "Take the selfie inside the station", "2026-12-03T08:00:00Z"), null);
  assert.equal(previousLocationReturn("pending", "", "2026-12-03T08:00:00Z"), null);
});

test("expense events keep the latest return after resubmit clears the claim reason", () => {
  assert.deepEqual(lastExpenseReturnFromEvents([
    { event_type: "submitted", comments: "Claim submitted", created_at: "2026-12-01T00:00:00Z" },
    { event_type: "returned", comments: "Missing GST bill", created_at: "2026-12-02T00:00:00Z", actor_name: "Riya" },
    { event_type: "resubmitted", comments: "Corrected", created_at: "2026-12-03T00:00:00Z" },
    { event_type: "returned", comments: "Wrong amount", created_at: "2026-12-04T00:00:00Z", actor_name: "Asha" }
  ]), {
    note: "Wrong amount",
    returnedAt: "2026-12-04T00:00:00Z",
    returnedBy: "Asha"
  });
  assert.equal(lastExpenseReturnFromEvents([{ event_type: "approved", comments: "ok" }]), null);
});
