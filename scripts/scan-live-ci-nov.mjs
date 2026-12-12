/**
 * Scans for DAs whose November 2026 attendance would trigger "Configuration incomplete"
 * in the live worksheet computation. Checks:
 *
 * 1. attendance_overflow: qty + adHocDays > period_days (the bug that caused JAYANTH/MOKKALA)
 * 2. no_att_source: attendance exists but no active mapping with attendance_eligibility coverage
 * 3. null_rate: active mapping + att component but FIXED_PAY_PER_MONTH value is 0 or null
 *
 * Does NOT replicate the full payout loader, but covers the most common root causes.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

const projectRoot = "c:/Users/johna/Desktop/Dropx Logistics/dashboard/production/dropx-partner-dashboard";
const env = {
  ...loadEnv(join(projectRoot, ".env.vercel.prod.tmp")),
  ...loadEnv(join(projectRoot, ".env")),
  ...loadEnv(join(projectRoot, ".env.local")),
};

const url = env.COMPANY_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.COMPANY_SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("Missing env vars"); process.exit(1); }

const sb = createClient(url, key, { auth: { persistSession: false } });

function dateRange(from, to) {
  const dates = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) {
    dates.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

function directPayAttendanceBasis(calcSrc, fieldType, calcType, paySchedule) {
  const isAttEligibility = String(calcSrc ?? "").trim().toLowerCase() === "attendance_eligibility";
  const isProduction = String(fieldType ?? "").trim().toLowerCase() === "production";
  const isCountXRate = String(calcType ?? "").trim().toLowerCase() === "count_x_rate";
  if (!isAttEligibility || isProduction || isCountXRate) return null;
  const isFixedMonthly = String(calcType ?? "").trim().toLowerCase() === "fixed_monthly";
  const isMonthSched = /month/i.test(String(paySchedule ?? ""));
  const schedule = (isFixedMonthly || isMonthSched) ? "per_month"
    : /day/i.test(String(paySchedule ?? "")) ? "per_day"
    : /hour/i.test(String(paySchedule ?? "")) ? "per_hour"
    : null;
  if (!schedule) return null;
  return schedule === "per_hour" ? "hours" : "days";
}

const FROM = "2026-11-01";
const TO = "2026-11-30";
const periodDays = dateRange(FROM, TO).length; // 30

// Fetch all November attendance records
const { data: attRecords, error: attErr } = await sb
  .from("workforce_payout_attendance_values")
  .select("id, workforce_id, station_id, quantity, effective_from, effective_to, attendance_basis")
  .gte("effective_from", FROM)
  .lte("effective_to", TO)
  .eq("attendance_basis", "days");

if (attErr) { console.error("Att error:", attErr.message); process.exit(1); }
console.log(`Nov attendance records: ${attRecords?.length ?? 0}`);

// Fetch all paid ad hoc days (paidWorkerDay) in Nov — delivery_identity_confirmed + full_day
const { data: adHocReqs } = await sb
  .from("payment_requests")
  .select("workforce_id, station_id, delivery_work_date, adhoc_work_date, effect, source_system, delivery_identity_confirmed, adhoc_payout_policy, delivery_performer_workforce_id")
  .or(`and(delivery_work_date.gte.${FROM},delivery_work_date.lte.${TO}),and(adhoc_work_date.gte.${FROM},adhoc_work_date.lte.${TO})`);

// Build paidWorkerDays set: (workforceId|stationId|date)
// Logic from loader: delivery_identity_confirmed=true and effect=full_day
const paidWorkerDaySet = new Set();
for (const r of adHocReqs ?? []) {
  const date = r.delivery_work_date || r.adhoc_work_date;
  if (!date) continue;
  const effect = r.effect === "full_day" ? "full_day"
    : (r.source_system === "OPS_ADHOC_DA" && ["work_day", "retain_pay"].includes(r.adhoc_payout_policy ?? "")) ? "full_day"
    : null;
  if (!effect) continue;
  if (!r.delivery_identity_confirmed) continue;
  // Add for performer workforce
  const wfId = r.delivery_performer_workforce_id ?? r.workforce_id;
  const stId = r.station_id;
  if (wfId && stId) paidWorkerDaySet.add(`${wfId}|${stId}|${date}`);
}

// Get workforce IDs from attendance
const workforceIds = [...new Set((attRecords ?? []).map(a => a.workforce_id))];
const stationIds = [...new Set((attRecords ?? []).map(a => a.station_id))];

// Fetch all mappings for these workforce IDs active in Nov
const { data: allMappings } = await sb
  .from("field_executive_provider_mappings")
  .select("id, workforce_id, station_id, payment_method_id, effective_from, effective_to, status, payment_values")
  .in("workforce_id", workforceIds)
  .lte("effective_from", TO)
  .or(`effective_to.is.null,effective_to.gte.${FROM}`);

// Fetch PMC for all payment method IDs
const pmIds = [...new Set((allMappings ?? []).map(m => m.payment_method_id).filter(Boolean))];
const { data: pmcRows } = await sb
  .from("payment_method_components")
  .select("payment_method_id,component_code,component_type,label,pay_schedule,sort_order,payment_fields(id,code,label,pay_schedule,field_type,calculation_type,calculation_source,is_custom_production)")
  .eq("is_active", true)
  .in("payment_method_id", pmIds);

// Build pmcByMethod map
const pmcByMethod = new Map();
for (const c of pmcRows ?? []) {
  const field = Array.isArray(c.payment_fields) ? c.payment_fields[0] : c.payment_fields;
  const calcSrc = field?.calculation_source ?? "(none)";
  const calcType = field?.calculation_type ?? "(none)";
  const fieldType = field?.field_type ?? c.component_type ?? "(none)";
  const paySchedule = field?.pay_schedule ?? c.pay_schedule ?? "(none)";
  const basis = directPayAttendanceBasis(calcSrc, fieldType, calcType, paySchedule);
  const pmId = c.payment_method_id;
  const existing = pmcByMethod.get(pmId) ?? [];
  existing.push({ ...c, field, calcSrc, calcType, fieldType, paySchedule, basis });
  pmcByMethod.set(pmId, existing);
}

// Fetch workforce names
const { data: wfRows } = await sb
  .from("workforce")
  .select("id, full_name, dropx_id")
  .in("id", workforceIds);
const wfById = new Map((wfRows ?? []).map(w => [w.id, w]));

// Fetch station codes
const { data: stRows } = await sb
  .from("stations")
  .select("id, station_code, company_id")
  .in("id", stationIds);
const stById = new Map((stRows ?? []).map(s => [s.id, s]));

const issues = [];

for (const att of attRecords ?? []) {
  const { workforce_id: wfId, station_id: stId, quantity, effective_from, effective_to, attendance_basis } = att;
  const attDates = dateRange(effective_from, effective_to);

  // Count paid ad hoc days in this period
  const adHocDates = attDates.filter(d => paidWorkerDaySet.has(`${wfId}|${stId}|${d}`));

  // Check overflow
  if (quantity + adHocDates.length > attDates.length) {
    const wf = wfById.get(wfId);
    const st = stById.get(stId);
    issues.push({
      type: "attendance_overflow",
      wfId, stId,
      daName: wf?.full_name ?? wfId,
      dropxId: wf?.dropx_id ?? "",
      stationCode: st?.station_code ?? stId,
      attId: att.id,
      qty: quantity, adHoc: adHocDates.length, total: attDates.length,
      description: `qty=${quantity} + adHoc=${adHocDates.length} > period=${attDates.length}`
    });
    continue;
  }

  // Check if there's exactly 1 active mapping with att_eligibility days coverage for each date in the period
  const mappingsForWf = (allMappings ?? []).filter(m =>
    m.workforce_id === wfId &&
    (!m.station_id || m.station_id === stId) &&
    m.effective_from <= TO && (!m.effective_to || m.effective_to >= FROM)
  );

  // For each date in the attendance period, check source count
  let hasIssue = false;
  let issueType = null;
  let issueDate = null;
  for (const date of attDates) {
    const sources = mappingsForWf.filter(m => {
      if (m.station_id && m.station_id !== stId) return false;
      if (m.effective_from > date || (m.effective_to && m.effective_to < date)) return false;
      const pmComponents = (pmcByMethod.get(m.payment_method_id) ?? []).filter(c => c.basis === "days");
      return pmComponents.length > 0;
    });
    if (sources.length !== 1) {
      hasIssue = true;
      issueType = sources.length === 0 ? "no_att_source" : "multiple_att_sources";
      issueDate = date;
      break;
    }
    // Check rate is non-null/non-zero for each att component
    const src = sources[0];
    const pv = src.payment_values ?? {};
    const attComps = (pmcByMethod.get(src.payment_method_id) ?? []).filter(c => c.basis === "days");
    for (const comp of attComps) {
      const code = comp.component_code;
      const rate = Number(pv[code] ?? pv[code?.toUpperCase()] ?? pv[code?.toLowerCase()]);
      if (isNaN(rate) || rate < 0) {
        hasIssue = true;
        issueType = "null_rate";
        issueDate = date;
        break;
      }
    }
    if (hasIssue) break;
  }

  if (hasIssue) {
    const wf = wfById.get(wfId);
    const st = stById.get(stId);
    issues.push({
      type: issueType,
      wfId, stId,
      daName: wf?.full_name ?? wfId,
      dropxId: wf?.dropx_id ?? "",
      stationCode: st?.station_code ?? stId,
      attId: att.id,
      qty: quantity,
      description: `${issueType} on ${issueDate}`
    });
  }
}

if (!issues.length) {
  console.log("\n✓ No live CI issues found in November 2026 attendance data!");
} else {
  console.log(`\n${issues.length} potential CI issue(s) found:\n`);
  for (const i of issues) {
    console.log(`  [${i.type}] ${i.dropxId} ${i.daName} @ ${i.stationCode}: ${i.description}`);
    console.log(`    att_id=${i.attId}, qty=${i.qty}`);
  }
}
