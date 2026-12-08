import test from "node:test";
import assert from "node:assert/strict";
import { cortexRouteClosed, resolveRouteCompletedAt, routeGraceElapsed, routeGraceEndsAt } from "./cod-eod-route-clock.ts";

test("Cortex close requires an explicit remaining count of zero on every stub", () => {
  assert.equal(cortexRouteClosed([]), false);
  assert.equal(cortexRouteClosed([{ packageSummary: { REMAINING: 0 } }]), true);
  assert.equal(cortexRouteClosed([{ packageSummary: { remaining: 0 } }, { ndPackageSummary: { REMAINING: 0 } }]), true);
  assert.equal(cortexRouteClosed([{ packageSummary: { REMAINING: 1 } }]), false);
  assert.equal(cortexRouteClosed([{ packageSummary: {} }]), false, "missing remaining must not count as closed");
  assert.equal(cortexRouteClosed([{ packageSummary: { REMAINING: 0 } }, { packageSummary: null }]), false);
});

test("route completed timestamp prefers stored then lastStopAt then first-seen", () => {
  assert.equal(resolveRouteCompletedAt({ previouslyStored: 100, closed: true, lastStopAt: 200, firstSeenAt: 300 }), 100);
  assert.equal(resolveRouteCompletedAt({ previouslyStored: null, closed: true, lastStopAt: 200, firstSeenAt: 300 }), 200);
  assert.equal(resolveRouteCompletedAt({ previouslyStored: null, closed: true, lastStopAt: null, firstSeenAt: 300 }), 300);
  assert.equal(resolveRouteCompletedAt({ previouslyStored: null, closed: false, lastStopAt: 200, firstSeenAt: 300 }), null);
});

test("1-hour grace starts at route completion", () => {
  const t0 = Date.parse("2026-12-08T12:00:00+05:30");
  assert.equal(routeGraceEndsAt(t0), t0 + 60 * 60 * 1000);
  assert.equal(routeGraceElapsed(t0, t0 + 59 * 60 * 1000), false);
  assert.equal(routeGraceElapsed(t0, t0 + 60 * 60 * 1000), true);
  assert.equal(routeGraceElapsed(null, t0 + 60 * 60 * 1000), false);
});
