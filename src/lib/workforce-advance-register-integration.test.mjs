import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const registerPage = source("../app/payments/workforce-advances/page.tsx");
const combinedRegisterPage = source("../app/payments/advance-register/page.tsx");
const registerComponent = source("../components/workforce-advance-register.tsx");
const registerView = source("./workforce-advance-register-view.ts");
const addAdvanceRoute = source("../app/api/payments/workforce-advances/route.ts");
const reassignAdvanceRoute = source("../app/api/payments/workforce-advances/reassign/route.ts");
const bulkUploadComponent = source("../components/workforce-advance-bulk-upload.tsx");
const bulkUploadRoute = source("../app/api/payments/workforce-advances/bulk-upload/route.ts");
const payoutPage = source("../app/payments/workforce-payouts/page.tsx");
const payoutTable = source("../components/workforce-payout-table.tsx");
const payoutLoader = source("./workforce-payout-loader.ts");
const deductAdvancesRoute = source("../app/api/payments/workforce-payouts/deduct-advances/route.ts");
const recoveryHardeningMigration = source("../../supabase/migrations/20261007110000_workforce_advance_recovery_hardening.sql");
const finalSafetyMigration = source("../../supabase/migrations/20261007112000_workforce_advance_recovery_overlap_lock_order.sql");
const allPendingRecoveryMigration = source("../../supabase/migrations/20261007170000_workforce_advance_recovery_all_pending.sql");
const periodDependencyMigration = source("../../supabase/migrations/20261007171000_workforce_payout_period_dependency_revisions.sql");
const importHardeningMigration = source("../../supabase/migrations/20261007111000_workforce_advance_import_hardening.sql");
const reassignmentMigration = source("../../supabase/migrations/20261007210000_workforce_advance_reassignment.sql");
const reassignmentPaidLocationFix = source("../../supabase/migrations/20261007211000_workforce_advance_reassignment_paid_location_fix.sql");
const dependencyRefreshMigration = source("../../supabase/migrations/20261010045430_workforce_payout_dependency_refresh_queue.sql");

test("the retired Workforce page redirects to the combined register and is absent from navigation", () => {
  assert.match(registerPage, /permanentRedirect\("\/payments\/advance-register"\)/);
  for (const path of ["./app-navigation.ts", "./ops-pulse/navigation.ts", "./ops-pulse/demo/catalog.ts"]) {
    assert.doesNotMatch(source(path), /"\/payments\/workforce-advances"/);
  }
});





