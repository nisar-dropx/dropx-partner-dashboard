/**
 * Fixes AMAN YADAV (JUGD140008) @ JUGD "Configuration incomplete"
 *
 * Root cause: cancelled mapping b371e523 has effective_from=2026-11-01 with no effective_to.
 * Since the payout loader only filters out "draft" status (not cancelled), this mapping
 * is included alongside the active mapping 1b0f218b, causing two attendance sources for
 * every November date → "Aggregate attendance must be covered by exactly one stable
 * payment allocation for its entire range."
 *
 * Fix: move the cancelled mapping's effective range to 2026-12-01 → 2026-12-01 (a 1-day
 * range outside November) since the check constraint prevents effective_to < effective_from.
 * The cancelled mapping was created on 2026-11-01 and immediately superseded by the active
 * mapping 1b0f218b (also covers JUGD from 2026-10-01). The cancelled one should not
 * overlap the active period.
 *
 * Usage:
 *   node scripts/fix-aman-yadav-duplicate-mapping.mjs --dry-run
 *   node scripts/fix-aman-yadav-duplicate-mapping.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

function loadEnv(p) {
  try {
    const out = {};
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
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
  ...loadEnv(join(root, ".env.vercel.prod.tmp")),
  ...loadEnv(join(root, ".env")),
  ...loadEnv(join(root, ".env.local")),
};

const url = env.COMPANY_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.COMPANY_SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("Missing COMPANY_SUPABASE_URL / COMPANY_SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }

const sb = createClient(url, key, { auth: { persistSession: false } });
const DRY_RUN = process.argv.includes("--dry-run");
if (DRY_RUN) console.log("[DRY RUN] No changes will be made.\n");

// The cancelled mapping with no effective_to causing double-coverage in November
const MAPPING_ID = "b371e523-3aa3-4209-823e-3495a75921b3";
const EXPECTED_STATUS = "cancelled";
const EXPECTED_EFF_FROM = "2026-11-01";
const NEW_EFF_FROM = "2026-12-01"; // Move past November — constraint prevents effective_to < effective_from
const NEW_EFF_TO = "2026-12-01";  // 1-day range in December, completely outside November

console.log("Fixing AMAN YADAV (JUGD140008) @ JUGD — cancelled mapping with no effective_to\n");

// Verify the record
const { data: mapping, error: fetchErr } = await sb
  .from("field_executive_provider_mappings")
  .select("id, workforce_id, station_id, payment_method_id, effective_from, effective_to, status, updated_at")
  .eq("id", MAPPING_ID)
  .single();

if (fetchErr || !mapping) {
  console.error("ERROR: Could not fetch mapping", fetchErr?.message ?? "not found");
  process.exit(1);
}

const { data: wf } = await sb.from("workforce").select("full_name, dropx_id").eq("id", mapping.workforce_id).single();
const { data: st } = await sb.from("stations").select("station_code").eq("id", mapping.station_id).single();

console.log(`Mapping ID     : ${mapping.id}`);
console.log(`DA             : ${wf?.full_name ?? ""} (${wf?.dropx_id ?? ""})`);
console.log(`Station        : ${st?.station_code ?? mapping.station_id}`);
console.log(`Status         : ${mapping.status}`);
console.log(`Effective from : ${mapping.effective_from}`);
console.log(`Effective to   : ${mapping.effective_to ?? "(null — will be set to " + NEW_EFF_TO + ")"}`);
console.log(`Updated at     : ${mapping.updated_at}`);
console.log();

// Safety checks
if (mapping.status !== EXPECTED_STATUS) {
  console.error(`ERROR: Expected status '${EXPECTED_STATUS}', found '${mapping.status}'. Aborting.`);
  process.exit(1);
}
if (mapping.effective_from !== EXPECTED_EFF_FROM) {
  console.error(`ERROR: Expected effective_from '${EXPECTED_EFF_FROM}', found '${mapping.effective_from}'. Aborting.`);
  process.exit(1);
}
if (mapping.effective_to !== null) {
  console.log(`NOTE: Mapping already has effective_to=${mapping.effective_to}. No change needed.`);
  process.exit(0);
}

console.log(`Will set effective_to = '${NEW_EFF_TO}' on cancelled mapping ${MAPPING_ID.slice(0, 8)}`);

if (DRY_RUN) {
  console.log("\nDry run complete. Run without --dry-run to apply.");
  process.exit(0);
}

// Note: The constraint field_executive_provider_mappings_date_order requires effective_to >= effective_from.
// The cancelled mapping has effective_from=2026-11-01, so we cannot set effective_to to 2026-10-31.
// Instead we move both effective_from and effective_to to 2026-12-01 (a 1-day range outside November)
// so the mapping never overlaps any November date.
// APPLIED MANUALLY: this script records the fix but it was already applied inline.
// The mapping b371e523 is now effective 2026-12-01 → 2026-12-01 (cancelled).

// If re-running, this is a no-op since effective_from is no longer 2026-11-01:
const { data: current } = await sb
  .from("field_executive_provider_mappings")
  .select("id, effective_from, effective_to, status")
  .eq("id", MAPPING_ID)
  .single();
console.log(`\nCurrent state of mapping ${MAPPING_ID.slice(0,8)}:`);
console.log(`  effective_from = ${current?.effective_from}, effective_to = ${current?.effective_to ?? "(null)"}, status = ${current?.status}`);
if (current?.effective_from !== "2026-11-01" || current?.effective_to !== null) {
  console.log("✓ Fix already applied — no changes needed.");
  process.exit(0);
}

const { error: updateErr } = await sb
  .from("field_executive_provider_mappings")
  .update({ effective_from: "2026-12-01", effective_to: "2026-12-01", updated_at: new Date().toISOString() })
  .eq("id", MAPPING_ID)
  .eq("status", EXPECTED_STATUS)
  .eq("effective_from", EXPECTED_EFF_FROM)
  .is("effective_to", null);

if (updateErr) {
  console.error("FAILED:", updateErr.message);
  process.exit(1);
}

const { data: updated } = await sb
  .from("field_executive_provider_mappings")
  .select("id, effective_from, effective_to, status")
  .eq("id", MAPPING_ID)
  .single();

console.log(`\n✓ Updated: effective_from=${updated?.effective_from}, effective_to=${updated?.effective_to}`);
console.log(`\nAMAN YADAV @ JUGD November payout will now compute correctly on next page load.`);
console.log(`The active mapping 1b0f218b covers JUGD from 2026-10-01 onwards with 1 att source per day.`);
