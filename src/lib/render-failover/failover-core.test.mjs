import test from "node:test";
import assert from "node:assert/strict";
import { inIstWindow, istDateKey, utcMonthKey, utcMonthStart, utcNextMonthStart } from "./clock.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { decide } from "./decision.ts";
import { parseBandwidth, projectNextDayMb, sumMb, usedThisMonthMb, UsageError } from "./usage.ts";

const at = (iso) => new Date(iso);

// ---- clock -------------------------------------------------------------------------------

test("IST window is [01:00, 03:00) and handles the UTC date boundary", () => {
  assert.equal(inIstWindow(at("2026-12-03T19:29:59Z"), 1, 3), false); // 00:59:59 IST
  assert.equal(inIstWindow(at("2026-12-03T19:30:00Z"), 1, 3), true); // 01:00 IST
  assert.equal(inIstWindow(at("2026-12-03T21:29:59Z"), 1, 3), true); // 02:59:59 IST
  assert.equal(inIstWindow(at("2026-12-03T21:30:00Z"), 1, 3), false); // 03:00 IST
  // The IST date of a night is the date after the UTC evening that precedes it.
  assert.equal(istDateKey(at("2026-12-03T19:45:00Z")), "2026-12-04");
  assert.equal(istDateKey(at("2026-12-03T21:29:00Z")), "2026-12-04");
});

