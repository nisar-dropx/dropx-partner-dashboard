import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Parses KEY=VALUE lines (CRLF, UTF-8 BOM, surrounding quotes and spaces tolerated). Pure, for tests. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).replace(/^\uFEFF/, "").split("\n")) {
    const m = raw.replace(/\r$/, "").match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

function readEnvFile(path) {
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
}

/**
 * Loads settings into `env` (process.env by default). Precedence, highest first:
 *   1. real environment variables
 *   2. .env.local - settings and secrets that exist only on this machine (PORTAL_URL, IRT_WORKER_SECRET).
 *      The deploy zip never contains this file, so updating the worker cannot blank them. A blank value here
 *      is ignored, so an empty line can never hide a real value.
 *   3. .env - shipped with each deploy zip
 */
export function loadEnv({ root = ROOT, env = process.env } = {}) {
  for (const [k, v] of Object.entries(readEnvFile(join(root, ".env.local")))) {
    if (v !== "" && env[k] === undefined) env[k] = v;
  }
  for (const [k, v] of Object.entries(readEnvFile(join(root, ".env")))) {
    if (env[k] === undefined) env[k] = v;
  }
}

/** Numeric env var; blank, missing or non-numeric falls back (a blank value must not silently become 0). */
export function envNum(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

export function loadStores() {
  const raw = JSON.parse(readFileSync(join(ROOT, "config", "stores.json"), "utf8"));
  const all = raw.stores;
  const wanted = (process.env.STORE_CODES ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return wanted.length ? all.filter((s) => wanted.includes(s.code)) : all;
}

export const GROUP_JID_RE = /^[0-9-]+@g\.us$/;
