/**
 * Detailed diagnostic for the 3 live CI cases found by scan-live-ci-nov.mjs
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

const cases = [
  { attId: "009a712a-01f4-417d-aa1a-3e31aa8b405f", name: "MAHESH A", dropxId: "KOZA5289", stationCode: "KOZA", issue: "no_att_source" },
  { attId: "5ed92287-acd7-4a3a-90be-4fcabcedd5eb", name: "AMAN YADAV", dropxId: "JUGD140008", stationCode: "JUGD", issue: "multiple_att_sources" },
  { attId: "8855a1e0-d2de-45be-8a8c-064458a29226", name: "MONAJ KUMAR PRADHAN", dropxId: "HBSC1004", stationCode: "HBSC", issue: "no_att_source" },
];

const FROM = "2026-11-01";
const TO = "2026-11-30";

for (const c of cases) {
  console.log(`\n${"=".repeat(80)}`);
  console.log(`${c.name} (${c.dropxId}) @ ${c.stationCode} — issue: ${c.issue}`);
  console.log("=".repeat(80));

  // Fetch attendance record
  const { data: att } = await sb
    .from("workforce_payout_attendance_values")
    .select("id, workforce_id, station_id, quantity, effective_from, effective_to, attendance_basis")
    .eq("id", c.attId)
    .single();

  console.log(`Attendance: qty=${att?.quantity}, ${att?.effective_from}→${att?.effective_to}, basis=${att?.attendance_basis}`);
  const wfId = att?.workforce_id;
  const stId = att?.station_id;

  // Fetch all mappings for this workforce active in Nov
  const { data: mappings } = await sb
    .from("field_executive_provider_mappings")
    .select("id, workforce_id, station_id, payment_method_id, effective_from, effective_to, status, payment_values")
    .eq("workforce_id", wfId)
    .lte("effective_from", TO)
    .or(`effective_to.is.null,effective_to.gte.${FROM}`);

  console.log(`\nMappings for ${c.name} active in Nov (${mappings?.length ?? 0}):`);
  for (const m of mappings ?? []) {
    const { data: st } = await sb.from("stations").select("station_code").eq("id", m.station_id).single();
    console.log(`  ID: ${m.id.slice(0,8)} | Station: ${st?.station_code ?? m.station_id} | PM: ${m.payment_method_id.slice(0,8)} | ${m.effective_from}→${m.effective_to ?? "open"} | Status: ${m.status}`);

    // Fetch PMC
    const { data: pmc } = await sb
      .from("payment_method_components")
      .select("component_code, component_type, label, pay_schedule, sort_order, payment_fields(id, code, label, pay_schedule, field_type, calculation_type, calculation_source)")
      .eq("is_active", true)
      .eq("payment_method_id", m.payment_method_id)
      .order("sort_order").order("id");

    const attComponents = (pmc ?? []).filter(comp => {
      const field = Array.isArray(comp.payment_fields) ? comp.payment_fields[0] : comp.payment_fields;
      const calcSrc = field?.calculation_source ?? "(none)";
      const calcType = field?.calculation_type ?? "(none)";
      const fieldType = field?.field_type ?? comp.component_type ?? "(none)";
      const paySchedule = field?.pay_schedule ?? comp.pay_schedule ?? "(none)";
      return directPayAttendanceBasis(calcSrc, fieldType, calcType, paySchedule) === "days";
    });

    console.log(`    PMC total: ${pmc?.length ?? 0}, att_eligibility days components: ${attComponents.length}`);
    for (const comp of attComponents) {
      const field = Array.isArray(comp.payment_fields) ? comp.payment_fields[0] : comp.payment_fields;
      console.log(`      ${comp.component_code}: calc_type=${field?.calculation_type}, sched=${field?.pay_schedule}`);
      const pv = m.payment_values ?? {};
      const rate = pv[comp.component_code] ?? pv[comp.component_code?.toUpperCase()] ?? "(missing)";
      console.log(`      rate from payment_values: ${rate}`);
    }

    if (attComponents.length === 0) {
      console.log(`    → No attendance_eligibility components → this mapping does NOT provide att coverage`);
    }
  }

  // Specifically check: for station = c.stationCode, which mappings match?
  const stationMappings = (mappings ?? []).filter(m => m.station_id === stId || !m.station_id);
  console.log(`\nMappings covering station ${c.stationCode} (station_id=${stId?.slice(0,8) ?? "?"}): ${stationMappings.length}`);

  if (c.issue === "multiple_att_sources") {
    console.log("→ Root cause: multiple overlapping active mappings at same station with att_eligibility components");
    console.log("  Fix: One mapping needs to be closed (effective_to set) or changed to a PM without att_eligibility");
  } else {
    console.log("→ Root cause: no active mapping at this station has att_eligibility 'days' components");
    console.log("  Fix: Either update the mapping's PM to include att_eligibility component, or create a correct mapping");
  }
}
