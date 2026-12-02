import type { AccountId, FailoverMode, ServiceRole } from "./types.ts";

export class ConfigError extends Error {}

export type AccountConfig = { id: AccountId; apiKey: string; includedMb: number };

export type FailoverConfig = {
  mode: FailoverMode;
  accounts: { A: AccountConfig | null; B: AccountConfig | null };
  warnPct: number;
  hardPct: number;
  /** Multiplier on the projected next-day usage, to cover bursts and the metrics lag. */
  safetyFactor: number;
  windowStartHourIst: number;
  windowEndHourIst: number;
  /** After a rolled-back switch, no new switch is attempted for this long. */
  cooldownHours: number;
  verifyTimeoutMinutes: number;
  /** A transition older than this is abandoned and left for an operator. */
  maxTransitionHours: number;
  services: Record<ServiceRole, string>;
};

type Env = Record<string, string | undefined>;

function pick(env: Env, ...names: string[]) {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return "";
}

function num(env: Env, name: string, fallback: number, min: number, max: number) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be a number between ${min} and ${max} (got "${raw}").`);
  }
  return value;
}

export function parseMode(raw: string | undefined | null): FailoverMode | null {
  const value = String(raw ?? "").trim().toLowerCase();
  return value === "off" || value === "dry-run" || value === "live" ? value : null;
}

/**
 * Everything is read from the environment so the same code runs in the cron route and the CLI.
 * The Render keys are accepted in lower case (as in the local .env) or upper case (Vercel style).
 * An unset mode means dry-run: it measures and logs but never touches a service.
 */
export function loadConfig(env: Env): FailoverConfig {
  const rawMode = env.RENDER_FAILOVER_MODE?.trim();
  const mode = rawMode ? parseMode(rawMode) : "dry-run";
  if (!mode) throw new ConfigError(`RENDER_FAILOVER_MODE must be off, dry-run or live (got "${rawMode}").`);

  const keyA = pick(env, "render_api_key", "RENDER_API_KEY");
  const keyB = pick(env, "render_api_key_2", "RENDER_API_KEY_2");
  if (keyA && keyA === keyB) throw new ConfigError("Both Render API keys are identical; they must belong to two different accounts.");

  const warnPct = num(env, "RENDER_BW_WARN_PCT", 0.8, 0.1, 0.99);
  const hardPct = num(env, "RENDER_BW_HARD_PCT", 0.9, 0.2, 1);
  if (warnPct >= hardPct) throw new ConfigError("RENDER_BW_WARN_PCT must be lower than RENDER_BW_HARD_PCT.");

  const windowStartHourIst = num(env, "RENDER_FAILOVER_WINDOW_START_IST", 1, 0, 23);
  const windowEndHourIst = num(env, "RENDER_FAILOVER_WINDOW_END_IST", 3, 1, 24);
  if (!Number.isInteger(windowStartHourIst) || !Number.isInteger(windowEndHourIst) || windowStartHourIst >= windowEndHourIst) {
    throw new ConfigError("The IST window must be whole hours with start before end (it cannot cross midnight).");
  }

  // Parsed even when the key is absent, so a typo is reported instead of silently ignored.
  const includedA = num(env, "RENDER_A_INCLUDED_MB", 5120, 100, 1_000_000);
  const includedB = num(env, "RENDER_B_INCLUDED_MB", 5120, 100, 1_000_000);

  return {
    mode,
    accounts: {
      A: keyA ? { id: "A", apiKey: keyA, includedMb: includedA } : null,
      B: keyB ? { id: "B", apiKey: keyB, includedMb: includedB } : null
    },
    warnPct,
    hardPct,
    safetyFactor: num(env, "RENDER_FAILOVER_SAFETY", 1.25, 1, 5),
    windowStartHourIst,
    windowEndHourIst,
    cooldownHours: num(env, "RENDER_FAILOVER_COOLDOWN_HOURS", 20, 0, 240),
    verifyTimeoutMinutes: num(env, "RENDER_FAILOVER_VERIFY_MINUTES", 40, 5, 240),
    maxTransitionHours: num(env, "RENDER_FAILOVER_MAX_TRANSITION_HOURS", 3, 1, 48),
    services: {
      bot: pick(env, "RENDER_FAILOVER_BOT_SERVICE") || "dropx-report-bot",
      ocr: pick(env, "RENDER_FAILOVER_OCR_SERVICE") || "dropx-report-image-ocr",
      challan: pick(env, "RENDER_FAILOVER_CHALLAN_SERVICE") || "dropx-challan-parivahan-worker"
    }
  };
}

export const ROLES: ServiceRole[] = ["bot", "ocr", "challan"];

export function otherAccount(id: AccountId): AccountId {
  return id === "A" ? "B" : "A";
}
