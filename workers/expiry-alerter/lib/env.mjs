import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const GROUP_JID_RE = /^[0-9-]+@g\.us$/;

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

export function loadEnv({ root = ROOT, env = process.env } = {}) {
  for (const [k, v] of Object.entries(readEnvFile(join(root, ".env.local")))) {
    if (v !== "" && env[k] === undefined) env[k] = v;
  }
  for (const [k, v] of Object.entries(readEnvFile(join(root, ".env")))) {
    if (env[k] === undefined) env[k] = v;
  }
}

export function envNum(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

export function loadStores() {
  const raw = JSON.parse(readFileSync(join(ROOT, "config", "stores.json"), "utf8"));
  const wanted = (process.env.STORE_CODES ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return wanted.length ? raw.stores.filter((s) => wanted.includes(s.code)) : raw.stores;
}
