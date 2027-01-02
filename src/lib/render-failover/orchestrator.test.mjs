import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "./config.ts";
import { runTick } from "./orchestrator.ts";
import { RenderApiError } from "./render-client.ts";
import { LockLostError } from "./store.ts";
import { utcMonthStart } from "./clock.ts";

const TOKEN = "rbw_test_token_abcdefghijklmnop";
const HOUR = 3_600_000;
const NAMES = { bot: "dropx-report-bot", ocr: "dropx-report-image-ocr", challan: "dropx-challan-parivahan-worker" };

// 2026-12-04 01:15 IST, inside the night window and in December (UTC).
const NIGHT = "2026-12-03T19:45:00Z";

function defaultState() {
  return {
    activeProvider: "A", modeOverride: null, activeSince: "2026-11-20T00:00:00Z", switchedUtcMonth: null,
    phase: "idle", transition: null, lastEvalNight: null, cooldownUntil: null, endpoints: {}, lastError: null,
    lastEvalAt: null, pinProvider: null, pinUntil: null
  };
}

/** A small simulated world: two Render accounts, the portal row, a clock, and a call log. */
function world({ now = NIGHT, env = {}, state = {}, usage = {}, mode = "live" } = {}) {
  const w = {
    nowMs: Date.parse(now),
    calls: [],
    events: [],
    state: { ...defaultState(), ...state },
    lockOwner: null,
    portal: { token: TOKEN, url: "https://bot-a.onrender.com", connectionState: "open", lastSeenAt: "2026-12-03T19:44:00Z" },
    usage: { A: { total: 1000, last24: 30 }, B: { total: 0, last24: 0 }, ...usage },
    accounts: {}
  };
  const service = (account, role, extra = {}) => ({
    id: `${account}-${role}`, name: NAMES[role], suspended: false, suspenders: [], url: `https://${role}-${account.toLowerCase()}.onrender.com`,
    env: role === "bot" ? { WORKER_TOKEN: TOKEN, PORTAL_URL: "https://ops.example.com" } : {}, healthyAt: 0, failResume: null, ...extra
  });
  w.accounts.A = { services: [service("A", "bot"), service("A", "ocr"), service("A", "challan")] };
  w.accounts.B = {
    services: ["bot", "ocr", "challan"].map((role) => service("B", role, {
      suspended: true, suspenders: ["user"], env: role === "bot" ? { PORTAL_URL: "https://ops.example.com" } : {}
    }))
  };

  const cfg = loadConfig({ render_api_key: "ka", render_api_key_2: "kb", RENDER_FAILOVER_MODE: mode, ...env });
  const find = (id) => Object.values(w.accounts).flatMap((a) => a.services).find((s) => s.id === id);
  const accountOf = (id) => id.split("-")[0];

  const client = (account) => ({
    async listServices() {
      return w.accounts[account].services.map((s) => ({
        id: s.id, name: s.name, type: "web_service", suspended: s.suspended, suspenders: [...s.suspenders], url: s.url, region: "oregon", plan: "free", ownerId: account
      }));
    },
    async bandwidth(id) {
      const { total, last24 } = w.usage[account];
      const isBot = id.endsWith("bot");
      const monthStart = utcMonthStart(new Date(w.nowMs)).getTime();
      const hours = Math.max(Math.floor((w.nowMs - monthStart) / HOUR), 1);
      const lastHours = Math.min(24, hours);
      const earlier = hours - lastHours;
      const values = [];
      for (let i = 0; i < earlier; i++) values.push({ timestamp: new Date(monthStart + i * HOUR).toISOString(), value: isBot ? (total - last24) / Math.max(earlier, 1) : 0 });
      for (let i = 0; i < lastHours; i++) values.push({ timestamp: new Date(w.nowMs - (lastHours - i) * HOUR + 1000).toISOString(), value: isBot ? last24 / lastHours : 0 });
      return [{ unit: "mb", labels: [], values }];
    },
    async suspend(id) {
      const s = find(id);
      w.calls.push(`${account}:suspend:${s.name}`);
      if (w.accounts[account].failSuspend) throw new RenderApiError("boom", 500, "/suspend");
      s.suspended = true; s.suspenders = ["user"];
    },
    async resume(id) {
      const s = find(id);
      if (s.suspenders.some((x) => x !== "user") || w.accounts[account].blockResume) throw new RenderApiError("billing", 400, "/resume");
      if (s.failResume) throw new RenderApiError("nope", s.failResume, "/resume");
      w.calls.push(`${account}:resume:${s.name}`);
      s.suspended = false; s.suspenders = [];
    },
    async deploy(id) { w.calls.push(`${account}:deploy:${find(id).name}`); w.deployedAt = w.nowMs; return "dep-1"; },
    async latestDeploy() { return null; },
    async getEnvVars(id) { return { ...find(id).env }; },
    async setEnvVar(id, key, value) { find(id).env[key] = value; w.calls.push(`${account}:env:${find(id).name}:${key}`); }
  });

  const health = async (url) => {
    const s = Object.values(w.accounts).flatMap((a) => a.services).find((x) => x.url === url);
    if (url === w.externalUrl) return { reachable: true, ok: w.externalOpen, state: w.externalOpen ? "open" : null };
    if (!s || s.suspended || !s.env.WORKER_TOKEN || s.healthyAt > w.nowMs) return { reachable: true, ok: false, state: null };
    if (s.name === NAMES.bot) { w.portal.lastSeenAt = new Date(w.nowMs).toISOString(); w.portal.connectionState = "open"; }
    return { reachable: true, ok: true, state: "open" };
  };

  const store = {
    async load() { return structuredClone(w.state); },
    async save(patch) {
      if (w.lockOwner !== "test") throw new LockLostError("lost");
      for (const [k, v] of Object.entries(patch)) w.state[k] = structuredClone(v);
    },
    async tryLock() { if (w.lockOwner && w.lockOwner !== "test") return false; w.lockOwner = "test"; return true; },
    async unlock() { w.lockOwner = null; },
    async event(kind, level, detail) { w.events.push({ kind, level, detail }); }
  };
  const portal = {
    async workerSettings() { return { ...w.portal }; },
    async setWorkerUrl(url) { w.portal.url = url; w.calls.push(`portal:url:${url}`); }
  };

  w.deps = () => ({
    cfg, store, portal, render: { A: client("A"), B: client("B") }, health,
    now: () => new Date(w.nowMs), sleep: async (ms) => { w.nowMs += ms; },
    portalUrl: "https://ops.example.com", verifyPolls: 2, verifyPollMs: 1000
  });
  w.tick = (opts) => runTick(w.deps(), opts);
  w.kinds = () => w.events.map((e) => e.kind);
  w.svc = (account, role) => w.accounts[account].services.find((s) => s.name === NAMES[role]);
  return w;
}

