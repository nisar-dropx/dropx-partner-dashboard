/**
 * Identifies active provider mappings where the payment method has a combined
 * production threshold configured but the mapping itself is missing
 * `production_threshold_config` (or has it null/empty).
 *
 * These mappings will show "Configuration incomplete" in the Workforce payout
 * screen, deducting all units. Fix: edit each mapping in Provider ID Mapping
 * and enter the "Combined minimum / day" (or / month) value.
 *
 * Usage:
 *   node scripts/find-threshold-config-missing.mjs
 *   node scripts/find-threshold-config-missing.mjs --csv        (CSV output)
 *   node scripts/find-threshold-config-missing.mjs --period 2026-12-01 2026-12-31
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

function loadEnvFile(filePath) {
  try {
    const out = {};
    for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (!m) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      out[m[1]] = v;
    }
    return out;
  } catch { return {}; }
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = {
  ...loadEnvFile(join(root, ".env.vercel.prod.tmp")),
  ...loadEnvFile(join(root, ".env")),
  ...loadEnvFile(join(root, ".env.local")),
};

const url = env.COMPANY_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
const key = env.COMPANY_SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing COMPANY_SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and/or COMPANY_SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

const args = process.argv.slice(2);
const csvMode = args.includes("--csv");
const periodIdx = args.indexOf("--period");
let periodStart = null;
let periodEnd = null;
if (periodIdx !== -1) {
  const s = args[periodIdx + 1] ?? "";
  const e = args[periodIdx + 2] ?? "";
  if (!isoDate.test(s) || !isoDate.test(e) || s > e) {
    console.error(`--period requires two valid YYYY-MM-DD dates (start ≤ end). Got: "${s}" "${e}"`);
    process.exit(1);
  }
  periodStart = s;
  periodEnd = e;
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

// Step 1: find payment methods that have a threshold configured.
// PostgREST cannot push a filter on a joined table's column, so we pre-fetch
// the method IDs and use them as an IN filter on the mappings query.
const { data: methods, error: methodsError } = await supabase
  .from("payment_methods")
  .select("id, name, production_threshold_config")
  .not("production_threshold_config", "is", null);
if (methodsError) {
  console.error("Failed to load payment methods:", methodsError.message);
  process.exit(1);
}

// Keep only methods whose config is structurally valid (period + component_codes).
// Mirrors parseProductionThresholdConfig — rejects null, non-object, bad period, empty codes.
const thresholdMethods = (methods ?? []).filter((m) => {
  const c = m.production_threshold_config;
  if (!c || typeof c !== "object" || Array.isArray(c)) return false;
  if (c.period !== "day" && c.period !== "month") return false;
  if (!Array.isArray(c.component_codes) || !c.component_codes.length) return false;
  return true;
});
const thresholdMethodById = new Map(thresholdMethods.map((m) => [m.id, m]));

if (!thresholdMethodById.size) {
  console.log("No payment methods with a production threshold configured. Nothing to check.");
  process.exit(0);
}

// Step 2: fetch mappings that use one of those method IDs.
// If a period is given, additionally filter to mappings active during it.
let query = supabase
  .from("field_executive_provider_mappings")
  .select(`
    id,
    effective_from,
    effective_to,
    status,
    provider_member_id,
    production_threshold_config,
    payment_method_id,
    workforce_id,
    station_id,
    workforce!workforce_id (
      id,
      dropx_id,
      full_name
    ),
    stations!station_id (
      id,
      station_code
    )
  `)
  .neq("status", "cancelled")
  .neq("status", "closed")
  .in("payment_method_id", [...thresholdMethodById.keys()]);

if (periodStart && periodEnd) {
  query = query
    .lte("effective_from", periodEnd)
    .or(`effective_to.is.null,effective_to.gte.${periodStart}`);
}

const { data, error } = await query;
if (error) {
  console.error("Query error:", error.message);
  process.exit(1);
}

// Step 3: mirror the exact thresholdConfigurationMissing logic from
// workforce-production-threshold.ts so the results match what the payout
// screen shows.
//
//   thresholdConfigurationMissing = !config && !thresholdExplicitlyDisabled
//                                   && methodConfig.component_codes.includes(code)
//
// A mapping is "configuration incomplete" when:
//   - parseProductionThresholdSnapshot returns null (no valid snapshot with
//     a positive integer minimum_units), AND
//   - isProductionThresholdExplicitlyDisabled is false (not exactly {enabled:false})
//
// Explicitly disabled ({enabled:false}) is a deliberate opt-out — the user
// chose to turn off the threshold for that mapping. It is NOT "missing".
function isExplicitlyDisabled(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return false;
  const entries = Object.entries(cfg);
  return entries.length === 1 && entries[0][0] === "enabled" && entries[0][1] === false;
}

function hasValidSnapshot(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return false;
  if (cfg.period !== "day" && cfg.period !== "month") return false;
  if (!Array.isArray(cfg.component_codes) || !cfg.component_codes.length) return false;
  const min = Number(cfg.minimum_units);
  return Number.isInteger(min) && min > 0;
}

const affected = (data ?? []).filter((row) => {
  const cfg = row.production_threshold_config;
  // Explicitly disabled is a valid opt-out — not an error.
  if (isExplicitlyDisabled(cfg)) return false;
  // Valid snapshot with a positive integer minimum → configured correctly.
  if (hasValidSnapshot(cfg)) return false;
  // Everything else (null, missing minimum_units, non-integer, zero, negative) is incomplete.
  return true;

  // Attach the method info for display.
}).map((row) => ({
  ...row,
  payment_method: thresholdMethodById.get(row.payment_method_id) ?? null
}));

if (!affected.length) {
  console.log("No affected mappings found.");
  process.exit(0);
}

// Sort by DA name then station
affected.sort((a, b) => {
  const na = String(a.workforce?.full_name ?? "").toLowerCase();
  const nb = String(b.workforce?.full_name ?? "").toLowerCase();
  if (na < nb) return -1;
  if (na > nb) return 1;
  return String(a.stations?.station_code ?? "").localeCompare(String(b.stations?.station_code ?? ""));
});

if (csvMode) {
  const header = ["DropX ID", "DA Name", "Station Code", "Provider Member ID",
    "Payment Method", "Mapping Status", "Effective From", "Effective To",
    "Mapping Config", "Method Threshold Period", "Method Component Codes", "Mapping ID"].join(",");
  console.log(header);
  for (const row of affected) {
    const methodCfg = row.payment_method?.production_threshold_config ?? {};
    const cols = [
      row.workforce?.dropx_id ?? "",
      row.workforce?.full_name ?? "",
      row.stations?.station_code ?? "",
      row.provider_member_id ?? "",
      row.payment_method?.name ?? "",
      row.status ?? "",
      row.effective_from ?? "",
      row.effective_to ?? "(open)",
      row.production_threshold_config == null ? "(null)" : JSON.stringify(row.production_threshold_config),
      methodCfg.period ?? "",
      (methodCfg.component_codes ?? []).join("|"),
      row.id
    ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
    console.log(cols.join(","));
  }
} else {
  console.log(`\nAffected mappings: ${affected.length}\n`);
  console.log("─".repeat(100));
  for (const row of affected) {
    const methodCfg = row.payment_method?.production_threshold_config ?? {};
    const cfgLabel = row.production_threshold_config == null
      ? "NULL (missing)"
      : JSON.stringify(row.production_threshold_config);
    const to = row.effective_to ?? "open";
    console.log(
      `${String(row.workforce?.dropx_id ?? "").padEnd(10)} ` +
      `${String(row.workforce?.full_name ?? "").padEnd(32)} ` +
      `${String(row.stations?.station_code ?? "").padEnd(8)} ` +
      `${String(row.status ?? "").padEnd(10)} ` +
      `${row.effective_from} → ${to}`
    );
    console.log(`  Payment method  : ${row.payment_method?.name ?? ""}`);
    console.log(`  Method threshold: period=${methodCfg.period}, codes=${(methodCfg.component_codes ?? []).join(", ")}`);
    console.log(`  Mapping config  : ${cfgLabel}`);
    console.log(`  Mapping ID      : ${row.id}`);
    console.log("─".repeat(100));
  }
  console.log(`\nTotal: ${affected.length} mapping(s) need threshold minimum_units set.`);
  console.log('\nFix: In Provider ID Mapping, edit each mapping and enter the "Combined minimum" value');
  console.log("(e.g. 18 units/day or the appropriate monthly minimum) for the DA.\n");
}
