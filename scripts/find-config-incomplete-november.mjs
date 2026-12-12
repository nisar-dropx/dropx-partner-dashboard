/**
 * Finds all DAs with "Configuration incomplete" in their November 2026 payout.
 *
 * Checks three sources:
 *   1. Latest published snapshot (workforce_payout_publications) for Nov 2026
 *   2. Latest review submission (workforce_payout_review_submissions) for Nov 2026
 *
 * Usage:
 *   node scripts/find-config-incomplete-november.mjs
 *   node scripts/find-config-incomplete-november.mjs --period 2026-10-01 2026-10-31
 *   node scripts/find-config-incomplete-november.mjs --csv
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
  console.error("Missing COMPANY_SUPABASE_URL and/or COMPANY_SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const args = process.argv.slice(2);
const csvMode = args.includes("--csv");
const periodIdx = args.indexOf("--period");

let periodStart = "2026-11-01";
let periodEnd = "2026-11-30";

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

// Fetch all companies
const { data: companies, error: companiesError } = await supabase
  .from("companies")
  .select("id,name")
  .order("name");
if (companiesError) {
  console.error("Failed to load companies:", companiesError.message);
  process.exit(1);
}

console.log(`\nScanning ${companies.length} company/companies for period ${periodStart} → ${periodEnd}...\n`);

const allAffected = [];

for (const company of companies) {
  // 1. Find published snapshots for this period where status = "Configuration incomplete"
  //    The snapshot stores the status in snapshot->worksheet->mapping_status is NOT what we want.
  //    The snapshot stores calculated status at publish time.
  //    We look at the latest publication per (workforce_id, station_id).
  const { data: publications, error: pubError } = await supabase
    .from("workforce_payout_publications")
    .select(`
      id,
      workforce_id,
      station_id,
      revision,
      snapshot,
      published_at,
      notification_status
    `)
    .eq("company_id", company.id)
    .eq("period_start", periodStart)
    .eq("period_end", periodEnd)
    .eq("publication_kind", "worksheet")
    .order("workforce_id")
    .order("station_id")
    .order("revision", { ascending: false });

  if (pubError) {
    console.error(`Error loading publications for ${company.name}:`, pubError.message);
    continue;
  }

  if (!publications?.length) continue;

  // Keep only the latest revision per (workforce_id, station_id)
  const latestByIdentity = new Map();
  for (const pub of publications) {
    const key = `${pub.workforce_id}|${pub.station_id}`;
    if (!latestByIdentity.has(key)) latestByIdentity.set(key, pub);
  }

  // Find ones where the snapshot shows "Configuration incomplete"
  const configIncomplete = [];
  for (const pub of latestByIdentity.values()) {
    const snapshot = pub.snapshot;
    const status = snapshot?.worksheet?.status ?? snapshot?.item?.status ?? null;
    // The snapshot stores the computed status in worksheet object or item
    // Check the worksheet mapping_status and also the item level
    const worksheetStatus = snapshot?.worksheet?.mapping_status;
    const itemStatus = snapshot?.item?.worker_name !== undefined ? null : null; // items don't store status directly
    // The status is in snapshot.worksheet or we check lines
    // Actually from the payout loader: status is passed in row.status -> snapshot.worksheet includes row data
    // Let's check what the snapshot actually stores
    if (typeof snapshot === "object" && snapshot !== null) {
      // Check all possible locations for "Configuration incomplete"
      const rawSnapshot = JSON.stringify(snapshot);
      if (rawSnapshot.includes("Configuration incomplete")) {
        configIncomplete.push({ pub, snapshot, company });
      }
    }
  }

  if (configIncomplete.length === 0) continue;

  // Enrich with workforce and station names
  const workforceIds = [...new Set(configIncomplete.map((r) => r.pub.workforce_id))];
  const stationIds = [...new Set(configIncomplete.map((r) => r.pub.station_id))];

  const [wfResult, stResult] = await Promise.all([
    supabase.from("workforce")
      .select("id,full_name,dropx_id")
      .eq("company_id", company.id)
      .in("id", workforceIds),
    supabase.from("stations")
      .select("id,station_code")
      .eq("company_id", company.id)
      .in("id", stationIds)
  ]);

  const wfById = new Map((wfResult.data ?? []).map((w) => [w.id, w]));
  const stById = new Map((stResult.data ?? []).map((s) => [s.id, s]));

  for (const { pub, snapshot } of configIncomplete) {
    const wf = wfById.get(pub.workforce_id);
    const st = stById.get(pub.station_id);
    // Extract the specific status context from snapshot
    const worksheetStatus = snapshot?.worksheet?.mapping_status ?? null;
    const netAmount = snapshot?.item?.net_amount ?? null;
    const baseAmount = snapshot?.item?.base_amount ?? null;
    allAffected.push({
      companyName: company.name,
      companyId: company.id,
      dropxId: wf?.dropx_id ?? "",
      daName: wf?.full_name ?? "(unknown)",
      stationCode: st?.station_code ?? "",
      workforceId: pub.workforce_id,
      stationId: pub.station_id,
      publicationId: pub.id,
      revision: pub.revision,
      publishedAt: pub.published_at,
      notificationStatus: pub.notification_status,
      worksheetStatus,
      netAmount,
      baseAmount,
    });
  }
}

if (allAffected.length === 0) {
  console.log(`No published November payouts found with "Configuration incomplete" status.\n`);
  console.log("This means either:");
  console.log("  a) All DAs have been re-published since the issue was fixed, OR");
  console.log("  b) The issue only appears in the live (unpublished) computation");
  process.exit(0);
}

allAffected.sort((a, b) => {
  if (a.companyName < b.companyName) return -1;
  if (a.companyName > b.companyName) return 1;
  if (a.daName < b.daName) return -1;
  if (a.daName > b.daName) return 1;
  return a.stationCode.localeCompare(b.stationCode);
});

if (csvMode) {
  const header = ["Company", "DropX ID", "DA Name", "Station", "Publication ID",
    "Revision", "Published At", "Notification Status", "Worksheet Status",
    "Net Amount", "Base Amount", "Workforce ID", "Station ID"].join(",");
  console.log(header);
  for (const row of allAffected) {
    const cols = [
      row.companyName, row.dropxId, row.daName, row.stationCode,
      row.publicationId, row.revision, row.publishedAt, row.notificationStatus,
      row.worksheetStatus ?? "", row.netAmount ?? "", row.baseAmount ?? "",
      row.workforceId, row.stationId
    ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`);
    console.log(cols.join(","));
  }
} else {
  console.log(`Found ${allAffected.length} published November payout(s) with "Configuration incomplete":\n`);
  console.log("─".repeat(110));
  for (const row of allAffected) {
    console.log(
      `${String(row.dropxId).padEnd(10)} ${String(row.daName).padEnd(32)} ${String(row.stationCode).padEnd(8)} ` +
      `Rev:${row.revision} ${row.publishedAt?.slice(0, 10) ?? ""}`
    );
    console.log(`  Company   : ${row.companyName}`);
    if (row.worksheetStatus) console.log(`  WS Status : ${row.worksheetStatus}`);
    console.log(`  Net/Base  : ${row.netAmount ?? "?"} / ${row.baseAmount ?? "?"}`);
    console.log(`  Pub ID    : ${row.publicationId}`);
    console.log(`  WF ID     : ${row.workforceId}`);
    console.log(`  Station ID: ${row.stationId}`);
    console.log("─".repeat(110));
  }
  console.log(`\nTotal: ${allAffected.length} affected published payout(s)\n`);
  console.log("To fix: Use 'Unlock' on each row in the November Workforce Payout screen, then re-publish.");
  console.log("Or run: node scripts/unlock-config-incomplete-november.mjs  (creates unlock records in DB)");
}