test("mode off does nothing at all", async () => {
  const w = world({ mode: "off" });
  assert.equal((await w.tick()).status, "off");
  assert.equal(w.calls.length, 0);
  assert.equal(w.lockOwner, null);
});

test("outside the 01:00-03:00 IST window nothing is measured or changed", async () => {
  const w = world({ now: "2026-12-04T05:00:00Z" });
  assert.equal((await w.tick()).status, "outside_window");
  assert.equal(w.events.length, 0);
  assert.deepEqual(w.calls, []);
});

test("a running idle account is suspended as soon as the live bot is open", async () => {
  const w = world({ now: "2026-12-04T05:00:00Z" });
  for (const s of w.accounts.B.services) { s.suspended = false; s.suspenders = []; }
  const result = await w.tick();
  assert.equal(result.status, "outside_window");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.svc("A", "bot").suspended, false);
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.equal(w.svc("B", "ocr").suspended, true);
  assert.equal(w.svc("B", "challan").suspended, true);
  assert.ok(w.kinds().includes("standby_suspended"));
});

test("dry-run never suspends a running idle account", async () => {
  const w = world({ now: "2026-12-04T05:00:00Z", mode: "dry-run" });
  for (const s of w.accounts.B.services) { s.suspended = false; s.suspenders = []; }
  assert.equal((await w.tick()).status, "outside_window");
  assert.equal(w.svc("B", "bot").suspended, false);
  assert.deepEqual(w.calls, []);
});

