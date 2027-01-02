import { inIstWindow, istDateKey, utcMonthKey, utcMonthStart } from "./clock.ts";
import { ConfigError, otherAccount, ROLES, type FailoverConfig } from "./config.ts";
import { decide, type Decision } from "./decision.ts";
import type { RenderClient } from "./render-client.ts";
import { LockLostError, type HealthProbe, type PortalApi, type StatePatch, type StoreApi } from "./store.ts";
import { parseBandwidth, projectNextDayMb, sumMb, usedThisMonthMb, type BandwidthPoint } from "./usage.ts";
import type {
  AccountId, FailoverMode, FailoverState, Phase, RenderServiceInfo, ServiceRole, SwitchReason, SwitchTransition, UsageSnapshot
} from "./types.ts";

export type OrchestratorDeps = {
  cfg: FailoverConfig;
  store: StoreApi;
  portal: PortalApi;
  render: { A: RenderClient | null; B: RenderClient | null };
  health: HealthProbe;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** PORTAL_URL given to a standby worker that has none. */
  portalUrl: string;
  /** Absolute epoch ms after which a tick stops and resumes on the next one. */
  deadlineMs?: number;
  verifyPolls?: number;
  verifyPollMs?: number;
};

export type TickOptions = {
  force?: { to: AccountId; reason?: SwitchReason };
  /** Operator runs (CLI) may evaluate outside the night window and more than once a night. */
  ignoreWindow?: boolean;
  /** Operator runs state their own mode, so a stored override can never make a "check" act. */
  mode?: FailoverMode;
};

export type TickResult = { status: string; [key: string]: unknown };

const LOCK_TTL_SECONDS = 330;
const MAX_ATTEMPTS = 4;
const DEPLOY_IN_PROGRESS = ["created", "queued", "build_in_progress", "update_in_progress", "pre_deploy_in_progress"];

