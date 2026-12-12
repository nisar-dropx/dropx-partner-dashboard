/**
 * Fixes "Configuration incomplete" for JAYANTH P and MOKKALA SAI KUMAR
 * by reducing their November 2026 aggregate attendance quantities to account
 * for paid ad hoc full_day requests.
 *
 * Root cause: paidWorkerDay() counts delivery_identity_confirmed=true requests
 * with effect=full_day. The validation at workforce-payout-loader.ts:987 fires
 * when quantity + adHocDates.length > periodDates.length. Reducing quantity by
 * the number of such ad hoc days resolves the issue.
 *
 * Changes:
 *   JAYANTH P (NLRF110023): attendance ID 0dd13e2b, quantity 30 → 28 (2 ad hoc days: Nov 5, Nov 7)
 *   MOKKALA SAI KUMAR (DF1309): attendance ID 199490cd, quantity 29 → 27 (2 ad hoc days: Nov 9, Nov 27)
 *
 * Usage:
 *   node scripts/fix-config-incomplete-attendance.mjs --dry-run
 *   node scripts/fix-config-incomplete-attendance.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

const fixes = [
  {
    id: "0dd13e2b-916f-4c05-849b-95a33856e72c",
    daName: "JAYANTH P",
    dropxId: "NLRF110023",
    station: "NLRF",
    oldQty: 30,
    newQty: 28,
    adHocDays: ["2026-11-05", "2026-11-07"],
    adHocRequests: ["SEIG6NJZZS", "6FWKGSJPZM"],
  },
  {
    id: "199490cd-467a-4443-9791-93bd1de85588",
    daName: "MOKKALA SAI KUMAR",
    dropxId: "DF1309",
    station: "GYMC",
    oldQty: 29,
    newQty: 27,
    adHocDays: ["2026-11-09", "2026-11-27"],
    adHocRequests: ["A99S982S2F", "O0XRZ6QIO3"],
  },
];

// Verify the records exist and have the expected current quantity
console.log("Verifying attendance records...\n");
const { data: records, error: fetchErr } = await sb
  .from("workforce_reviewed_attendance_values")
  .select("id, workforce_id, station_id, quantity, original_quantity, effective_from, effective_to, attendance_basis")
  .in("id", fixes.map((f) => f.id));

if (fetchErr) { console.error("Fetch error:", fetchErr.message); process.exit(1); }

let allOk = true;
for (const fix of fixes) {
  const rec = (records ?? []).find((r) => r.id === fix.id);
  if (!rec) {
    console.error(`ERROR: Record ${fix.id} (${fix.daName}) not found!`);
    allOk = false;
    continue;
  }
  const match = rec.quantity === fix.oldQty;
  console.log(`${match ? "✓" : "✗"} ${fix.daName} (${fix.dropxId}) @ ${fix.station}`);
  console.log(`    ID           : ${fix.id}`);
  console.log(`    Period       : ${rec.effective_from} → ${rec.effective_to}`);
  console.log(`    Basis        : ${rec.attendance_basis}`);
  console.log(`    Current qty  : ${rec.quantity} (expected ${fix.oldQty})`);
  console.log(`    Ad hoc days  : ${fix.adHocDays.join(", ")} (${fix.adHocRequests.join(", ")})`);
  console.log(`    New qty      : ${fix.newQty}`);
  if (!match) {
    console.error(`    ERROR: quantity mismatch — expected ${fix.oldQty}, found ${rec.quantity}`);
    allOk = false;
  }
  console.log();
}

if (!allOk) {
  console.error("Verification failed. No changes made.");
  process.exit(1);
}

if (DRY_RUN) {
  console.log("Dry run complete. Run without --dry-run to apply changes.");
  process.exit(0);
}

// Apply the fixes
console.log("Applying fixes...\n");
let errors = 0;
for (const fix of fixes) {
  // workforce_reviewed_attendance_values is a view over workforce_payout_attendance_values;
  // the view's quantity column is adjusted by review deltas, so we update the base table.
  // We use original_quantity (= base table quantity) as the safety guard.
  const { error: updateErr } = await sb
    .from("workforce_payout_attendance_values")
    .update({ quantity: fix.newQty, updated_at: new Date().toISOString() })
    .eq("id", fix.id)
    .eq("quantity", fix.oldQty); // safety: only update if still at old value

  if (updateErr) {
    console.error(`FAILED: ${fix.daName}: ${updateErr.message}`);
    errors++;
  } else {
    console.log(`✓ Updated ${fix.daName} (${fix.dropxId}) @ ${fix.station}: quantity ${fix.oldQty} → ${fix.newQty}`);
  }
}

if (errors) {
  console.error(`\n${errors} update(s) failed.`);
  process.exit(1);
}

// Verify the updates
console.log("\nVerifying updates...\n");
const { data: updated, error: verifyErr } = await sb
  .from("workforce_payout_attendance_values")
  .select("id, quantity")
  .in("id", fixes.map((f) => f.id));

if (verifyErr) { console.error("Verify error:", verifyErr.message); process.exit(1); }

for (const fix of fixes) {
  const rec = (updated ?? []).find((r) => r.id === fix.id);
  const ok = rec?.quantity === fix.newQty;
  console.log(`${ok ? "✓" : "✗"} ${fix.daName}: qty = ${rec?.quantity ?? "?"} (expected ${fix.newQty})`);
}

console.log(`
Done. The November 2026 payout for both DAs will recompute on the next
workforce payout page load. The 'Configuration incomplete' status should
be resolved once the portal recalculates with the corrected attendance.

Next: open the November Workforce Payout screen and re-publish for
  - JAYANTH P (NLRF)
  - MOKKALA SAI KUMAR (GYMC)
`);