test("if the idle bot holds WhatsApp, follow it instead of suspending the live session", async () => {
  const w = world({
    now: "2026-12-04T05:00:00Z",
    state: { activeProvider: "B", switchedUtcMonth: "2026-12" }
  });
  for (const s of w.accounts.A.services) { s.suspended = false; s.suspenders = []; }
  w.svc("A", "bot").env.WORKER_TOKEN = TOKEN;
  for (const s of w.accounts.B.services) { s.suspended = false; s.suspenders = []; }
  const result = await w.tick();
  assert.equal(result.status, "switched");
  assert.equal(result.decision.reason, "source_unavailable");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.svc("A", "bot").suspended, false);
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.equal(w.portal.url, "https://bot-a.onrender.com");
});

test("a billing-suspended live account switches immediately, even outside the night window", async () => {
  const w = world({ now: "2026-12-04T05:00:00Z", usage: { A: { total: 4700, last24: 50 } } });
  for (const s of w.accounts.A.services) { s.suspended = true; s.suspenders = ["billing"]; }
  const result = await w.tick();
  assert.equal(result.status, "switched");
  assert.equal(result.decision.reason, "source_unavailable");
  assert.equal(w.state.activeProvider, "B");
  assert.equal(w.svc("B", "bot").suspended, false);
  assert.equal(w.portal.url, "https://bot-b.onrender.com");
});

test("dry-run reports a billing-suspended live account but never starts the spare", async () => {
  const w = world({ now: "2026-12-04T05:00:00Z", mode: "dry-run" });
  for (const s of w.accounts.A.services) { s.suspended = true; s.suspenders = ["billing"]; }
  const result = await w.tick();
  assert.equal(result.status, "dry_run_would_switch");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.deepEqual(w.calls, []);
});

test("a normal night records one check and is not repeated the same night", async () => {
  const w = world();
  const first = await w.tick();
  assert.equal(first.status, "stay");
  assert.equal(w.state.lastEvalNight, "2026-12-04");
  assert.equal((await w.tick()).status, "already_evaluated");
  assert.deepEqual(w.kinds(), ["check_ok"]);
  // The next night evaluates again.
  w.nowMs += 24 * HOUR;
  assert.equal((await w.tick()).status, "stay");
});

test("dry-run measures and reports the decision but never touches a service", async () => {
  const w = world({ mode: "dry-run", usage: { A: { total: 4700, last24: 50 } } });
  const result = await w.tick();
  assert.equal(result.status, "dry_run_would_switch");
  assert.equal(result.decision.reason, "hard_limit");
  assert.deepEqual(w.calls, []);
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.state.phase, "idle");
});

test("projected overflow switches while a quiet day at the same usage does not", async () => {
  // Late in the month so month-to-date is realistic: 4200 MB used, 408 MB below the 4608 MB hard limit.
  const lateNight = "2026-12-27T19:45:00Z";
  const quiet = world({ now: lateNight, usage: { A: { total: 4200, last24: 100 } } });
  assert.equal((await quiet.tick()).status, "stay");
  const busy = world({ now: lateNight, usage: { A: { total: 4200, last24: 450 } } });
  assert.equal((await busy.tick()).status, "switched");
  // Early in the month the same total means a much higher daily rate, so it switches.
  const early = world({ usage: { A: { total: 4200, last24: 100 } } });
  assert.equal((await early.tick()).status, "switched");
});