type RoleServices = Partial<Record<ServiceRole, RenderServiceInfo>>;
type Measured =
  | { ok: true; usage: UsageSnapshot; perService: Record<string, number> }
  | { ok: false; error: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const round = (value: number) => Math.round(value * 10) / 10;

function client(deps: OrchestratorDeps, account: AccountId): RenderClient {
  const found = deps.render[account];
  if (!found) throw new ConfigError(`The Render API key for account ${account} is not configured.`);
  return found;
}

export async function roleServices(deps: OrchestratorDeps, account: AccountId) {
  const all = await client(deps, account).listServices();
  const roles: RoleServices = {};
  for (const role of ROLES) roles[role] = all.find((service) => service.name === deps.cfg.services[role]);
  return { all, roles };
}

const rolesInOrder = (roles: RoleServices) => ROLES.map((role) => roles[role]).filter((s): s is RenderServiceInfo => Boolean(s));

/** Whole-workspace usage this billing month: Render bills the workspace, not the service. */
export async function measureUsage(deps: OrchestratorDeps, account: AccountId) {
  const api = client(deps, account);
  const now = deps.now();
  const start = utcMonthStart(now).toISOString();
  const points: BandwidthPoint[] = [];
  const perService: Record<string, number> = {};
  for (const service of await api.listServices()) {
    const parsed = parseBandwidth(await api.bandwidth(service.id, start, now.toISOString()));
    perService[service.name] = round(sumMb(parsed));
    points.push(...parsed);
  }
  const usage: UsageSnapshot = {
    usedMb: round(usedThisMonthMb(points, now)),
    includedMb: deps.cfg.accounts[account]!.includedMb,
    projectedNextDayMb: round(projectNextDayMb(points, now, deps.cfg.safetyFactor))
  };
  return { usage, perService };
}

async function safeMeasure(deps: OrchestratorDeps, account: AccountId): Promise<Measured> {
  if (!deps.render[account] || !deps.cfg.accounts[account]) return { ok: false, error: "API key not configured" };
  try {
    return { ok: true, ...(await measureUsage(deps, account)) };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

/** Can this account start the bot? A billing suspension cannot be cleared through the API. */
export async function checkReady(deps: OrchestratorDeps, account: AccountId): Promise<{ ok: boolean; reason?: string }> {
  if (!deps.render[account]) return { ok: false, reason: `The Render API key for account ${account} is not configured.` };
  try {
    const { roles } = await roleServices(deps, account);
    const bot = roles.bot;
    if (!bot) return { ok: false, reason: `${deps.cfg.services.bot} does not exist on account ${account}.` };
    const blockers = bot.suspenders.filter((entry) => entry !== "user");
    if (bot.suspended && blockers.length) return { ok: false, reason: `${bot.name} on account ${account} is suspended by ${blockers.join(", ")} and cannot be resumed by the API.` };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `Account ${account} could not be read: ${message(error)}` };
  }
}

/**
 * Render can billing-suspend the live account at any hour. Waiting for the 01:00 IST
 * bandwidth check would leave WhatsApp down. This runs on every tick.
 */
async function maybeEmergencySwitch(deps: OrchestratorDeps, state: FailoverState, mode: FailoverMode): Promise<TickResult | null> {
  if (state.activeProvider !== "A" && state.activeProvider !== "B") return null;
  const active = state.activeProvider;
  const activeReady = await checkReady(deps, active);
  if (activeReady.ok) return null;
  if (!/suspended by/i.test(activeReady.reason || "")) return null;

  const other = otherAccount(active);
  const otherReady = await checkReady(deps, other);
  const now = deps.now();
  if (!otherReady.ok) {
    const detail = { from: active, to: other, reason: "source_unavailable", why: "target_not_ready", detail: otherReady.reason, source: activeReady.reason };
    await event(deps, "switch_blocked", "error", detail);
    await commit(deps, state, { lastError: `Account ${active} is down and account ${other} cannot start: ${otherReady.reason}` });
    return { status: "blocked", decision: detail };
  }
  if (mode !== "live") {
    await event(deps, "dry_run_would_switch", "warn", { from: active, to: other, reason: "source_unavailable", source: activeReady.reason });
    return { status: "dry_run_would_switch", decision: { kind: "switch", to: other, reason: "source_unavailable" } };
  }
  const next = await startTransition(deps, state, other, "source_unavailable", { source: activeReady.reason, at: now.toISOString() });
  return { ...(await advance(deps, next)), decision: { kind: "switch", to: other, reason: "source_unavailable" } };
}

type BotLive = { running: boolean; open: boolean; url: string | null };

async function readBotLive(deps: OrchestratorDeps, account: AccountId): Promise<BotLive> {
  const { roles } = await roleServices(deps, account);
  const bot = roles.bot;
  if (!bot) return { running: false, open: false, url: null };
  const running = !bot.suspended;
  if (!running || !bot.url) return { running, open: false, url: bot.url ?? null };
  const probe = await deps.health(bot.url);
  return { running, open: Boolean(probe.ok && probe.state === "open"), url: bot.url };
}

async function suspendAccountWorkers(deps: OrchestratorDeps, account: AccountId): Promise<string[]> {
  const { roles } = await roleServices(deps, account);
  const api = client(deps, account);
  const suspended: string[] = [];
  for (const service of rolesInOrder(roles)) {
    if (service.suspended) continue;
    await api.suspend(service.id);
    suspended.push(service.name);
  }
  return suspended;
}

/**
 * Only one Render account may run the workers. Every live tick:
 * - if the idle bot is the one holding WhatsApp, follow it instead of suspending the live session;
 * - if the recorded account is open, suspend the other account's bot/OCR/challan.
 */
async function maybeKeepSingleLive(deps: OrchestratorDeps, state: FailoverState, mode: FailoverMode): Promise<TickResult | null> {
  if (state.activeProvider !== "A" && state.activeProvider !== "B") return null;
  const active = state.activeProvider;
  const idle = otherAccount(active);
  let activeBot: BotLive;
  let idleBot: BotLive;
  try {
    activeBot = await readBotLive(deps, active);
    idleBot = await readBotLive(deps, idle);
  } catch (error) {
    await event(deps, "standby_check_failed", "error", { active, idle, error: message(error) });
    return null;
  }

  if (idleBot.open && !activeBot.open) {
    const detail = { from: active, to: idle, reason: "source_unavailable", why: "idle_holds_session" };
    if (mode !== "live") {
      await event(deps, "dry_run_would_switch", "warn", detail);
      return { status: "dry_run_would_switch", decision: { kind: "switch", to: idle, reason: "source_unavailable" } };
    }
    const next = await startTransition(deps, state, idle, "source_unavailable", detail);
    return { ...(await advance(deps, next)), decision: { kind: "switch", to: idle, reason: "source_unavailable" } };
  }

  if (mode === "live" && activeBot.open && idleBot.running) {
    try {
      const suspended = await suspendAccountWorkers(deps, idle);
      if (suspended.length) await event(deps, "standby_suspended", "warn", { account: idle, services: suspended });
    } catch (error) {
      await event(deps, "standby_suspend_failed", "error", { account: idle, error: message(error) });
    }
  }
  return null;
}

const event = (deps: OrchestratorDeps, kind: string, level: "info" | "warn" | "error", detail: Record<string, unknown> = {}) =>
  deps.store.event(kind, level, detail);

async function commit(deps: OrchestratorDeps, state: FailoverState, patch: StatePatch): Promise<FailoverState> {
  await deps.store.save(patch);
  return { ...state, ...patch } as FailoverState;
}

async function toPhase(deps: OrchestratorDeps, state: FailoverState, phase: Phase, extra: Partial<SwitchTransition> = {}) {
  const transition: SwitchTransition = { ...state.transition!, ...extra, phaseStartedAt: deps.now().toISOString(), attempts: 0 };
  return { state: await commit(deps, state, { phase, transition }) };
}

type PhaseOutcome = { state: FailoverState; stop?: TickResult };

export async function startTransition(deps: OrchestratorDeps, state: FailoverState, to: AccountId, reason: SwitchReason, usage?: Record<string, unknown>) {
  const at = deps.now().toISOString();
  const transition: SwitchTransition = { from: state.activeProvider, to, reason, startedAt: at, phaseStartedAt: at, attempts: 0, usage };
  const next = await commit(deps, state, { phase: "stopping_source", transition });
  await event(deps, "switch_started", "warn", { from: transition.from, to, reason, usage });
  return next;
}

/** A failed step is retried on later ticks; after MAX_ATTEMPTS the switch is rolled back. */
async function retryOrRollback(deps: OrchestratorDeps, state: FailoverState, reason: string): Promise<PhaseOutcome> {
  const transition = state.transition!;
  const attempts = (transition.attempts ?? 0) + 1;
  if (attempts >= MAX_ATTEMPTS) return beginRollback(deps, state, reason);
  await event(deps, "step_retry", "warn", { phase: state.phase, attempt: attempts, reason });
  const next = await commit(deps, state, { transition: { ...transition, attempts } });
  return { state: next, stop: { status: "waiting", phase: state.phase, attempt: attempts, reason } };
}

async function beginRollback(deps: OrchestratorDeps, state: FailoverState, reason: string): Promise<PhaseOutcome> {
  await event(deps, "rollback_started", "error", { from: state.transition!.from, to: state.transition!.to, phase: state.phase, reason });
  return toPhase(deps, state, "rolling_back", { rollbackReason: reason });
}

async function cancelTransition(deps: OrchestratorDeps, state: FailoverState, kind: string, reason: string): Promise<PhaseOutcome> {
  await event(deps, kind, "error", { reason });
  const next = await commit(deps, state, { phase: "idle", transition: null, lastError: reason });
  return { state: next, stop: { status: kind, reason } };
}

async function phaseStopSource(deps: OrchestratorDeps, state: FailoverState): Promise<PhaseOutcome> {
  const transition = state.transition!;
  if (transition.from === "external") {
    // Nothing on Render to stop. The external worker must already be off, or two WhatsApp
    // sessions would fight over the same login.
    const settings = await deps.portal.workerSettings();
    if (settings.url) {
      const probe = await deps.health(settings.url);
      if (probe.ok && probe.state === "open") {
        return cancelTransition(deps, state, "external_still_running", `The worker at ${settings.url} is still connected. Stop it first, then run the switch again.`);
      }
    }
    return toPhase(deps, state, "starting_target");
  }

  const from = transition.from as AccountId;
  let roles: RoleServices;
  try {
    roles = (await roleServices(deps, from)).roles;
  } catch (error) {
    return retryOrRollback(deps, state, `Source account ${from} unreadable: ${message(error)}`);
  }
  const api = client(deps, from);
  const errors: string[] = [];
  for (const service of rolesInOrder(roles)) {
    if (service.suspended) continue;
    try {
      await api.suspend(service.id);
    } catch (error) {
      errors.push(`${service.name}: ${message(error)}`);
      if (service.name === deps.cfg.services.bot) break;
    }
  }
  if (!errors.length) {
    const pollMs = deps.verifyPollMs ?? 4000;
    for (let attempt = 0; attempt < 5; attempt++) {
      const fresh = await api.listServices();
      const stopped = rolesInOrder(roles).every((service) => fresh.find((entry) => entry.id === service.id)?.suspended === true);
      let botIdle = true;
      if (stopped && roles.bot?.url) {
        const probe = await deps.health(roles.bot.url);
        botIdle = !(probe.ok && probe.state === "open");
      }
      if (stopped && botIdle) return toPhase(deps, state, "starting_target");
      await deps.sleep(pollMs);
    }
    errors.push("The source services still report as running.");
  }
  return retryOrRollback(deps, state, `Could not stop the source workers: ${errors.join("; ")}`);
}

async function phaseStartTarget(deps: OrchestratorDeps, state: FailoverState): Promise<PhaseOutcome> {
  const transition = state.transition!;
  const to = transition.to;
  const api = client(deps, to);
  let roles: RoleServices;
  try {
    roles = (await roleServices(deps, to)).roles;
  } catch (error) {
    return retryOrRollback(deps, state, `Target account ${to} unreadable: ${message(error)}`);
  }
  const bot = roles.bot;
  if (!bot) return beginRollback(deps, state, `${deps.cfg.services.bot} does not exist on account ${to}.`);
  const blockers = bot.suspenders.filter((entry) => entry !== "user");
  if (bot.suspended && blockers.length) return beginRollback(deps, state, `${bot.name} is suspended by ${blockers.join(", ")} on account ${to}.`);

  const settings = await deps.portal.workerSettings();
  if (!settings.token) return beginRollback(deps, state, "Report Bot has no worker token to give the standby worker.");

  // The standby bot is created without WORKER_TOKEN so it cannot start by accident. It gets the
  // real token only here, after the other worker is confirmed stopped.
  try {
    const env = await api.getEnvVars(bot.id);
    if (env.WORKER_TOKEN !== settings.token) await api.setEnvVar(bot.id, "WORKER_TOKEN", settings.token);
    if (!env.PORTAL_URL) await api.setEnvVar(bot.id, "PORTAL_URL", deps.portalUrl);
  } catch (error) {
    return retryOrRollback(deps, state, `Could not set the worker environment: ${message(error)}`);
  }

  try {
    if (bot.suspended) await api.resume(bot.id);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 0;
    const reason = `Could not resume ${bot.name} on account ${to}: ${message(error)}`;
    return status >= 400 && status < 500 ? beginRollback(deps, state, reason) : retryOrRollback(deps, state, reason);
  }

  if (!transition.botDeployTriggered) {
    try {
      const latest = await api.latestDeploy(bot.id).catch(() => null);
      const running = latest
        && DEPLOY_IN_PROGRESS.includes(latest.status)
        && Date.parse(latest.createdAt) >= Date.parse(transition.phaseStartedAt) - 60_000;
      // A fresh deploy makes the new token take effect and brings the standby up to the latest code.
      if (!running) await api.deploy(bot.id);
    } catch (error) {
      return retryOrRollback(deps, state, `Could not deploy ${bot.name}: ${message(error)}`);
    }
  }

  const warnings: string[] = [];
  for (const role of ["ocr", "challan"] as ServiceRole[]) {
    const service = roles[role];
    if (!service) {
      warnings.push(`${deps.cfg.services[role]} is not provisioned on account ${to}`);
      continue;
    }
    try {
      if (service.suspended) await api.resume(service.id);
    } catch (error) {
      warnings.push(`${service.name}: ${message(error)}`);
    }
  }
  await event(deps, "target_started", warnings.length ? "warn" : "info", { to, warnings });
  return toPhase(deps, state, "verifying", { targetStartedAt: deps.now().toISOString(), botDeployTriggered: true });
}

async function phaseVerify(deps: OrchestratorDeps, state: FailoverState): Promise<PhaseOutcome> {
  const transition = state.transition!;
  const to = transition.to;
  const startedAt = Date.parse(transition.targetStartedAt ?? transition.phaseStartedAt);
  const polls = deps.verifyPolls ?? 6;
  let last: Record<string, unknown> = {};

  for (let poll = 0; poll < polls; poll++) {
    let roles: RoleServices | null = null;
    try {
      roles = (await roleServices(deps, to)).roles;
    } catch (error) {
      last = { error: message(error) };
    }
    const bot = roles?.bot;
    if (bot?.url) {
      const probe = await deps.health(bot.url);
      const settings = await deps.portal.workerSettings().catch(() => null);
      const heartbeat = settings?.lastSeenAt ? Date.parse(settings.lastSeenAt) >= startedAt : false;
      last = { reachable: probe.reachable, state: probe.state, portalState: settings?.connectionState ?? null, heartbeat };
      if (probe.ok && probe.state === "open" && heartbeat && settings?.connectionState === "open") {
        return finalize(deps, state, bot, roles!);
      }
    }
    if (deps.deadlineMs && deps.now().getTime() >= deps.deadlineMs) break;
    if (poll < polls - 1) await deps.sleep(deps.verifyPollMs ?? 10_000);
  }

  const waitedMs = deps.now().getTime() - startedAt;
  if (waitedMs > deps.cfg.verifyTimeoutMinutes * 60_000) {
    return beginRollback(deps, state, `The worker on account ${to} was not healthy after ${deps.cfg.verifyTimeoutMinutes} minutes.`);
  }
  return { state, stop: { status: "verifying", waitedMinutes: round(waitedMs / 60_000), ...last } };
}

async function finalize(deps: OrchestratorDeps, state: FailoverState, bot: RenderServiceInfo, roles: RoleServices): Promise<PhaseOutcome> {
  const transition = state.transition!;
  const now = deps.now();
  const warnings: string[] = [];
  try {
    await deps.portal.setWorkerUrl(bot.url!);
  } catch (error) {
    // The worker also reports its own public URL to the portal, so this is a belt-and-braces write.
    warnings.push(message(error));
  }
  const endpoints: Record<string, string> = { bot_url: bot.url! };
  if (roles.ocr?.url) endpoints.ocr_url = roles.ocr.url;
  if (roles.challan?.url) endpoints.challan_url = roles.challan.url;
  const next = await commit(deps, state, {
    activeProvider: transition.to,
    activeSince: now.toISOString(),
    switchedUtcMonth: transition.to === "A" ? null : utcMonthKey(now),
    phase: "idle",
    transition: null,
    endpoints,
    cooldownUntil: null,
    lastError: null
  });
  await event(deps, "switch_completed", "warn", {
    from: transition.from, to: transition.to, reason: transition.reason, botUrl: bot.url, warnings,
    minutes: round((now.getTime() - Date.parse(transition.startedAt)) / 60_000)
  });
  return { state: next, stop: { status: "switched", to: transition.to, botUrl: bot.url } };
}

async function endRollback(deps: OrchestratorDeps, state: FailoverState, restored: boolean, detail: Record<string, unknown>): Promise<PhaseOutcome> {
  const transition = state.transition!;
  const now = deps.now();
  const reason = transition.rollbackReason ?? "unknown";
  const active = restored ? transition.from : "external";
  const next = await commit(deps, state, {
    activeProvider: active,
    phase: "idle",
    transition: null,
    cooldownUntil: restored ? new Date(now.getTime() + deps.cfg.cooldownHours * 3_600_000).toISOString() : null,
    lastError: restored ? `Switch to ${transition.to} rolled back: ${reason}` : `Rollback failed (${reason}). Manual action needed.`
  });
  await event(deps, restored ? "switch_rolled_back" : "rollback_failed", "error", { from: transition.from, to: transition.to, reason, ...detail });
  return { state: next, stop: { status: restored ? "rolled_back" : "rollback_failed", reason } };
}

async function phaseRollback(deps: OrchestratorDeps, state: FailoverState): Promise<PhaseOutcome> {
  const transition = state.transition!;
  const { from, to } = transition;
  const errors: string[] = [];
  const phaseStarted = Date.parse(transition.phaseStartedAt);
  const timedOut = deps.now().getTime() - phaseStarted > deps.cfg.verifyTimeoutMinutes * 60_000;

  // 1. Make sure the target is not running, so only one worker can hold the WhatsApp login.
  try {
    const targetApi = client(deps, to);
    for (const service of rolesInOrder((await roleServices(deps, to)).roles)) {
      if (!service.suspended) await targetApi.suspend(service.id);
    }
  } catch (error) {
    errors.push(`stop target: ${message(error)}`);
  }
  if (errors.length) {
    if (timedOut) return endRollback(deps, state, false, { errors });
    return { state, stop: { status: "rolling_back", errors } };
  }

  // 2. Bring the source back.
  if (from === "external") {
    return endRollback(deps, state, false, { errors: ["The external worker was not touched; restart it manually."] });
  }
  let botUrl: string | null = null;
  try {
    const sourceApi = client(deps, from as AccountId);
    const { roles } = await roleServices(deps, from as AccountId);
    botUrl = roles.bot?.url ?? null;
    for (const service of rolesInOrder(roles)) {
      if (!service.suspended) continue;
      try {
        await sourceApi.resume(service.id);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 0;
        errors.push(`${service.name}: ${message(error)}`);
        if (service.name === deps.cfg.services.bot && status >= 400 && status < 500) return endRollback(deps, state, false, { errors });
      }
    }
  } catch (error) {
    errors.push(`resume source: ${message(error)}`);
  }

  if (botUrl && !errors.length) {
    const probe = await deps.health(botUrl);
    if (probe.ok && probe.state === "open") return endRollback(deps, state, true, {});
  }
  if (timedOut) return endRollback(deps, state, false, { errors: errors.length ? errors : ["The source worker did not reconnect in time."] });
  return { state, stop: { status: "rolling_back", errors } };
}

async function advance(deps: OrchestratorDeps, initial: FailoverState): Promise<TickResult> {
  let state = initial;
  for (let step = 0; step < 8; step++) {
    const transition = state.transition;
    if (state.phase === "idle" || !transition) return { status: "idle" };
    if (deps.now().getTime() - Date.parse(transition.startedAt) > deps.cfg.maxTransitionHours * 3_600_000) {
      const outcome = await commit(deps, state, { activeProvider: "external", phase: "idle", transition: null, lastError: "A switch ran for too long and was abandoned. Check both Render accounts." });
      await event(deps, "transition_abandoned", "error", { from: transition.from, to: transition.to, phase: state.phase });
      return { status: "transition_abandoned", state: outcome.activeProvider };
    }
    if (deps.deadlineMs && deps.now().getTime() >= deps.deadlineMs) return { status: "deadline", phase: state.phase };

    const outcome =
      state.phase === "stopping_source" ? await phaseStopSource(deps, state)
      : state.phase === "starting_target" ? await phaseStartTarget(deps, state)
      : state.phase === "verifying" ? await phaseVerify(deps, state)
      : await phaseRollback(deps, state);
    state = outcome.state;
    if (outcome.stop) return { ...outcome.stop, phase: state.phase };
  }
  return { status: "in_progress", phase: state.phase };
}

const summarize = (measured: Measured) =>
  measured.ok ? { usedMb: measured.usage.usedMb, includedMb: measured.usage.includedMb, projectedNextDayMb: measured.usage.projectedNextDayMb, perService: measured.perService } : { error: measured.error };

async function evaluate(deps: OrchestratorDeps, state: FailoverState, mode: FailoverMode, night: string, consumeNight: boolean): Promise<TickResult> {
  const now = deps.now();
  const measured: Record<AccountId, Measured> = { A: await safeMeasure(deps, "A"), B: await safeMeasure(deps, "B") };
  const usage = { A: summarize(measured.A), B: summarize(measured.B) };
  const evalBase = { night, at: now.toISOString(), mode, active: state.activeProvider, usage };

  if (state.activeProvider === "external") {
    await commit(deps, state, { lastEvalNight: consumeNight ? night : state.lastEvalNight, lastError: null, lastEval: { ...evalBase, decision: "external_active" }, lastEvalAt: now.toISOString() });
    await event(deps, "external_active", "info", { usage });
    return { status: "external_active", usage };
  }

  const active = state.activeProvider;
  const other = otherAccount(active);
  const activeMeasure = measured[active];
  if (!activeMeasure.ok) throw new Error(`Bandwidth for account ${active} is unavailable: ${activeMeasure.error}`);
  const otherMeasure = measured[other];
  const switchedUtcMonth = active !== "A" && !state.switchedUtcMonth
    ? utcMonthKey(state.activeSince ? new Date(state.activeSince) : now)
    : state.switchedUtcMonth;
  const decision: Decision = decide({
    now,
    warnPct: deps.cfg.warnPct,
    hardPct: deps.cfg.hardPct,
    active,
    switchedUtcMonth,
    cooldownUntil: state.cooldownUntil,
    activeUsage: activeMeasure.usage,
    otherUsage: otherMeasure.ok ? otherMeasure.usage : null,
    otherReady: await checkReady(deps, other),
    pinProvider: state.pinProvider,
    pinUntil: state.pinUntil
  });

  const patch = { lastEvalNight: consumeNight ? night : state.lastEvalNight, lastError: null, switchedUtcMonth, lastEval: { ...evalBase, decision }, lastEvalAt: now.toISOString() };
  state = await commit(deps, state, patch);

  if (decision.kind === "stay") {
    await event(deps, "check_ok", "info", { decision, usage });
    return { status: "stay", decision, usage };
  }
  if (decision.kind === "blocked") {
    await event(deps, "switch_blocked", decision.reason === "month_reset" ? "warn" : "error", { decision, usage });
    return { status: "blocked", decision, usage };
  }
  if (mode !== "live") {
    await event(deps, "dry_run_would_switch", "warn", { decision, usage });
    return { status: "dry_run_would_switch", decision, usage };
  }
  state = await startTransition(deps, state, decision.to, decision.reason, usage);
  return { ...(await advance(deps, state)), decision };
}

/**
 * One scheduled run (every few minutes). Cheap outside the night window: one lock write and one
 * state read. Inside the window it measures both accounts once a night and acts on the decision.
 * An unfinished switch is always continued, even outside the window, so a stop is never left
 * half done. Safe to run concurrently: a database lock admits one run at a time.
 */
export async function runTick(deps: OrchestratorDeps, options: TickOptions = {}): Promise<TickResult> {
  if (deps.cfg.mode === "off") return { status: "off" };
  if (!(await deps.store.tryLock(LOCK_TTL_SECONDS))) return { status: "locked" };
  let state: FailoverState | null = null;
  try {
    state = await deps.store.load();
    const mode = options.mode ?? state.modeOverride ?? deps.cfg.mode;
    if (mode === "off") return { status: "off", source: "database" };
    const now = deps.now();

    if (state.phase !== "idle") {
      if (mode !== "live") return { status: "paused", phase: state.phase, mode };
      return await advance(deps, state);
    }

    if (options.force) {
      if (mode !== "live") return { status: "refused", message: "A manual switch needs live mode." };
      if (state.activeProvider === options.force.to) return { status: "noop", message: `Account ${options.force.to} is already active.` };
      const ready = await checkReady(deps, options.force.to);
      if (!ready.ok) return { status: "refused", message: ready.reason };
      state = await startTransition(deps, state, options.force.to, options.force.reason ?? "manual");
      return await advance(deps, state);
    }

    // A billing-suspended live account is an outage, not a night-time bandwidth decision.
    const emergency = await maybeEmergencySwitch(deps, state, mode);
    if (emergency) return emergency;

    const singleLive = await maybeKeepSingleLive(deps, state, mode);
    if (singleLive) return singleLive;

    const night = istDateKey(now);
    if (!options.ignoreWindow) {
      if (!inIstWindow(now, deps.cfg.windowStartHourIst, deps.cfg.windowEndHourIst)) return { status: "outside_window" };
      if (state.lastEvalNight === night) return { status: "already_evaluated", night };
    }
    // An operator check must not use up the night: the scheduled check still runs inside the window.
    return await evaluate(deps, state, mode, night, !options.ignoreWindow);
  } catch (error) {
    if (error instanceof LockLostError) return { status: "lock_lost" };
    const text = message(error);
    try {
      if (state) {
        const night = istDateKey(deps.now());
        const sameError = state.lastError === text;
        const lastErrorNight = state.lastEvalAt ? istDateKey(new Date(state.lastEvalAt)) : null;
        if (!sameError) await deps.store.save({ lastError: text });
        // A repeated night failure used to go silent after the first log, which hid an 18-day outage.
        // Log again on the next IST night, but never consume lastEvalNight: a later successful check must still run.
        if (!sameError || lastErrorNight !== night) {
          await event(deps, "tick_error", "error", { message: text, night });
          await deps.store.save({ lastError: text, lastEvalAt: deps.now().toISOString() });
        }
      }
    } catch { /* the original error is what matters */ }
    return { status: "error", message: text };
  } finally {
    await deps.store.unlock().catch(() => undefined);
  }
}
