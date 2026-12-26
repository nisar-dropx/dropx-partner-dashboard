// Operator CLI for the dual Render account failover. Run from the repo root:
//   node --experimental-strip-types scripts/dual-render-failover.mjs <command> [options]
//
//   status                    state, recent events, services and bandwidth of both accounts
//   check                     what tonight's check would decide right now (never acts)
//   tick                      one scheduled run, exactly as the cron does it
//   provision [--yes] [--bot-repo monorepo]   create / top up the standby services on account B (dry run without --yes);
//                             --bot-repo monorepo builds the bot from this repo when B cannot read the worker repo
//   adopt <A|B|external> --yes   record where the workers run now, without touching any service
//   cutover --to <A|B> --yes  switch now: stop the active workers, start the others, verify
//   mode <off|dry-run|live|clear>  database mode override (takes effect on the next cron run)
//   pin <A|B> --until YYYY-MM-DD --yes   keep workers on that account through the IST date (blocks month-reset)
//   unpin --yes               clear the pin so month-reset can return to A
//   inspect <A|B>             non-secret configuration of that account's worker services
//   unlock                    clear a stale lock (only if no run is active)
//
// Reads render_api_key / render_api_key_2 and COMPANY_SUPABASE_* from .env (or the environment).
import { readFileSync, existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { measureUsage, roleServices, runTick } from "../src/lib/render-failover/orchestrator.ts";
import { buildDeps } from "../src/lib/render-failover/runtime.ts";
import { botMonorepoOverrides, buildCreateBody, missingEnv } from "../src/lib/render-failover/provision.ts";
import { ROLES } from "../src/lib/render-failover/config.ts";
import { utcMonthKey } from "../src/lib/render-failover/clock.ts";

function loadEnv() {
  const env = {};
  if (existsSync(".env")) {
    for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const i = line.indexOf("=");
      env[line.slice(0, i).trim()] = line.slice(i + 1).replace(/^["']|["']$/g, "").trim();
    }
  }
  return { ...env, ...process.env };
}

const env = loadEnv();
const [command, ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(`--${name}`);
const option = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const positional = rest.filter((arg) => !arg.startsWith("--") && rest[rest.indexOf(arg) - 1] !== "--to")[0];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!env.COMPANY_SUPABASE_URL || !env.COMPANY_SUPABASE_SERVICE_ROLE_KEY) {
  console.error("COMPANY_SUPABASE_URL / COMPANY_SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(1);
}
const db = createClient(env.COMPANY_SUPABASE_URL, env.COMPANY_SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const owner = `cli-${process.pid}-${Date.now()}`;
const make = (extra = {}) => buildDeps({ env, db, owner, ...extra });
const print = (value) => console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
const fail = (message) => { console.error(`ERROR: ${message}`); process.exit(1); };
const need = (condition, message) => { if (!condition) fail(message); };

function table(rows) {
  if (!rows.length) return "  (none)";
  return rows.map((row) => "  " + Object.values(row).join("  ")).join("\n");
}

async function status() {
  const deps = make();
  const { data: state } = await db.from("render_failover_state").select("*").eq("id", 1).maybeSingle();
  print("== State ==");
  print(state ?? "(no state row; run the migration)");
  const { data: events } = await db.from("render_failover_events").select("at,kind,level,detail").order("at", { ascending: false }).limit(8);
  print("== Recent events ==");
  print((events ?? []).map((e) => `${e.at}  ${e.level.padEnd(5)}  ${e.kind}  ${JSON.stringify(e.detail).slice(0, 160)}`).join("\n") || "  (none)");
  for (const account of ["A", "B"]) {
    print(`== Account ${account} ==`);
    if (!deps.render[account]) { print("  API key not configured"); continue; }
    try {
      const { all, roles } = await roleServices(deps, account);
      print(table(all.map((s) => ({ name: s.name.padEnd(34), state: (s.suspended ? `suspended[${s.suspenders.join(",") || "?"}]` : "running").padEnd(24), role: ROLES.find((r) => roles[r]?.id === s.id) ?? "-", url: s.url ?? "" }))));
      const { usage, perService } = await measureUsage(deps, account);
      const pct = ((usage.usedMb / usage.includedMb) * 100).toFixed(1);
      print(`  bandwidth ${usage.usedMb} / ${usage.includedMb} MB (${pct}%), projected next day +${usage.projectedNextDayMb} MB`);
      print(`  per service: ${JSON.stringify(perService)}`);
    } catch (error) {
      print(`  unreadable: ${error.message}`);
    }
  }
}

async function inspect(account) {
  need(account === "A" || account === "B", "inspect needs A or B");
  const deps = make();
  const api = deps.render[account];
  need(api, `account ${account} has no API key`);
  const { roles } = await roleServices(deps, account);
  for (const role of ROLES) {
    const service = roles[role];
    if (!service) { print(`-- ${role}: not found`); continue; }
    const detail = await api.getService(service.id);
    const envKeys = Object.keys(await api.getEnvVars(service.id));
    print(`-- ${role}: ${service.name}`);
    print({ type: detail.type, repo: detail.repo, branch: detail.branch, autoDeploy: detail.autoDeploy, rootDir: detail.rootDir, suspended: detail.suspended, suspenders: detail.suspenders, serviceDetails: { ...detail.serviceDetails, url: undefined }, envKeys });
  }
}

async function provision(execute) {
  const deps = make();
  const [apiA, apiB] = [deps.render.A, deps.render.B];
  need(apiA && apiB, "Both render_api_key and render_api_key_2 are needed.");
  const owners = await apiB.listOwners();
  need(owners.length, "Account B has no workspace.");
  const ownerId = owners[0].id;
  print(`Account B workspace: ${owners[0].name} (${owners[0].type})`);
  const a = (await roleServices(deps, "A")).roles;
  const b = (await roleServices(deps, "B")).roles;
  let problems = 0;

  for (const role of ROLES) {
    const source = a[role];
    if (!source) { print(`[${role}] not on account A: skipped`); continue; }
    const detail = await apiA.getService(source.id);
    const sourceEnv = await apiA.getEnvVars(source.id);
    const existing = b[role];
    if (existing) {
      const targetEnv = await apiB.getEnvVars(existing.id);
      const missing = missingEnv(role, sourceEnv, targetEnv);
      print(`[${role}] exists on B (${existing.suspended ? "suspended" : "RUNNING"}); ${missing.length} env var(s) to add: ${missing.map((m) => m.key).join(", ") || "none"}`);
      if (execute) for (const { key, value } of missing) await apiB.setEnvVar(existing.id, key, value);
      continue;
    }
    const overrides = role === "bot" && option("bot-repo") === "monorepo" ? botMonorepoOverrides() : {};
    const body = buildCreateBody(detail, ownerId, role, sourceEnv, overrides);
    print(`[${role}] will create "${body.name}" on B: ${body.repo} @ ${body.branch}${body.rootDir ? ` (${body.rootDir})` : ""}, plan ${body.serviceDetails.plan}, region ${body.serviceDetails.region}, ${body.envVars.length} env var(s)${role === "bot" ? " (WORKER_TOKEN withheld)" : ""}`);
    if (!execute) continue;
    try {
      const created = await apiB.createService(body);
      const id = created.service?.id ?? created.id;
      print(`[${role}] created ${id}; suspending until it is needed`);
      let suspended = false;
      for (let attempt = 0; attempt < 6 && !suspended; attempt++) {
        try { await apiB.suspend(id); suspended = true; } catch (error) { print(`  suspend retry ${attempt + 1}: ${error.message}`); await sleep(5000); }
      }
      if (!suspended) { problems++; print(`[${role}] WARNING: created but could not be suspended. Suspend it in the Render dashboard.`); }
    } catch (error) {
      problems++;
      print(`[${role}] FAILED: ${error.message}`);
    }
  }
  print(execute ? (problems ? `Finished with ${problems} problem(s).` : "Standby services are ready and suspended.") : "Dry run only. Add --yes to create them.");
  if (problems) process.exitCode = 1;
}

async function adopt(provider) {
  need(["A", "B", "external"].includes(provider), "adopt needs A, B or external");
  need(flag("yes"), "adopt records where the workers run now. Add --yes to confirm.");
  const deps = make();
  need(await deps.store.tryLock(120), "A run holds the lock right now; try again in a minute.");
  try {
    const state = await deps.store.load();
    need(state.phase === "idle" || flag("force"), `A switch is in progress (${state.phase}). Wait for it or use --force.`);
    const endpoints = {};
    if (provider !== "external") {
      const { roles } = await roleServices(deps, provider);
      need(roles.bot, `${deps.cfg.services.bot} was not found on account ${provider}.`);
      if (roles.bot.suspended && !flag("force")) fail(`The bot on account ${provider} is suspended; adopting it would record a worker that is not running. Use --force to record it anyway.`);
      if (roles.bot.url) endpoints.bot_url = roles.bot.url;
      if (roles.ocr?.url) endpoints.ocr_url = roles.ocr.url;
      if (roles.challan?.url) endpoints.challan_url = roles.challan.url;
    }
    const now = new Date();
    await deps.store.save({
      activeProvider: provider, activeSince: now.toISOString(), switchedUtcMonth: provider === "B" ? utcMonthKey(now) : null,
      phase: "idle", transition: null, cooldownUntil: null, lastError: null, endpoints
    });
    await deps.store.event("adopted", "warn", { provider, endpoints });
    print(`Recorded: workers run on ${provider}.`);
  } finally {
    await deps.store.unlock();
  }
}

async function cutover(to) {
  need(to === "A" || to === "B", "cutover needs --to A or --to B");
  need(flag("yes"), "cutover stops the active workers and starts the others. Add --yes to confirm.");
  const deps = make({ deadlineMs: undefined });
  const started = Date.now();
  let options = { force: { to, reason: "manual" }, mode: "live" };
  for (let round = 0; round < 240; round++) {
    deps.deadlineMs = Date.now() + 120_000;
    const result = await runTick(deps, options);
    print(`${new Date().toISOString()}  ${JSON.stringify(result).slice(0, 400)}`);
    if (["switched", "refused", "noop", "external_still_running", "rolled_back", "rollback_failed", "transition_abandoned", "error", "locked"].includes(result.status)) {
      process.exitCode = result.status === "switched" || result.status === "noop" ? 0 : 1;
      return;
    }
    options = { mode: "live" }; // later rounds continue the transition that was started
    if (Date.now() - started > 90 * 60_000) fail("Gave up after 90 minutes; run status.");
    await sleep(20_000);
  }
}

async function pinAccount(provider) {
  need(provider === "A" || provider === "B", "pin needs A or B");
  need(flag("yes"), "pin keeps the workers on one Render account. Add --yes to confirm.");
  const until = option("until");
  need(/^\d{4}-\d{2}-\d{2}$/.test(until || ""), "pin needs --until YYYY-MM-DD (IST calendar date, inclusive).");
  const pinUntil = new Date(`${until}T18:30:00.000Z`).toISOString(); // 00:00 IST the next day
  const { error } = await db.from("render_failover_state").update({
    pin_provider: provider, pin_until: pinUntil, updated_at: new Date().toISOString()
  }).eq("id", 1);
  need(!error, error?.message);
  await db.from("render_failover_events").insert({ kind: "pinned", level: "warn", detail: { provider, until, pinUntil } });
  print(`Pinned to account ${provider} through ${until} IST.`);
}

async function unpinAccount() {
  need(flag("yes"), "unpin allows month-reset to leave the current account. Add --yes to confirm.");
  const { error } = await db.from("render_failover_state").update({
    pin_provider: null, pin_until: null, updated_at: new Date().toISOString()
  }).eq("id", 1);
  need(!error, error?.message);
  await db.from("render_failover_events").insert({ kind: "unpinned", level: "warn", detail: {} });
  print("Pin cleared.");
}

async function setMode(value) {
  need(["off", "dry-run", "live", "clear"].includes(value), "mode needs off, dry-run, live or clear");
  const { error } = await db.from("render_failover_state").update({ mode_override: value === "clear" ? null : value, updated_at: new Date().toISOString() }).eq("id", 1);
  need(!error, error?.message);
  await db.from("render_failover_events").insert({ kind: "mode_changed", level: "warn", detail: { mode: value } });
  print(`Database mode override: ${value === "clear" ? "(none; the environment's mode applies)" : value}`);
}

switch (command) {
  case "status": await status(); break;
  case "check": { const deps = make(); print(await runTick(deps, { ignoreWindow: true, mode: "dry-run" })); break; }
  case "tick": { const deps = make({ deadlineMs: Date.now() + 120_000 }); print(await runTick(deps)); break; }
  case "provision": await provision(flag("yes")); break;
  case "adopt": await adopt(positional); break;
  case "cutover": await cutover(option("to")); break;
  case "mode": await setMode(positional); break;
  case "pin": await pinAccount(positional); break;
  case "unpin": await unpinAccount(); break;
  case "inspect": await inspect(positional); break;
  case "unlock": {
    const { error } = await db.from("render_failover_state").update({ lock_owner: null, lock_until: null }).eq("id", 1);
    need(!error, error?.message);
    print("Lock cleared.");
    break;
  }
  default:
    console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(0, 14).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
}