test("a live switch stops A before B starts, hands B the token, deploys, and records the new home", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  const result = await w.tick();
  assert.equal(result.status, "switched");
  assert.equal(w.state.activeProvider, "B");
  assert.equal(w.state.phase, "idle");
  assert.equal(w.state.transition, null);
  assert.equal(w.state.switchedUtcMonth, "2026-12");
  assert.equal(w.state.cooldownUntil, null);
  assert.equal(w.portal.url, "https://bot-b.onrender.com");
  assert.equal(w.state.endpoints.ocr_url, "https://ocr-b.onrender.com");
  assert.equal(w.svc("B", "bot").env.WORKER_TOKEN, TOKEN);
  assert.equal(w.svc("A", "bot").suspended, true);
  assert.equal(w.svc("B", "bot").suspended, false);
  // Strict ordering: the old bot is suspended before the new bot gets its token or resumes.
  const order = (call) => w.calls.indexOf(call);
  assert.ok(order("A:suspend:dropx-report-bot") >= 0);
  assert.ok(order("A:suspend:dropx-report-bot") < order("B:env:dropx-report-bot:WORKER_TOKEN"));
  assert.ok(order("B:env:dropx-report-bot:WORKER_TOKEN") < order("B:resume:dropx-report-bot"));
  assert.ok(order("B:resume:dropx-report-bot") < order("B:deploy:dropx-report-bot"));
  assert.ok(w.kinds().includes("switch_completed"));
});

test("a slow-booting target keeps the switch in verification across ticks, then completes", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  w.svc("B", "bot").healthyAt = w.nowMs + 12 * 60_000;
  const first = await w.tick();
  assert.equal(first.status, "verifying");
  assert.equal(w.state.phase, "verifying");
  // Still not healthy, also outside the night window: the transition is continued regardless.
  w.nowMs += 5 * 60_000;
  assert.equal((await w.tick()).status, "verifying");
  w.nowMs += 5 * 60_000;
  assert.equal((await w.tick()).status, "verifying");
  w.nowMs += 5 * 60_000;
  const done = await w.tick();
  assert.equal(done.status, "switched");
  assert.equal(w.state.activeProvider, "B");
  // B was resumed and deployed exactly once despite the repeated ticks.
  assert.equal(w.calls.filter((c) => c === "B:resume:dropx-report-bot").length, 1);
  assert.equal(w.calls.filter((c) => c === "B:deploy:dropx-report-bot").length, 1);
});

test("a target that never becomes healthy is rolled back to A with a cooldown", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  w.svc("B", "bot").healthyAt = Infinity;
  assert.equal((await w.tick()).status, "verifying");
  w.nowMs += 41 * 60_000; // past RENDER_FAILOVER_VERIFY_MINUTES (40)
  // Timeout is detected, the target is stopped, A is resumed and confirmed healthy in the same run.
  const finished = await w.tick();
  assert.equal(finished.status, "rolled_back");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.svc("A", "bot").suspended, false);
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.ok(Date.parse(w.state.cooldownUntil) > w.nowMs);
  assert.ok(w.kinds().includes("switch_rolled_back"));
  // An operator re-check inside the cooldown reports instead of immediately retrying a broken target.
  w.nowMs += 10 * HOUR;
  const recheck = await w.tick({ ignoreWindow: true });
  assert.equal(recheck.status, "blocked");
  assert.equal(recheck.decision.why, "cooldown");
  // A full day later the next night tries again; rollback protects A if B is still broken.
  w.nowMs = Date.parse("2026-12-05T19:45:00Z"); // the following night, 01:15 IST
  assert.equal((await w.tick()).status, "verifying");
});

test("a target that cannot be resumed (API 4xx) is rolled back immediately", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  w.svc("B", "bot").failResume = 400;
  await w.tick();
  const finished = w.state.phase === "idle" ? { status: "rolled_back" } : await w.tick();
  assert.equal(finished.status, "rolled_back");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.svc("A", "bot").suspended, false);
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.equal(w.svc("B", "bot").env.WORKER_TOKEN, TOKEN, "token was set but the service stays stopped");
});

test("if A cannot be restored after a failed switch, the state becomes external for an operator", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  w.svc("B", "bot").failResume = 400;
  w.accounts.A.blockResume = true; // A cannot be resumed through the API (e.g. billing suspension)
  const result = await w.tick();
  assert.equal(result.status, "rollback_failed");
  assert.equal(w.state.activeProvider, "external");
  assert.ok(w.kinds().includes("rollback_failed"));
  // Nothing more happens automatically while the provider is unknown.
  w.nowMs += 24 * HOUR;
  assert.equal((await w.tick()).status, "external_active");
});

