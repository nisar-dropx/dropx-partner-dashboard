/**
 * Freshness log. IRT is refreshed server-side in batches; this records WHEN each new batch is first
 * seen so we can measure the real cadence (and decide how timely Stow Pendency can be).
 *
 * A line is appended to state/freshness.jsonl only when lastRefreshedAt, dataUntil or iolLastRefresh
 * changes. `observedAt` is when this worker first saw the new value.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./env.mjs";

const STATE_DIR = join(ROOT, "state");
const LOG = join(STATE_DIR, "freshness.jsonl");

export function lastFreshnessRecord() {
  if (!existsSync(LOG)) return null;
  const lines = readFileSync(LOG, "utf8").split("\n").filter(Boolean);
  if (!lines.length) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

export function recordFreshness(rec, { dryRun = false, log = lastFreshnessRecord } = {}) {
  const prev = log();
  // cookieExpiry is included so we can see whether the Amazon login is renewed while a tab stays open.
  const keys = [
    "lastRefreshedAt",
    "dataUntil",
    "iolLastRefresh",
    "cookieExpiry",
    "shipmentsLatestReceivedOn",
    "shipmentsStowTotal",
    "shipmentsPendingTotal",
  ];
  const changed = !prev || keys.some((k) => (prev[k] ?? null) !== (rec[k] ?? null));
  if (changed && !dryRun) {
    mkdirSync(STATE_DIR, { recursive: true });
    appendFileSync(LOG, JSON.stringify(rec) + "\n");
  }
  return { changed, previous: prev };
}
