/**
 * Local state (state/sent-alerts.json): what was already sent, which daily jobs are done, the Stow Pendency
 * data-staleness watch and the last poll time. Written atomically (temp file + rename).
 * Also a simple run lock so two Task Scheduler ticks never overlap.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./env.mjs";

export const STATE_DIR = join(ROOT, "state");
export const STATE_FILE = join(STATE_DIR, "sent-alerts.json");
const LOCK_FILE = join(STATE_DIR, "run.lock");

const KEEP_MS = 3 * 24 * 3600_000;

export function emptyState() {
  return { version: 1, sent: {}, jobsDone: {}, stowWatch: {}, openRefs: [], lastPollAt: null };
}

export function loadState(file = STATE_FILE) {
  if (!existsSync(file)) return emptyState();
  try {
    return { ...emptyState(), ...JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    // A corrupt state file must not stop alerting; keep a copy for inspection and start clean.
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* ignore */
    }
    return emptyState();
  }
}

export function saveState(state, file = STATE_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, file);
}

/** Drops sent/job entries older than 3 days so the file stays small. */
export function pruneState(state, nowMs) {
  for (const bucket of ["sent", "jobsDone"]) {
    for (const [k, v] of Object.entries(state[bucket])) {
      const at = typeof v === "number" ? v : v?.at;
      if (typeof at === "number" && nowMs - at > KEEP_MS) delete state[bucket][k];
    }
  }
  for (const [k, v] of Object.entries(state.jobAttempts ?? {})) {
    if (typeof v?.at === "number" && nowMs - v.at > KEEP_MS) delete state.jobAttempts[k];
  }
  return state;
}

export const hasSent = (state, key) => Boolean(state.sent[key]);
export const markSent = (state, key, meta, nowMs) => {
  state.sent[key] = { at: nowMs, ...meta };
};
export const isJobDone = (state, key) => Boolean(state.jobsDone[key]);
export const markJobDone = (state, key, nowMs, outcome = "sent") => {
  state.jobsDone[key] = { at: nowMs, outcome };
};
export const doneJobKeys = (state) => new Set(Object.keys(state.jobsDone));

/**
 * Tracks when a store's shipment stow numbers last CHANGED. Stow Pendency only alerts while this is recent,
 * so we never page a store about numbers that have not moved for hours (IRT refreshes in batches).
 * @returns {{changedAt: number, staleMin: number, changed: boolean}}
 */
/**
 * Records what a poll saw for one store's IRT shipment numbers.
 *   changedAt   when the numbers were first seen with this fingerprint (a new IRT batch)
 *   prevSeenAt  the last poll that still showed the PREVIOUS numbers (null before the second distinct reading)
 * A batch that first appears at poll N was published after poll N-1, so prevSeenAt is the earliest moment the
 * current numbers can be dated from. Stow Pendency relies on it (see alerts/stow-pendency.mjs).
 */
export function touchStowWatch(state, store, fingerprint, nowMs) {
  const prev = state.stowWatch[store];
  const changed = !prev || prev.fingerprint !== fingerprint;
  const rec = changed
    ? { fingerprint, changedAt: nowMs, prevSeenAt: prev?.seenAt ?? null, seenAt: nowMs }
    : { ...prev, seenAt: nowMs };
  state.stowWatch[store] = rec;
  return { changed, changedAt: rec.changedAt, prevSeenAt: rec.prevSeenAt, staleMin: (nowMs - rec.changedAt) / 60_000 };
}

/** Same as touchStowWatch but read-only: preview and --group runs must not move the saved watch. */
export function peekStowWatch(state, store, fingerprint, nowMs) {
  const copy = { stowWatch: { [store]: state.stowWatch[store] ? { ...state.stowWatch[store] } : undefined } };
  return touchStowWatch(copy, store, fingerprint, nowMs);
}

/** Returns true if the lock was taken. A lock older than maxAgeMs is considered abandoned. */
export function acquireLock(nowMs = Date.now(), maxAgeMs = 20 * 60_000, file = LOCK_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) {
    const age = nowMs - statSync(file).mtimeMs;
    if (age < maxAgeMs) return false;
  }
  writeFileSync(file, String(process.pid));
  return true;
}

export function releaseLock(file = LOCK_FILE) {
  try {
    unlinkSync(file);
  } catch {
    /* ignore */
  }
}