test("when the old bot cannot be stopped, the switch is rolled back and no second bot ever starts", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  w.accounts.A.failSuspend = true;
  const statuses = [];
  for (let i = 0; i < 8; i++) {
    statuses.push((await w.tick()).status);
    if (w.state.phase === "idle" && statuses.length > 1) break;
  }
  assert.equal(statuses[0], "waiting", "a failed stop is retried on later ticks, not given up at once");
  assert.equal(statuses.at(-1), "rolled_back");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.equal(w.calls.some((c) => c.startsWith("B:resume")), false);
  assert.ok(w.kinds().includes("rollback_started"));
});

test("blocked: target is itself near its limit, or cannot start", async () => {
  const constrained = world({ usage: { A: { total: 4700, last24: 50 }, B: { total: 4300, last24: 10 } } });
  const r1 = await constrained.tick();
  assert.equal(r1.status, "blocked");
  assert.equal(r1.decision.why, "target_constrained");
  assert.deepEqual(constrained.calls, []);

  const billing = world({ usage: { A: { total: 4700, last24: 50 } } });
  billing.svc("B", "bot").suspenders = ["user", "billing"];
  const r2 = await billing.tick();
  assert.equal(r2.decision.why, "target_not_ready");
  assert.equal(billing.state.activeProvider, "A");
  assert.ok(billing.events.some((e) => e.kind === "switch_blocked" && e.level === "error"));
});

test("a pin keeps B through month reset until the pin date", async () => {
  const w = world({
    now: "2026-12-01T20:00:00Z",
    state: { activeProvider: "B", switchedUtcMonth: "2026-11", pinProvider: "B", pinUntil: "2026-12-05T18:30:00.000Z" },
    usage: { A: { total: 0, last24: 0 }, B: { total: 100, last24: 10 } }
  });
  for (const s of w.accounts.A.services) { s.suspended = true; s.suspenders = ["user"]; }
  for (const s of w.accounts.B.services) { s.suspended = false; s.suspenders = []; }
  w.svc("B", "bot").env.WORKER_TOKEN = TOKEN;
  const held = await w.tick();
  assert.equal(held.status, "stay");
  assert.equal(held.decision.why, "pin_hold");
  assert.equal(w.state.activeProvider, "B");
  assert.equal(w.svc("B", "bot").suspended, false);
});

test("on B, the new UTC month returns the workers to A", async () => {
  const w = world({
    now: "2026-12-01T20:00:00Z", // 01:30 IST on 2 Dec; billing month is December
    state: { activeProvider: "B", switchedUtcMonth: "2026-11" },
    usage: { A: { total: 0, last24: 0 }, B: { total: 4500, last24: 60 } }
  });
  // B is the live account here: A is suspended and B's bot runs.
  for (const s of w.accounts.A.services) { s.suspended = true; s.suspenders = ["user"]; }
  for (const s of w.accounts.B.services) { s.suspended = false; s.suspenders = []; }
  w.svc("B", "bot").env.WORKER_TOKEN = TOKEN;
  const result = await w.tick();
  assert.equal(result.status, "switched");
  assert.equal(w.state.activeProvider, "A");
  assert.equal(w.state.switchedUtcMonth, null);
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.equal(w.svc("A", "bot").suspended, false);
  assert.equal(w.portal.url, "https://bot-a.onrender.com");
});

test("month reset waits (and reports) if A is still billing-suspended", async () => {
  const w = world({ now: "2026-12-01T20:00:00Z", state: { activeProvider: "B", switchedUtcMonth: "2026-11" } });
  for (const s of w.accounts.A.services) { s.suspended = true; s.suspenders = ["user", "billing"]; }
  for (const s of w.accounts.B.services) { s.suspended = false; s.suspenders = []; }
  const result = await w.tick();
  assert.equal(result.status, "blocked");
  assert.equal(result.decision.reason, "month_reset");
  assert.equal(w.state.activeProvider, "B");
  assert.equal(w.svc("B", "bot").suspended, false, "B keeps serving until A is startable");
});

