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
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const args = process.argv.slice(2);
const csvMode = args.includes("--csv");
const periodIdx = args.indexOf("--period");
let periodStart = null;
let periodEnd = null;
if (periodIdx !== -1) {
  periodStart = args[periodIdx + 1] ?? null;
  periodEnd = args[periodIdx + 2] ?? null;
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

// Pull all active mappings joined to their payment method.
// We want mappings where:
//   - payment_method.production_threshold_config IS NOT NULL  (method has threshold)
//   - mapping.production_threshold_config IS NULL             (mapping missing config)
//     OR mapping.production_threshold_config = '{"enabled":false}'  (explicitly disabled,
//        but method still expects it → also shows "Configuration incomplete" if the method
//        component_codes are included in the allocation)
//
// If a period is given we additionally filter to mappings active during that period
// (effective_from <= period_end AND (effective_to IS NULL OR effective_to >= period_start)).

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
    payment_methods!payment_method_id!inner (
      id,
      name,
      production_threshold_config
    ),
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
  .not("payment_method_id", "is", null)
  .not("payment_methods.production_threshold_config", "is", null);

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

// Filter to mappings whose own threshold config is missing or explicitly disabled
const affected = (data ?? []).filter((row) => {
  const cfg = row.production_threshold_config;
  if (cfg === null || cfg === undefined) return true;
  // explicitly disabled: { enabled: false }
  if (typeof cfg === "object" && cfg.enabled === false && Object.keys(cfg).length === 1) return true;
  // has minimum_units → config is present and valid
  if (typeof cfg === "object" && typeof cfg.minimum_units === "number") return false;
  // anything else without minimum_units is also incomplete
  return true;
});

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
    const methodCfg = row.payment_methods?.production_threshold_config ?? {};
    const cols = [
      row.workforce?.dropx_id ?? "",
      row.workforce?.full_name ?? "",
      row.stations?.station_code ?? "",
      row.provider_member_id ?? "",
      row.payment_methods?.name ?? "",
      row.status ?? "",
      row.effective_from ?? "",
      row.effective_to ?? "(open)",
      row.production_threshold_config === null ? "(null)" : JSON.stringify(row.production_threshold_config),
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
    const methodCfg = row.payment_methods?.production_threshold_config ?? {};
    const cfgLabel = row.production_threshold_config === null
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
    console.log(
      `  Payment method : ${row.payment_methods?.name ?? ""}`
    );
    console.log(
      `  Method threshold: period=${methodCfg.period}, codes=${(methodCfg.component_codes ?? []).join(", ")}`
    );
    console.log(
      `  Mapping config  : ${cfgLabel}`
    );
    console.log(
      `  Mapping ID      : ${row.id}`
    );
    console.log("─".repeat(100));
  }
  console.log(`\nTotal: ${affected.length} mapping(s) need threshold minimum_units set.`);
  console.log('\nFix: In Provider ID Mapping, edit each mapping and enter the "Combined minimum" value');
  console.log("(e.g. 18 units/day or the appropriate monthly minimum) for the DA.\n");
}