test("billing month is UTC, so the IST night can still be in the previous month", () => {
  // 01:30 IST on 1 Dec is 20:00 UTC on 30 Nov: Render is still billing November.
  assert.equal(utcMonthKey(at("2026-11-30T20:00:00Z")), "2026-11");
  assert.equal(utcMonthKey(at("2026-12-01T20:00:00Z")), "2026-12");
  assert.equal(utcMonthStart(at("2026-12-15T10:00:00Z")).toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(utcNextMonthStart(at("2026-12-31T23:00:00Z")).toISOString(), "2027-01-01T00:00:00.000Z");
});

// ---- config ------------------------------------------------------------------------------

test("config defaults to dry-run and reads lower- or upper-case keys", () => {
  const config = loadConfig({ render_api_key: "k1", RENDER_API_KEY_2: "k2" });
  assert.equal(config.mode, "dry-run");
  assert.equal(config.accounts.A.apiKey, "k1");
  assert.equal(config.accounts.B.apiKey, "k2");
  assert.equal(config.warnPct, 0.8);
  assert.equal(config.hardPct, 0.9);
  assert.equal(config.accounts.A.includedMb, 5120);
});

test("config rejects unsafe or contradictory values", () => {
  assert.throws(() => loadConfig({ RENDER_FAILOVER_MODE: "yes" }), ConfigError);
  assert.throws(() => loadConfig({ render_api_key: "same", render_api_key_2: "same" }), ConfigError);
  assert.throws(() => loadConfig({ RENDER_BW_WARN_PCT: "0.95", RENDER_BW_HARD_PCT: "0.9" }), ConfigError);
  assert.throws(() => loadConfig({ RENDER_FAILOVER_WINDOW_START_IST: "3", RENDER_FAILOVER_WINDOW_END_IST: "1" }), ConfigError);
  assert.throws(() => loadConfig({ RENDER_A_INCLUDED_MB: "abc" }), ConfigError);
  assert.equal(loadConfig({ RENDER_FAILOVER_MODE: "OFF" }).mode, "off");
});

// ---- usage -------------------------------------------------------------------------------

const series = (points, unit = "mb") => [{ unit, labels: [], values: points.map(([t, value]) => ({ timestamp: t, value })) }];

test("bandwidth parser is strict about unit, shape and values", () => {
  assert.deepEqual(parseBandwidth([]), []);
  assert.equal(parseBandwidth(series([["2026-12-01T01:00:00Z", 2.5]]))[0].mb, 2.5);
  assert.throws(() => parseBandwidth(series([["2026-12-01T01:00:00Z", 1]], "bytes")), UsageError);
  assert.throws(() => parseBandwidth(series([["2026-12-01T01:00:00Z", -1]])), UsageError);
  assert.throws(() => parseBandwidth(series([["not a date", 1]])), UsageError);
  assert.throws(() => parseBandwidth({ error: "x" }), UsageError);
});

function hourly(now, totalMb, last24Mb) {
  const monthStart = utcMonthStart(now).getTime();
  const nowMs = now.getTime();
  const points = [];
  const earlierHours = Math.max(Math.floor((nowMs - 24 * 3_600_000 - monthStart) / 3_600_000), 0);
  const lastHours = Math.min(24, Math.floor((nowMs - monthStart) / 3_600_000));
  for (let i = 0; i < earlierHours; i++) points.push({ t: monthStart + i * 3_600_000, mb: (totalMb - last24Mb) / earlierHours });
  for (let i = 0; i < lastHours; i++) points.push({ t: nowMs - (lastHours - i) * 3_600_000 + 1, mb: last24Mb / lastHours });
  return points;
}

test("used is month-to-date and ignores points outside the month", () => {
  const now = at("2026-12-10T00:00:00Z");
  const points = [{ t: at("2026-11-30T12:00:00Z").getTime(), mb: 900 }, { t: at("2026-12-02T12:00:00Z").getTime(), mb: 40 }];
  assert.equal(usedThisMonthMb(points, now), 40);
  assert.equal(sumMb(points), 940);
});

test("projection uses the busiest of the 24h, 72h and month-to-date daily rates, with margin", () => {
  const now = at("2026-12-20T00:00:00Z");
  const quiet = hourly(now, 1000, 20);
  const burst = hourly(now, 1000, 400);
  const quietProjection = projectNextDayMb(quiet, now, 1);
  const burstProjection = projectNextDayMb(burst, now, 1);
  assert.ok(quietProjection < 100, `quiet ${quietProjection}`);
  assert.ok(burstProjection >= 395, `burst ${burstProjection}`);
  assert.ok(Math.abs(projectNextDayMb(burst, now, 1.25) - burstProjection * 1.25) < 1e-6);
});

test("projection stays finite on the first hour of a month", () => {
  const now = at("2026-12-01T00:20:00Z");
  const value = projectNextDayMb([{ t: now.getTime() - 60_000, mb: 3 }], now, 1.25);
  assert.ok(Number.isFinite(value) && value >= 0);
  assert.equal(projectNextDayMb([], now, 1.25), 0);
});

// ---- decision ----------------------------------------------------------------------------

const base = (over = {}) => ({
  now: at("2026-12-04T19:45:00Z"),
  warnPct: 0.8,
  hardPct: 0.9,
  active: "A",
  switchedUtcMonth: null,
  cooldownUntil: null,
  activeUsage: { usedMb: 1000, includedMb: 5120, projectedNextDayMb: 100 },
  otherUsage: { usedMb: 0, includedMb: 5120, projectedNextDayMb: 0 },
  otherReady: { ok: true },
  ...over
});

test("below the warning level never switches, however high the projection", () => {
  const d = decide(base({ activeUsage: { usedMb: 4000, includedMb: 5120, projectedNextDayMb: 9999 } }));
  assert.equal(d.kind, "stay");
  assert.equal(d.why, "below_warn");
});

test("warning level with a projection that fits stays; one that does not switches", () => {
  // warn 4096, hard 4608. Used 4200 leaves 408 MB of headroom.
  assert.equal(decide(base({ activeUsage: { usedMb: 4200, includedMb: 5120, projectedNextDayMb: 125 } })).kind, "stay");
  const d = decide(base({ activeUsage: { usedMb: 4200, includedMb: 5120, projectedNextDayMb: 500 } }));
  assert.equal(d.kind, "switch");
  assert.equal(d.reason, "projected_hard");
  assert.equal(d.to, "B");
});

test("the hard limit switches even with zero projected use", () => {
  const d = decide(base({ activeUsage: { usedMb: 4608, includedMb: 5120, projectedNextDayMb: 0 } }));
  assert.deepEqual([d.kind, d.reason], ["switch", "hard_limit"]);
});

test("a spare account returns to the primary once the UTC month changes", () => {
  const input = base({ active: "B", switchedUtcMonth: "2026-11", now: at("2026-12-01T20:00:00Z") });
  const d = decide(input);
  assert.deepEqual([d.kind, d.to, d.reason], ["switch", "A", "month_reset"]);
  // Same month: stay on the spare account.
  assert.equal(decide(base({ active: "B", switchedUtcMonth: "2026-12", now: at("2026-12-04T19:45:00Z") })).kind, "stay");
  // Unknown start month never triggers a reset by itself.
  assert.equal(decide(base({ active: "B", switchedUtcMonth: null })).kind, "stay");
});

test("a pin holds the spare account through month reset until the pin expires", () => {
  const pinned = decide(base({
    active: "B", switchedUtcMonth: "2026-11", now: at("2026-12-01T20:00:00Z"),
    pinProvider: "B", pinUntil: "2026-12-05T18:30:00.000Z"
  }));
  assert.deepEqual([pinned.kind, pinned.why], ["stay", "pin_hold"]);
  const expired = decide(base({
    active: "B", switchedUtcMonth: "2026-11", now: at("2026-12-06T20:00:00Z"),
    pinProvider: "B", pinUntil: "2026-12-05T18:30:00.000Z"
  }));
  assert.deepEqual([expired.kind, expired.to, expired.reason], ["switch", "A", "month_reset"]);
});

test("a switch is blocked, with the reason, when the target is not usable", () => {
  const hot = { activeUsage: { usedMb: 4700, includedMb: 5120, projectedNextDayMb: 0 } };
  assert.equal(decide(base({ ...hot, otherReady: { ok: false, reason: "billing" } })).why, "target_not_ready");
  assert.equal(decide(base({ ...hot, otherUsage: null })).why, "target_not_ready");
  assert.equal(decide(base({ ...hot, otherUsage: { usedMb: 4200, includedMb: 5120, projectedNextDayMb: 0 } })).why, "target_constrained");
  const cooling = decide(base({ ...hot, cooldownUntil: "2026-12-05T10:00:00Z" }));
  assert.equal(cooling.why, "cooldown");
  assert.equal(decide(base({ ...hot, cooldownUntil: "2026-12-01T10:00:00Z" })).kind, "switch");
});

// ---- provisioning ------------------------------------------------------------------------

import { botMonorepoOverrides, buildCreateBody, missingEnv, standbyEnv } from "./provision.ts";

const detail = {
  type: "web_service", name: "dropx-report-bot", repo: "https://github.com/org/worker", branch: "main", autoDeploy: "yes", rootDir: "",
  serviceDetails: {
    env: "docker", runtime: "docker", plan: "free", region: "oregon", healthCheckPath: "/health", numInstances: 3,
    envSpecificDetails: { dockerCommand: "", dockerContext: ".", dockerfilePath: "./Dockerfile" },
    url: "https://dropx-report-bot.onrender.com", sshAddress: "never-copied"
  }
};

test("the standby bot never receives WORKER_TOKEN, other workers get every variable", () => {
  const env = { WORKER_TOKEN: "rbw_secret", PORTAL_URL: "https://ops", DIRECT_ALERT_JIDS: "x" };
  assert.deepEqual(standbyEnv("bot", env).map((e) => e.key), ["PORTAL_URL", "DIRECT_ALERT_JIDS"]);
  assert.equal(standbyEnv("ocr", { WORKER_TOKEN: "kept for non-bot" }).length, 1);
  assert.deepEqual(missingEnv("bot", env, { PORTAL_URL: "https://ops" }).map((e) => e.key), ["DIRECT_ALERT_JIDS"]);
});

test("create body mirrors the source service and copies only what Render accepts", () => {
  const body = buildCreateBody(detail, "tea-b", "bot", { WORKER_TOKEN: "rbw_secret", PORTAL_URL: "https://ops" });
  assert.equal(body.ownerId, "tea-b");
  assert.equal(body.repo, detail.repo);
  assert.equal(body.autoDeploy, "yes");
  assert.equal(body.serviceDetails.plan, "free");
  assert.equal(body.serviceDetails.runtime, "docker");
  assert.equal(body.serviceDetails.numInstances, 1, "a standby never runs more than one instance");
  assert.deepEqual(body.serviceDetails.envSpecificDetails, { dockerContext: ".", dockerfilePath: "./Dockerfile" });
  assert.deepEqual(body.envVars, [{ key: "PORTAL_URL", value: "https://ops" }]);
  assert.equal(JSON.stringify(body).includes("rbw_secret"), false);
  assert.equal("rootDir" in body, false);
});

test("monorepo fallback builds the bot from this repository without auto-deploy", () => {
  const body = buildCreateBody(detail, "tea-b", "bot", {}, botMonorepoOverrides());
  assert.equal(body.repo, "https://github.com/nisar-dropx/dropx-partner-dashboard");
  assert.equal(body.rootDir, "workers/whatsapp-report-bot");
  assert.equal(body.autoDeploy, "no");
});
