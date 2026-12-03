import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, emptyState, hasSent, loadState, markSent, peekStowWatch, pruneState, releaseLock, saveState, touchStowWatch } from "./state.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "irt-state-"));

test("save/load round trip and missing file", () => {
  const dir = tmp();
  const file = join(dir, "s.json");
  assert.deepEqual(loadState(file), emptyState());
  const s = emptyState();
  markSent(s, "stow|abc", { store: "TCD4" }, 1000);
  saveState(s, file);
  assert.equal(hasSent(loadState(file), "stow|abc"), true);
});

test("a corrupt state file is set aside, not fatal", () => {
  const dir = tmp();
  const file = join(dir, "s.json");
  writeFileSync(file, "{not json");
  assert.deepEqual(loadState(file), emptyState());
  assert.equal(existsSync(file), false);
});

test("prune drops entries older than 3 days", () => {
  const s = emptyState();
  const now = 10 * 86_400_000;
  markSent(s, "old", {}, now - 4 * 86_400_000);
  markSent(s, "new", {}, now - 1000);
  pruneState(s, now);
  assert.equal(hasSent(s, "old"), false);
  assert.equal(hasSent(s, "new"), true);
});

test("stow watch reports how long the numbers have been unchanged", () => {
  const s = emptyState();
  assert.equal(touchStowWatch(s, "TCD4", "a", 0).changed, true);
  const w = touchStowWatch(s, "TCD4", "a", 90 * 60_000);
  assert.equal(w.changed, false);
  assert.equal(Math.round(w.staleMin), 90);
  assert.equal(touchStowWatch(s, "TCD4", "b", 100 * 60_000).staleMin, 0);
});

test("stow watch remembers the poll that still showed the previous numbers", () => {
  const s = emptyState();
  touchStowWatch(s, "TCD4", "a", 100);
  const w = touchStowWatch(s, "TCD4", "b", 200);
  assert.equal(w.changedAt, 200);
  assert.equal(w.prevSeenAt, 100);
  const same = touchStowWatch(s, "TCD4", "b", 300); // no new batch: the change time and its predecessor stay
  assert.equal(same.changedAt, 200);
  assert.equal(same.prevSeenAt, 100);
});

test("peekStowWatch reads the watch without moving the saved one", () => {
  const s = emptyState();
  touchStowWatch(s, "TCD4", "a", 100);
  const before = JSON.stringify(s.stowWatch);
  const p = peekStowWatch(s, "TCD4", "b", 200);
  assert.equal(p.prevSeenAt, 100);
  assert.equal(JSON.stringify(s.stowWatch), before);
});

test("lock: second acquire fails until released or stale", () => {
  const file = join(tmp(), "run.lock");
  assert.equal(acquireLock(Date.now(), 60_000, file), true);
  assert.equal(acquireLock(Date.now(), 60_000, file), false);
  releaseLock(file);
  assert.equal(acquireLock(Date.now(), 60_000, file), true);
  assert.equal(acquireLock(Date.now() + 61 * 60_000, 60_000, file), true); // stale lock is taken over
});
