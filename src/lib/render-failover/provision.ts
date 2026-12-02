import type { ServiceRole } from "./types.ts";

type Json = Record<string, any>;

/**
 * Env vars that must never be copied to a standby. The bot's WORKER_TOKEN is what lets it claim
 * the WhatsApp session, so a standby is created without it and only receives it at cutover,
 * after the active worker is confirmed stopped.
 */
export function withheldKeys(role: ServiceRole) {
  return role === "bot" ? ["WORKER_TOKEN"] : [];
}

export function standbyEnv(role: ServiceRole, source: Record<string, string>) {
  const withheld = new Set(withheldKeys(role));
  return Object.entries(source).filter(([key]) => !withheld.has(key)).map(([key, value]) => ({ key, value }));
}

/**
 * Body for POST /services that recreates a service from another account's detail record:
 * same repository, branch, runtime, plan, region and health check. Optional fields are only
 * sent when the source has them, so Render applies its own defaults rather than our guesses.
 */
export const MONOREPO_URL = "https://github.com/nisar-dropx/dropx-partner-dashboard";
export const BOT_MONOREPO_ROOT = "workers/whatsapp-report-bot";

export type CreateOverrides = { repo?: string; branch?: string; rootDir?: string; autoDeploy?: "yes" | "no" };

/** Where the standby bot is built from when the account's GitHub connection cannot read the worker repository. */
export function botMonorepoOverrides(): CreateOverrides {
  return { repo: MONOREPO_URL, branch: "main", rootDir: BOT_MONOREPO_ROOT, autoDeploy: "no" };
}

export function buildCreateBody(detail: Json, ownerId: string, role: ServiceRole, sourceEnv: Record<string, string>, overrides: CreateOverrides = {}) {
  const sd = (detail.serviceDetails ?? {}) as Json;
  const env = (sd.envSpecificDetails ?? {}) as Json;
  const details: Json = {
    runtime: sd.runtime ?? sd.env,
    plan: sd.plan,
    region: sd.region,
    numInstances: 1
  };
  if (sd.healthCheckPath) details.healthCheckPath = sd.healthCheckPath;
  const specific: Json = {};
  for (const key of ["dockerfilePath", "dockerContext", "dockerCommand", "buildCommand", "startCommand", "preDeployCommand"]) {
    if (env[key]) specific[key] = env[key];
  }
  if (Object.keys(specific).length) details.envSpecificDetails = specific;

  const body: Json = {
    type: detail.type,
    name: detail.name,
    ownerId,
    repo: overrides.repo ?? detail.repo,
    branch: overrides.branch ?? detail.branch,
    autoDeploy: overrides.autoDeploy ?? detail.autoDeploy,
    envVars: standbyEnv(role, sourceEnv),
    serviceDetails: details
  };
  const rootDir = overrides.rootDir ?? detail.rootDir;
  if (rootDir) body.rootDir = rootDir;
  return body;
}

/** Keys the standby is missing (the bot's withheld token excluded), for the env sync step. */
export function missingEnv(role: ServiceRole, source: Record<string, string>, target: Record<string, string>) {
  return standbyEnv(role, source).filter(({ key }) => !(key in target));
}