test("bulk import hardening atomically records opening deductions and stable duplicate keys", () => {
  assert.match(importHardeningMigration, /v_deducted_amount\s*:=\s*coalesce/i);
  assert.match(importHardeningMigration, /v_deducted_amount\s*<\s*0[\s\S]*?v_deducted_amount\s*>\s*v_amount/i);
  assert.match(importHardeningMigration, /v_business_key\s*:=\s*'WAI1-'\s*\|\|\s*md5/i);
  assert.match(importHardeningMigration, /duplicates an advance already in the register/i);
  assert.match(importHardeningMigration, /insert into public\.workforce_advance_recoveries\([\s\S]*?'opening_balance'[\s\S]*?'deducted'/i);
  assert.match(importHardeningMigration, /period_start, period_end[\s\S]*?v_advance_date, v_advance_date/i);
  assert.match(importHardeningMigration, /revoke all on function public\.workforce_apply_advance_import/i);
  assert.match(importHardeningMigration, /grant execute on function public\.workforce_apply_advance_import/i);
});

test("manual advance entry has an accessible searchable Workforce selector and labelled register filters", () => {
  assert.match(registerComponent, /function\s+WorkforceSearchSelect/);
  assert.match(registerComponent, /role=["']combobox["']/);
  assert.match(registerComponent, /aria-autocomplete=["']list["']/);
  assert.match(registerComponent, /role=["']listbox["']/);
  assert.match(registerComponent, /name=["']workforceId["'][^>]+type=["']hidden["']/);
  assert.match(registerComponent, /Select a Workforce member from the search results\./);
  assert.match(registerComponent, /<span>Search advances<\/span>/);
  assert.match(registerComponent, /label=["']Deduction status["']/);
});

test("advance register filters are searchable multi-check controls with an inclusive paid-on range", () => {
  assert.match(registerComponent, /function\s+AdvanceMultiFilter/);
  assert.match(registerComponent, /aria-haspopup=["']dialog["']/);
  assert.match(registerComponent, /placeholder=\{`Search \$\{label\.toLowerCase\(\)\}`\}/);
  assert.match(registerComponent, /visibleOptions\.map[\s\S]*?type=["']checkbox["']/);
  for (const label of [
    "Current location",
    "Advance paid at",
    "Designation",
    "Payment mode",
    "Deduction status",
    "Registration status",
    "Source",
    "Payroll month",
    "Category"
  ]) assert.match(registerComponent, new RegExp(`label=["']${label}["']`));
  assert.match(registerComponent, /<span>Paid from<\/span>[\s\S]*?type=["']date["']/);
  assert.match(registerComponent, /<span>Paid to<\/span>[\s\S]*?type=["']date["']/);
  assert.match(registerComponent, /Paid from date must be on or before paid to date\./);
  assert.match(registerComponent, /function\s+clearFilters\(\)[\s\S]*?setSearch\(["']["']\)[\s\S]*?setLocations\(\[\]\)[\s\S]*?setDateFrom\(["']["']\)[\s\S]*?setDateTo\(["']["']\)[\s\S]*?setPage\(1\)/);
});

test("filtered rows drive totals, table pagination and the view-scoped CSV export", () => {
  assert.match(registerComponent, /facetRows\(rows,/);
  for (const [facet, selection] of Object.entries({ location: "locations", paidLocation: "paidLocations", designation: "designations", paymentMode: "paymentModes", status: "statuses", source: "sources", registration: "registrationStatuses", payrollMonth: "payrollMonths" })) {
    assert.match(registerComponent, new RegExp(`${facet}: \\{ selected: ${selection},`));
  }
  assert.match(registerComponent, /matchesWorkforceAdvanceFilters\(row, search, \{ \.\.\.filters, locations: \[\], paidLocations: \[\], designations: \[\], paymentModes: \[\], statuses: \[\], sources: \[\], registrationStatuses: \[\], payrollMonths: \[\], categories: \[\] \}\)/);
  assert.match(registerComponent, /const filtered = facets\.rows;/);
  assert.doesNotMatch(registerComponent, /useDeferredValue/);
  assert.match(registerComponent, /summarizeWorkforceAdvanceRows\(filtered\)/);
  assert.match(registerComponent, /money\(summary\.total\)/);
  assert.match(registerComponent, /money\(summary\.deducted\)/);
  assert.match(registerComponent, /money\(summary\.pending\)/);
  assert.match(registerComponent, /const visible\s*=\s*filtered\.slice/);
  assert.match(registerComponent, /buildWorkforceAdvanceCsv\(filtered,\s*personLabel\)/);
  assert.match(registerComponent, /Export filtered CSV/);
  assert.doesNotMatch(registerComponent, /fetch\([^)]*workforce-advances[^)]*export/i);
  assert.match(registerView, /return "\\uFEFF"/);
  assert.match(registerView, /numericIdentifierAtRisk/);
  assert.match(registerView, /startsLikeFormula/);
  assert.match(registerComponent, /Unassigned \/ unavailable/);
});



test("advance deductions revise already-published payout snapshots without fake import provenance", () => {
  assert.match(dependencyRefreshMigration, /add column refresh_source text not null default 'input_batch'/i);
  assert.match(dependencyRefreshMigration, /add column refresh_request_id uuid/i);
  assert.match(
    dependencyRefreshMigration,
    /refresh_source = 'payout_dependency'[\s\S]*?input_batch_id is null/i
  );
  assert.match(
    dependencyRefreshMigration,
    /create trigger workforce_payout_deduction_values_90_queue_publication_refresh[\s\S]*?after insert or update or delete on public\.workforce_payout_deduction_values/i
  );
  assert.match(
    dependencyRefreshMigration,
    /old\.source_type in \('advance_register', 'payment_recovery'\)[\s\S]*?new\.source_type in \('advance_register', 'payment_recovery'\)/i
  );
  assert.match(dependencyRefreshMigration, /old\.amount is not distinct from new\.amount/i);
  assert.match(
    dependencyRefreshMigration,
    /revision_source in \([\s\S]*?'initial'[\s\S]*?'input_batch_refresh'[\s\S]*?'mapping_relock'[\s\S]*?'dependency_refresh'/i
  );
  assert.match(dependencyRefreshMigration, /case when v_revision_source = ''input_batch''[\s\S]*?''dependency_refresh''/i);
  assert.match(
    dependencyRefreshMigration,
    /new\.revision_source in \('input_batch_refresh', 'dependency_refresh'\)[\s\S]*?previous\.mapping_relock_id/i
  );
  assert.match(
    dependencyRefreshMigration,
    /public\.workforce_advance_recoveries recovery[\s\S]*?recovery\.created_at > latest\.published_at[\s\S]*?recovery\.reversed_at/i
  );
  assert.doesNotMatch(dependencyRefreshMigration, /insert into public\.workforce_payout_import_batches/i);

  const cutover=source("../../supabase/migrations/20261029115529_unified_advance_cutover.sql");
  assert.match(cutover,/pay_advance_queue_payout_refresh/);
  assert.match(cutover,/enqueue_workforce_payout_dependency_refresh/);
});

test("high-frequency attendance and shipment revisions are scoped to the payout month", () => {
  assert.match(periodDependencyMigration, /create table public\.workforce_payout_period_dependency_revisions/i);
  assert.match(
    periodDependencyMigration,
    /primary key \(company_id, period_month\)[\s\S]*?period_month = date_trunc\('month', period_month\)::date/i
  );
  assert.match(
    periodDependencyMigration,
    /foreach v_table in array array\['attendance_daily', 'cps_shipment_daily'\][\s\S]*?drop trigger if exists workforce_payout_dependency_revision_insert[\s\S]*?create trigger workforce_payout_period_dependency_revision_insert/i
  );
  assert.match(periodDependencyMigration, /punch_date[\s\S]*?work_date/);
  assert.match(periodDependencyMigration, /payout_period_old_rows[\s\S]*?union[\s\S]*?payout_period_new_rows/i);
  assert.match(
    periodDependencyMigration,
    /perform public\.lock_workforce_payment_allocation_company\(p_company_id\)[\s\S]*?on conflict \(company_id, period_month\) do update/i
  );
  assert.match(
    periodDependencyMigration,
    /generate_series\([\s\S]*?p_period_start[\s\S]*?p_period_end[\s\S]*?workforce_payout_period_dependency_revisions/i
  );
  assert.match(
    periodDependencyMigration,
    /coalesce\(company_revision\.revision, 0\)[\s\S]*?period_material\.value/i
  );
  assert.match(
    periodDependencyMigration,
    /create policy workforce_payout_period_dependency_revisions_service_role_select[\s\S]*?to service_role using \(true\)/i
  );
  assert.match(periodDependencyMigration, /grant execute on function public\.workforce_advance_recovery_snapshot_hash[\s\S]*?to service_role/i);
});

test("recovery hardening versions all loader inputs and preserves FIFO audit history", () => {
  const loaderTables = new Set([...payoutLoader.matchAll(/\.from\(["']([^"']+)["']\)/g)].map((match) => match[1]));
  for (const table of loaderTables) {
    if (table === "workforce_payout_count_inclusions") {
      // This newer input is versioned directly in the period snapshot hash,
      // rather than the original company-wide dependency trigger migration.
      const inclusion = source("../../supabase/migrations/20261207092434_payout_excluded_count_inclusions.sql");
      assert.match(inclusion, /create or replace function public\.workforce_advance_recovery_snapshot_hash/);
      assert.match(inclusion, /string_agg\(id::text\|\|':'\|\|included_units::text\|\|':'\|\|source_key/);
      assert.match(inclusion, /company_id=p_company_id and work_date between p_period_start and p_period_end/);
      assert.match(inclusion, /perform public\.lock_workforce_payment_allocation_company\(p_company\)/);
      assert.match(inclusion, /p_expected_hash is distinct from public\.workforce_advance_recovery_snapshot_hash/);
      assert.match(inclusion, /enqueue_workforce_payout_dependency_refresh\(p_company,p_worker,p_station,p_date,p_date,p_actor\)/);
      continue;
    }
    if (table === "workforce_worked_id_absent_days" || table === "workforce_reviewed_attendance_values" || table === "workforce_reviewed_attendance_overrides") {
      // These are private projections, not independently writable inputs. Review
      // saves version their work month; raw attendance keeps its existing triggers.
      const review = source("../../supabase/migrations/20261107055448_workforce_worked_id_review.sql");
      assert.match(review, /workforce_bump_payout_period_dependency_revision\(p_company,p_date\)/);
      assert.match(review, /enqueue_workforce_payout_dependency_refresh\(p_company,x,p_station,p_date,p_date,p_actor\)/);
      if (table === "workforce_worked_id_absent_days") {
        const projection = source("../../supabase/migrations/20261203081409_worked_id_absent_delivery_exclusion.sql");
        assert.match(projection, /from public\.workforce_worked_id_reviews where decision='not_worked'/);
        assert.match(projection, /public\.workforce_worked_id_shares s join public\.workforce_worked_id_reviews/);
      } else {
        const projection = source("../../supabase/migrations/20261203135808_worked_id_imported_attendance_review.sql");
        const rawTable = table.replace("workforce_reviewed_", "workforce_payout_");
        assert.match(projection, new RegExp(`from public\\.${rawTable}`));
        assert.match(projection, /public\.workforce_worked_id_reviews/);
        assert.match(recoveryHardeningMigration, new RegExp(`'${rawTable}'`));
      }
      continue;
    }
    if (table === "workforce_payout_production_facts") {
      const projection = source("../../supabase/migrations/20261203081951_worked_id_absent_production_projection.sql");
      assert.match(projection, /from public\.workforce_custom_production_inputs/);
      assert.match(projection, /public\.workforce_worked_id_absent_days/);
      assert.match(recoveryHardeningMigration, /'workforce_custom_production_inputs'/);
      const review = source("../../supabase/migrations/20261107055448_workforce_worked_id_review.sql");
      assert.match(review, /workforce_bump_payout_period_dependency_revision\(p_company,p_date\)/);
      continue;
    }
    if (table === "provider_member_nil_maps") {
      // Nill is a report-only label. Allocation edits already bump revisions;
      // changing this disposition alone must not invalidate published earnings.
      assert.match(payoutLoader, /const isNilMappedActivity = indexPayoutNilMaps/);
      assert.match(payoutLoader, /resolution.kind === "unmapped"[\s\S]*?isNilMappedActivity/);
      const reportOnly = payoutLoader.slice(payoutLoader.indexOf("const reportOnlyRows:"), payoutLoader.indexOf("const directAllocationGroups ="));
      assert.match(reportOnly, /group.kind === "nil_mapped"/);
      assert.match(reportOnly, /paymentDetailsAvailable: false/);
      assert.match(reportOnly, /netAmount: 0/);
      continue;
    }
    if (table === "workforce_payout_linked_pan_aadhaar") {
      // Link status is a live bank eligibility check, not an earnings input.
      // An override should not invalidate published amounts for the company.
      const linkage = source("../../supabase/migrations/20261112172146_workforce_payout_pan_aadhaar_overrides.sql");
      assert.match(linkage, /create or replace view public\.workforce_payout_linked_pan_aadhaar/);
      assert.match(linkage, /override\.pair_hash = encode\(sha256/);
      assert.match(linkage, /new_gate constant text := \$new\$\s+from public\.workforce_payout_linked_pan_aadhaar/);
      continue;
    }
    if (table === "workforce_payout_shipment_facts" || table === "workforce_payout_attendance_facts") {
      const review = source("../../supabase/migrations/20261107055448_workforce_worked_id_review.sql");
      assert.match(review, new RegExp(`create or replace view public\\.${table}`));
      assert.match(review, /workforce_bump_payout_period_dependency_revision\(p_company,p_date\)/);
      assert.match(review, /from public\.cps_shipment_daily/);
      assert.match(review, /from public\.attendance_daily/);
      continue;
    }
    if (table === "payment_adhoc_driver_absences") {
      const absenceDependency = source("../../supabase/migrations/20261104081848_adhoc_driver_payout_dependency.sql");
      assert.match(absenceDependency, /public\.payment_adhoc_driver_absences/);
      for (const event of ["insert", "update", "delete", "truncate"]) {
        assert.match(absenceDependency, new RegExp(`create trigger workforce_payout_dependency_revision_${event}[\\s\\S]*after ${event}`, "i"));
      }
      assert.match(absenceDependency, /workforce_touch_payout_dependency_from_changed_rows/);
      continue;
    }
    if (table === "payment_conversion_rate_rules") {
      const conversionDependency = source("../../supabase/migrations/20261102065530_conversion_rate_payout_dependency.sql");
      assert.match(conversionDependency, /public\.payment_conversion_rate_rules/);
      for (const event of ["insert", "update", "delete", "truncate"]) {
        assert.match(conversionDependency, new RegExp(`create trigger workforce_payout_dependency_revision_${event}[\\s\\S]*after ${event}`, "i"));
      }
      assert.match(conversionDependency, /workforce_touch_payout_dependency_from_changed_rows/);
      continue;
    }
    if (table === "workforce_incentive_campaigns") {
      const incentiveDependency = source(
        "../../supabase/migrations/20261101064638_workforce_incentive_payout_dependency.sql"
      );
      assert.match(incentiveDependency, /public\.workforce_incentive_campaigns/);
      for (const event of ["insert", "update", "delete", "truncate"]) {
        assert.match(
          incentiveDependency,
          new RegExp(`create trigger workforce_payout_dependency_revision_${event}[\\s\\S]*after ${event}`, "i")
        );
      }
      assert.match(incentiveDependency, /workforce_touch_payout_dependency_from_changed_rows/);
      continue;
    }
    if (table === "workforce_payout_payment_items") {
      const bankDependency = source("../../supabase/migrations/20261029190000_workforce_bank_balance_dependency.sql");
      assert.match(bankDependency, /'workforce_payout_payment_items'/);
      for (const event of ["insert", "update", "delete"]) {
        assert.match(bankDependency, new RegExp(`create trigger workforce_payout_dependency_revision_${event} after ${event}`));
      }
      assert.match(bankDependency, /workforce_touch_payout_dependency_from_changed_rows/);
      continue;
    }
    if (table === "payment_requests") {
      const paidDayMigration = source("../../supabase/migrations/20261025120000_adhoc_wishmaster_paid_days.sql");
      assert.match(paidDayMigration, /lock_workforce_payment_allocation_company\(new.company_id\)/);
      assert.match(paidDayMigration, /lower\(new.status\) in \('processed','paid'\)[\s\S]*workforce_bump_payout_period_dependency_revision\(new.company_id,new.adhoc_work_date\)/);
      assert.match(paidDayMigration, /enqueue_workforce_payout_dependency_refresh/);
      continue;
    }
    assert.match(
      recoveryHardeningMigration,
      new RegExp(`['\"]${table}['\"]`),
      `the dependency revision must include payout-loader table ${table}`
    );
  }
  for (const table of [
    "stations",
    "location_models",
    "field_executive_provider_mappings",
    "workforce_payment_allocations",
    "payment_field_provider_metrics",
    "provider_production_metrics",
    "workforce_deduction_heads",
    "workforce_payment_settings",
    "workforce_attendance_capture_settings",
    "workforce",
    "cps_shipment_daily",
    "contractors",
    "employees",
    "connect_profile_verifications",
    "payment_method_components",
    "payment_methods",
    "payment_fields",
    "workforce_payout_attendance_overrides",
    "workforce_payout_attendance_values",
    "workforce_payment_field_overrides",
    "workforce_custom_production_inputs",
    "attendance_daily",
    "workforce_additional_payment_fields",
    "workforce_additional_payment_values",
    "workforce_payout_deduction_values",
    "providers",
    "designations"
  ]) assert.match(recoveryHardeningMigration, new RegExp(`['\"]${table}['\"]`));

  assert.match(recoveryHardeningMigration, /create table public\.workforce_payout_dependency_revisions/i);
  assert.match(recoveryHardeningMigration, /create policy workforce_payout_dependency_revisions_service_role_select[\s\S]*?to service_role using \(true\)/i);
  assert.match(recoveryHardeningMigration, /information_schema\.columns[\s\S]*?column_info\.column_name = 'company_id'[\s\S]*?column_info\.udt_name = 'uuid'/i);
  assert.match(recoveryHardeningMigration, /statement_timestamp\(\) at time zone 'Asia\/Kolkata'/i);
  assert.match(recoveryHardeningMigration, /perform public\.lock_workforce_payment_allocation_company\(p_company_id\)[\s\S]*?workforce_advance_recovery_snapshot_hash/i);
  assert.ok(
    (recoveryHardeningMigration.match(/v_current_snapshot_hash\s*:=\s*public\.workforce_advance_recovery_snapshot_hash/gi) ?? []).length >= 2,
    "the RPC must validate the dependency revision both before mutation and before return"
  );
  assert.match(recoveryHardeningMigration, /if v_plan_is_identical then[\s\S]*?continue;/i);
  assert.match(recoveryHardeningMigration, /Later ADVANCE deductions already exist[\s\S]*?before recalculating this earlier period/i);
  assert.match(recoveryHardeningMigration, /recovery\.period_end < p_period_start/i);
});

test("final recovery safety rejects period overlap and keeps import lock order deterministic", () => {
  assert.match(
    finalSafetyMigration,
    /create or replace function public\.workforce_apply_advance_import[\s\S]*?order by workforce\.id[\s\S]*?for update;[\s\S]*?perform public\.lock_workforce_payment_allocation_company\(p_company_id\)/i
  );
  assert.match(
    finalSafetyMigration,
    /daterange\(recovery\.period_start, recovery\.period_end, '\[\]'\)[\s\S]*?&& daterange\(p_period_start, p_period_end, '\[\]'\)[\s\S]*?<> \(p_period_start, p_period_end\)/i
  );
  assert.match(
    finalSafetyMigration,
    /recovery\.recovery_type = 'opening_balance'[\s\S]*?recovery\.recovery_type = 'payout'[\s\S]*?recovery\.period_end < p_period_start/i
  );
  assert.match(
    finalSafetyMigration,
    /if v_plan_is_identical then[\s\S]*?continue;[\s\S]*?recovery\.period_start > p_period_end/i
  );
});

test("advance recovery includes every linked pending advance without a payment-date cutoff", () => {
  assert.match(allPendingRecoveryMigration, /create or replace function public\.workforce_apply_advance_recoveries/i);
  assert.doesNotMatch(allPendingRecoveryMigration, /advance\.advance_date\s*<=\s*p_period_end/i);
  assert.ok(
    (allPendingRecoveryMigration.match(/advance\.workforce_id\s*=\s*v_workforce_id/gi) ?? []).length >= 2,
    "only advances linked to the selected canonical Workforce identity may enter locking and FIFO planning"
  );
  assert.match(
    allPendingRecoveryMigration,
    /from public\.workforce_advances advance[\s\S]*?advance\.workforce_id = v_workforce_id[\s\S]*?order by advance\.advance_date, advance\.created_at, advance\.id[\s\S]*?for update/i
  );
  assert.match(
    allPendingRecoveryMigration,
    /with fifo as \([\s\S]*?where advance\.company_id = p_company_id[\s\S]*?advance\.workforce_id = v_workforce_id[\s\S]*?order by fifo\.advance_date, fifo\.created_at, fifo\.id/i
  );
  assert.match(
    allPendingRecoveryMigration,
    /recovery\.recovery_type = 'payout'[\s\S]*?\(recovery\.period_start, recovery\.period_end\)[\s\S]*?<> \(p_period_start, p_period_end\)/i
  );
  assert.doesNotMatch(allPendingRecoveryMigration, /onboarding_status|lifecycle_status|advance\.link_status\s*=\s*['"]pending['"]/i);
  assert.match(allPendingRecoveryMigration, /workforce_additional_payment_location_is_authorized/);
  assert.match(allPendingRecoveryMigration, /if v_plan_is_identical then[\s\S]*?continue;/i);
  assert.match(allPendingRecoveryMigration, /idempotency_key[\s\S]*?p_period_start::text[\s\S]*?p_period_end::text/i);
  assert.ok(
    (allPendingRecoveryMigration.match(/v_current_snapshot_hash\s*:=\s*public\.workforce_advance_recovery_snapshot_hash/gi) ?? []).length >= 2,
    "snapshot validation must remain before and after recovery mutation"
  );
  assert.match(allPendingRecoveryMigration, /revoke all on function public\.workforce_apply_advance_recoveries/i);
  assert.match(allPendingRecoveryMigration, /grant execute on function public\.workforce_apply_advance_recoveries[\s\S]*?to service_role/i);
});

test("the payout table exposes a confirmed ADVANCE deduction action for selected payouts", () => {
  assert.match(payoutTable, /async function deductPendingAdvances\(\)/);
  assert.match(payoutTable, /window\.confirm\([\s\S]*?oldest pending advances first[\s\S]*?never reduce net pay below zero/i);
  assert.match(payoutTable, /fetch\(["']\/api\/payments\/workforce-payouts\/deduct-advances["']/);
  assert.match(payoutTable, /periodStart,[\s\S]*?periodEnd,[\s\S]*?workforceId:\s*row\.reviewSubjectId[\s\S]*?stationId:\s*row\.locationId/);
  assert.match(payoutTable, /canDeductAdvances\s*\?\s*<button[^>]+onClick=\{deductPendingAdvances\}/);
  assert.match(payoutTable, /Deduct pending advances/);
  assert.match(payoutTable, /under ADVANCE/);
});

test("advance deduction and review submission use separate row eligibility", () => {
  assert.match(payoutTable, /ADVANCE_DEDUCTION_LOCKED_STATUSES\s*=\s*new Set\(\[[^\]]*["']approved["'][^\]]*["']paid["'][^\]]*["']finalized["']/);
  assert.match(payoutTable, /function\s+canDeductAdvanceFromPayout\(row:[^)]+\)[\s\S]*?row\.reviewSubjectId[\s\S]*?row\.locationId[\s\S]*?row\.paymentDetailsAvailable[\s\S]*?!ADVANCE_DEDUCTION_LOCKED_STATUSES\.has/);
  assert.match(payoutTable, /canDeductAdvances\s*&&\s*canDeductAdvanceFromPayout\(row\)/);
  assert.match(payoutTable, /reviewSelectedRows\s*=\s*useMemo\(\(\)\s*=>\s*selectedRows\.filter\(\(row\)\s*=>\s*canSendPayoutForReview\(row,\s*audience\)\)/);
  assert.match(payoutTable, /advanceSelectedRows\s*=\s*useMemo\(\(\)\s*=>\s*selectedRows\.filter\(canDeductAdvanceFromPayout\)/);
  assert.match(payoutTable, /skippedReviewSelectionCount\s*=\s*selectedRows\.length\s*-\s*reviewSelectedRows\.length/);
  assert.match(payoutTable, /reviewSelectedRows\.length\} of \{selectedRows\.length\} selected eligible for/);
  assert.match(payoutTable, /chunkPayoutRowsBySubject\(reviewSelectedRows,[\s\S]*?items:\s*chunk\.map/);
  assert.match(payoutTable, /disabled=\{!canPublish\s*\|\|\s*!reviewSelectedRows\.length/);
  assert.match(payoutTable, /chunkedValues\(advanceSelectedRows,[\s\S]*?items:\s*chunk\.map/);
  assert.match(payoutTable, /Available for advance deduction only\./);
});

test("the combined paid register retains company authorization and no manual entry actions", () => {
  assert.match(combinedRegisterPage, /requirePagePermission\("payment_process", "access"\)/);
  assert.match(combinedRegisterPage, /requireCompanyId\(authorization\)/);
  assert.match(combinedRegisterPage, /loadPaidAdvanceRegisterView\(supabaseAdmin, companyId\)/);
  assert.match(combinedRegisterPage, /canAdd=\{false\} canEdit=\{false\}/);
});
test("retired manual advance mutation endpoints return Gone",async()=>{
  for(const source of [addAdvanceRoute,bulkUploadRoute,reassignAdvanceRoute,deductAdvancesRoute]) {
    const handler=new Function(source.replace('export async function POST','return async function POST'))();
    const response=await handler();
    assert.equal(response.status,410);
    assert.match((await response.json()).error,/Manual advances are retired/);
  }
});