test("from an external worker: refuses while it is still connected, proceeds once it is off", async () => {
  const w = world({ state: { activeProvider: "external" } });
  for (const s of w.accounts.A.services) { s.suspended = true; s.suspenders = ["user"]; }
  w.externalUrl = "https://railway.example.com";
  w.portal.url = w.externalUrl;
  w.externalOpen = true;
  const refused = await w.tick({ force: { to: "B" } });
  assert.equal(refused.status, "external_still_running");
  assert.equal(w.svc("B", "bot").suspended, true);
  assert.equal(w.state.activeProvider, "external");
  assert.equal(w.state.phase, "idle");

  w.externalOpen = false;
  const ok = await w.tick({ force: { to: "B" } });
  assert.equal(ok.status, "switched");
  assert.equal(w.state.activeProvider, "B");
  assert.equal(w.state.switchedUtcMonth, "2026-12");
});

test("the external provider is only observed on a normal night, never acted on", async () => {
  const w = world({ state: { activeProvider: "external" }, usage: { A: { total: 4900, last24: 10 } } });
  const result = await w.tick();
  assert.equal(result.status, "external_active");
  assert.deepEqual(w.calls, []);
});

test("a manual switch needs live mode and a startable target", async () => {
  const dry = world({ mode: "dry-run" });
  assert.equal((await dry.tick({ force: { to: "B" } })).status, "refused");
  const live = world();
  live.svc("B", "bot").suspenders = ["user", "billing"];
  assert.equal((await live.tick({ force: { to: "B" } })).status, "refused");
  const same = world();
  assert.equal((await same.tick({ force: { to: "A" } })).status, "noop");
});

test("only one run at a time: a held lock makes the tick a no-op", async () => {
  const w = world({ usage: { A: { total: 4700, last24: 50 } } });
  w.lockOwner = "another-run";
  assert.equal((await w.tick()).status, "locked");
  assert.deepEqual(w.calls, []);
});

test("the database mode override can stop automation, and dry-run pauses an unfinished switch", async () => {
  const off = world({ state: { modeOverride: "off" }, usage: { A: { total: 4700, last24: 50 } } });
  assert.equal((await off.tick()).status, "off");
  assert.deepEqual(off.calls, []);

  const paused = world({ mode: "dry-run", state: { phase: "verifying", transition: { from: "A", to: "B", reason: "hard_limit", startedAt: NIGHT, phaseStartedAt: NIGHT, attempts: 0 } } });
  assert.equal((await paused.tick()).status, "paused");
});

test("a switch that has run for hours is abandoned and handed to an operator without touching services", async () => {
  const w = world({ state: { phase: "verifying", transition: { from: "A", to: "B", reason: "hard_limit", startedAt: "2026-12-03T10:00:00Z", phaseStartedAt: "2026-12-03T10:00:00Z", attempts: 0, targetStartedAt: "2026-12-03T10:00:00Z" } } });
  const result = await w.tick();
  assert.equal(result.status, "transition_abandoned");
  assert.equal(w.state.activeProvider, "external");
  assert.equal(w.state.phase, "idle");
  assert.deepEqual(w.calls, []);
});

test("an unreadable account yields an error without marking the night as checked", async () => {
  const w = world();
  const deps = w.deps();
  deps.render.A.bandwidth = async () => { throw new RenderApiError("down", 503, "/metrics"); };
  const result = await runTick(deps);
  assert.equal(result.status, "error");
  assert.equal(w.state.lastEvalNight, null);
  assert.ok(w.kinds().includes("tick_error"));
  // The same failure on the next tick the same night is not logged again.
  const before = w.events.length;
  await runTick(deps);
  assert.equal(w.events.length, before);
  // The next night logs the same failure again so a stuck missing-key error cannot hide for weeks.
  w.nowMs += 24 * HOUR;
  await runTick(deps);
  assert.equal(w.events.filter((e) => e.kind === "tick_error").length, 2);
  assert.equal(w.state.lastEvalNight, null);
  assert.equal(w.lockOwner, null, "lock is always released");
});

test("an operator check never uses up the night, so the scheduled check still runs", async () => {
  const w = world();
  const manual = await w.tick({ ignoreWindow: true, mode: "dry-run" });
  assert.equal(manual.status, "stay");
  assert.equal(w.state.lastEvalNight, null);
  assert.equal((await w.tick()).status, "stay", "the real window check still happens");
  assert.equal(w.state.lastEvalNight, "2026-12-04");
});
