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

/** Loads workers/irt-alerter/.env into process.env (does not override real env vars). */
export function loadEnv() {
  const envPath = join(ROOT, ".env");
  if (!existsSync(envPath)) return;
  for (const [k, v] of Object.entries(parseEnv(readFileSync(envPath, "utf8")))) {
    if (process.env[k] === undefined) process.env[k] = v;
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
