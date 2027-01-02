import {assignedBonuses,evaluateAssignment,bonusLine,istToday,nextMonth} from './da-bonus-live';
import { biometricAttendanceStation } from "./linked-station-attendance";
import { workedIdCrossPay, type WorkedIdCrossPaySegment } from "./worked-id-cross-pay";
import { hasWorkedIdFixedSalary, workedIdDeliveryRoles } from "./worked-id-review";
import { indexPayoutNilMaps } from "@/lib/workforce-payout-nil-map";
import { cpsShipmentCount } from "@/lib/ops-pulse/cps";
import { applyCountInclusions } from "@/lib/payout-count-inclusion";
import { driverAbsentDayBreakdown } from "@/lib/adhoc-driver";
import { workedIdAbsenceDays, workedIdAbsenceReason, workedIdAbsentBreakdown } from './worked-id-absence';
import { applyWorkforcePaidAdvances } from "@/lib/workforce-paid-advances";
import "server-only";
import { conversionMetricSources, resolveConversionRate, type ConversionRateRule } from "@/lib/conversion-rate-rules";
import { deliveryPayoutStations, baseOnlyAdhocLine, paidAdhocEffect, paidAdhocDays, paidAdhocDayBreakdown, type AdhocPaidDayTreatment } from "@/lib/adhoc-paid-days";
import { adhocPaidDayKey } from "@/lib/adhoc-da-identity";
import { loadRouteDistanceContext } from "@/lib/workforce-route-distance-data";
import { isKilometreField, kilometreRate, routeFuelForDay, type RouteDistanceContext } from "@/lib/workforce-route-distance";



import type { WorkforcePayoutRow } from "@/components/workforce-payout-table";

import type { AuthorizationContext } from "@/lib/authorization";
import { chunkedValues, mapWithConcurrency } from "@/lib/bounded-concurrency";
import { loadPostgrestInFilterBatches } from "@/lib/postgrest-in-filter-batching";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { calculateAutomaticDeductionLines, type AutomaticDeductionHead, type DeductionWorkerContext } from "@/lib/workforce-deductions";
import { allocationActiveOn, cumulativeDirectPayUnitsBefore, directPayAttendanceBasis, directPayAttendanceUnit, directPayForDay, preferredDirectPayAttendance, type DirectPayComponent } from "@/lib/direct-workforce-pay";
import { directPaymentProfileIsVisible } from "@/lib/direct-payment-profile-visibility";
import { todayKolkata } from "@/lib/ops-pulse/cod";
import { readAllRows } from "@/lib/supabase-pagination";
import { workforcePaymentMonthStart, workforcePaymentPolicyForDate, type WorkforcePaymentPolicy } from "@/lib/workforce-payment-policy";
import {
  shipmentAttendanceRecord,
  shipmentAttendanceReview,
  workforceAttendanceCaptureSettingForDate,
  type WorkforceAttendanceCaptureSetting
} from "@/lib/workforce-attendance-capture";
import {
  attendanceCaptureLabel,
  summarizePaymentMethodAmounts,
  summarizePayoutBreakdownLines,
  summarizeWorkDays
} from "@/lib/workforce-payout-summary";
import { normalizePaymentFieldCode, paymentComponentOrderMap, sortByPaymentFieldOrder } from "@/lib/payment-field-order";
import { paymentAllocationHistoryRates, sortPaymentAllocationHistory, type PaymentAllocationHistoryEntry } from "@/lib/payment-allocation-history";
import { consolidateProviderPayoutSegments, type ProviderPayoutSegment } from "@/lib/provider-payout-consolidation";
import {
  providerAttendanceLocationKey,
  providerAttendanceOwnerOn,
  providerAttendanceRecordForStation,
  providerAttendanceSetupSignature,
  providerAttendanceWorkerDateKey,
  type ProviderAttendanceOwnershipMapping
} from "@/lib/provider-attendance-ownership";
import { parseProductionThresholdSnapshot } from "@/lib/production-threshold-snapshot";
import { allocateCombinedProductionThresholds } from "@/lib/workforce-production-threshold";
import {
  workforceAdditionalPaymentLines,
  workforceAdditionalPaymentTotal,
  type WorkforceAdditionalPaymentField,
  type WorkforceAdditionalPaymentValue
} from "@/lib/workforce-additional-payment-overlay";
import {
  resolveWorkforcePayoutDeductionContext,
  workforcePayoutDeductionLines,
  workforcePayoutDeductionTotal,
  type WorkforcePayoutDeductionValue
} from "@/lib/workforce-deduction-overlay";
import {
  applyWorkforceLossRecoveries,
  isMissingLossRecoveryFunction,
  workforceLossRecoveryMonth,
  type WorkforceLossRecoveryLine
} from "@/lib/workforce-loss-recovery";
import {
  buildWorkforcePayoutInputMaps,
  aggregateAttendanceIssueAffectsPayoutPeriod,
  findWorkforcePayoutAttendancePeriod,
  resolveWorkforceCustomProductionUnits,
  resolveWorkforcePaymentFieldRate
} from "@/lib/workforce-payout-input-calculation";
import { clampAggregateWorkDaysQuantity } from "@/lib/workforce-attendance-adhoc-capacity";
import { groupPayoutItemsBySubjectLocation, payoutSubjectLocationKey } from "@/lib/workforce-payout-location-groups";
import {
  mappingsForAuthorizedWorkforce,
  normalizePayoutIdentity,
  resolveShipmentPayoutMapping,
  shipmentIdentityKey,
  workforcePayoutDropxStatus,
  type WorkforcePayoutMappingIdentity
} from "@/lib/workforce-payout-population";
import {
  calculateWorkforceIncentives,
  type WorkforceIncentivePlan
} from "@/lib/workforce-incentive-calculation";


const today = todayKolkata;
const EMPTY_SCOPE = "00000000-0000-0000-0000-000000000000";
const metricValue = (row: any, source: string) => source === "amazon_delivery" ? Number(row.amazon_delivery ?? 0)
  : source === "swa_delivery" ? Number(row.swa_delivery ?? 0)
  : source === "total_delivery" ? Number(row.total_delivery ?? (Number(row.amazon_delivery ?? 0) + Number(row.swa_delivery ?? 0)))
  : source === "customer_return" ? Number(row.c_return ?? 0)
  : source === "seller_pickup" ? Number(row.mfn ?? 0)
  : source === "seller_return" ? Number(row.mfn_return ?? 0)
  : 0;
const productionLabel = (code: string, fallback: string) => code === "DELIVERY" ? "Delivery"
  : code === "CRETURN" ? "C-return"
  : code === "SELLER_PICKUP" ? "MFN"
  : code === "SLLLER_RETURN" ? "MFN return"
  : fallback;

function orderPayoutLines<T extends { code: string; sortOrder?: number }>(lines: T[], order: Map<string, number>) {
  return sortByPaymentFieldOrder(lines, order, (line) => normalizePaymentFieldCode(line.code));
}

function workforceDesignationCode(worker: any) {
  const related = Array.isArray(worker?.designations) ? worker.designations[0] : worker?.designations;
  const code = String(related?.code ?? "").trim();
  const stored = String(worker?.designation ?? "").trim();
  return code || (/^[A-Za-z0-9_]{1,20}$/.test(stored) ? stored : "");
}

function workforceDesignation(worker: any) {
  const related = Array.isArray(worker?.designations) ? worker.designations[0] : worker?.designations;
  const code = String(related?.code ?? "").trim();
  const name = String(related?.name ?? worker?.designation ?? "").trim();
  if (code && name && code.toLowerCase() !== name.toLowerCase()) return `${code} - ${name}`;
  return name || code;
}

export type WorkforcePayoutLoadScope = {
  workforceIds?: readonly string[];
  /** Ops loss recoveries (Team Ops → Losses) due in this month. Off when measuring salary capacity for a new plan. */
  includeLossRecoveries?: boolean;
  /** Read-only ID insights: retain per-mapping costs before worker consolidation/adjustments. */
  providerCostSegmentsOnly?: boolean;
  /** Only honored for read-only provider cost segments; never changes payroll eligibility. */
  providerDailyCostBasis?: "delivery_days";
  /** Read-only shipment evidence for the Worked ID review. */
  includeReviewShipments?: boolean;
  /** Extra evidence only on the interactive monthly worksheet. */
  includeReadiness?: boolean;
};

export async function loadWorkforcePayoutRows(
  companyId: string,
  authorization: AuthorizationContext,
  fromDate: string,
  toDate: string,
  scope: WorkforcePayoutLoadScope = {}
): Promise<{rows:WorkforcePayoutRow[];error:string|null}> {
  if (!supabaseAdmin) return { rows: [] as WorkforcePayoutRow[], error: "Database connection is not configured." };
  // Calculate shared advance allocations across every station before filtering visibility.
  if (!authorization.hasAllLocationAccess && workforceLossRecoveryMonth(fromDate, toDate) && !scope.providerCostSegmentsOnly) {
    const result = await loadWorkforcePayoutRows(companyId, { ...authorization, hasAllLocationAccess: true }, fromDate, toDate, scope);
    const visible = new Set(authorization.locationScopeIds);
    return { ...result, rows: result.rows.filter(row => row.locationId && visible.has(row.locationId)) };
  }
  const admin = supabaseAdmin;
  const inclusionsResult = await readAllRows(admin.from("workforce_payout_count_inclusions")
    .select("workforce_id,station_id,work_date,field_code,rate,source_key,included_units")
    .eq("company_id", companyId).gte("work_date", fromDate).lte("work_date", toDate).order("id"));
  if (inclusionsResult.error && !["42P01", "PGRST205"].includes(inclusionsResult.error.code ?? "")) return { rows: [], error: inclusionsResult.error.message };
  const conversionRulesResult = await readAllRows(admin.from("payment_conversion_rate_rules")
    .select("id,company_id,payment_method_id,payment_field_id,provider_id,location_model_id,station_id,numerator_source,denominator_source,effective_from,effective_to,tiers")
    .eq("company_id", companyId).lte("effective_from", toDate).gte("effective_to", workforcePaymentMonthStart(fromDate)).order("id"));
  // Rolling deployment: only a genuinely absent new table means no rules yet.
  if (conversionRulesResult.error && !["42P01", "PGRST205"].includes(conversionRulesResult.error.code ?? "")) {
    return { rows: [], error: conversionRulesResult.error.message };
  }
  const conversionRules = (conversionRulesResult.data ?? []) as ConversionRateRule[];
  const conversionColumns = [...new Set(conversionRules.flatMap(rule => [...conversionMetricSources(rule.numerator_source), ...conversionMetricSources(rule.denominator_source)]))];
  if (conversionColumns.some(column => !/^[a-z][a-z0-9_]*$/.test(column))) return { rows: [], error: "Invalid conversion input configuration." };
  const conversionSelect = conversionColumns.length ? `,${conversionColumns.join(",")}` : "";
  const scopeEnabled = scope.workforceIds !== undefined;
  const scopedWorkforceIds = [...new Set((scope.workforceIds ?? []).map(String).map((id) => id.trim()).filter(Boolean))];
  if (scopeEnabled && !scopedWorkforceIds.length) return { rows: [] as WorkforcePayoutRow[], error: null as string | null };
  const scopedWorkersResult = scopeEnabled
    ? await supabaseAdmin
      .from("workforce")
      .select("id,source_profile_id")
      .eq("company_id", companyId)
      .in("id", scopedWorkforceIds)
    : { data: [], error: null };
  if (scopedWorkersResult.error) return { rows: [] as WorkforcePayoutRow[], error: scopedWorkersResult.error.message };
  const scopedIdentityIds = new Set([
    ...scopedWorkforceIds,
    ...(scopedWorkersResult.data ?? []).flatMap((worker: any) => [worker.id, worker.source_profile_id]).filter(Boolean).map(String)
  ]);
  let locationsQuery = supabaseAdmin.from("stations").select("id, station_code, station_name, location_model_id, provider_id").eq("company_id", companyId)
    .eq("is_active", true).or("hide_from_location_list.is.null,hide_from_location_list.eq.false");
  if (!authorization.hasAllLocationAccess) locationsQuery = locationsQuery.in("id", authorization.locationScopeIds.length ? authorization.locationScopeIds : [EMPTY_SCOPE]);
  const [locationsResult, allLocationsResult, mappingsResult, directAllocationsResult, allocationResult, deductionHeadsResult, paymentPolicyResult, attendanceCaptureResult, incentivePlansResult] = await Promise.all([
    locationsQuery,
    readAllRows(supabaseAdmin.from("stations").select("id, station_code, station_name, location_model_id, provider_id").eq("company_id", companyId)),
    readAllRows(supabaseAdmin.from("field_executive_provider_mappings").select("id, provider_member_id, station_id, provider_id, workforce_id, contractor_id, employee_id, field_executive_id, payment_method_id, payment_values, production_threshold_config, effective_from, effective_to, status, reason, providers(name,code), payment_methods(name,production_threshold_config)").eq("company_id", companyId).in("status", ["active", "closed"]).order("effective_from").order("id")),
    readAllRows(supabaseAdmin.from("workforce_payment_allocations").select("id, workforce_id, station_id, payment_method_id, payment_values, payment_components, effective_from, effective_to, status, change_reason, payment_methods:payment_methods!workforce_payment_allocations_method_company_fk(name)").eq("company_id", companyId).in("status", ["active", "closed"]).order("effective_from").order("id")),
    supabaseAdmin.from("payment_field_provider_metrics").select("payment_field_id, provider_id, provider_model_id, provider_production_metrics(source_key), payment_fields(code, label, field_type)").eq("company_id", companyId),
    supabaseAdmin.from("workforce_deduction_heads").select("id, code, name, calculation_type, default_value, percentage_without_pan, workforce_category_codes, applies_to_all, is_system, is_active").eq("company_id", companyId).eq("is_active", true).order("code").order("id"),
    supabaseAdmin.from("workforce_payment_settings").select("id,calculation_method,paid_off_days,work_units_per_paid_off,cap_at_monthly_amount,effective_from").eq("company_id", companyId).lte("effective_from", toDate).order("effective_from"),
    supabaseAdmin.from("workforce_attendance_capture_settings").select("id,capture_method,minimum_daily_deliveries,review_below_deliveries,effective_from").eq("company_id", companyId).lte("effective_from", toDate).order("effective_from"),
    readAllRows(supabaseAdmin.from("workforce_incentive_campaigns")
      .select("id,company_id,code,name,provider_id,location_model_id,station_id,designation_id,incentive_type,cycle_type,metric,calculation_type,threshold_value,rate_value,flat_amount,maximum_amount,minimum_activity,reporting_time,minimum_present_days,allowed_late_days,attendance_required,reporting_time_required,attendance_threshold_type,maximum_absent_days,attendance_reward_type,tiers,effective_from,effective_to,status,approved_at")
      .eq("company_id", companyId).neq("status", "draft").lte("effective_from", toDate).gte("effective_to", fromDate).order("effective_from").order("id"))
  ]);
  const error = locationsResult.error?.message || allLocationsResult.error?.message || mappingsResult.error?.message || directAllocationsResult.error?.message || allocationResult.error?.message || deductionHeadsResult.error?.message || paymentPolicyResult.error?.message || attendanceCaptureResult.error?.message || incentivePlansResult.error?.message;
  if (error) return { rows: [] as WorkforcePayoutRow[], error };
  const locations = locationsResult.data ?? [];
  const allLocations = allLocationsResult.data ?? [];
  const allowed = new Set(locations.map((row) => row.id));
  const allMappings = mappingsResult.data ?? [];
  const mappingBelongsToScope = (mapping: any) => [
    mapping.workforce_id,
    mapping.contractor_id,
    mapping.employee_id,
    mapping.field_executive_id
  ].some((identity) => identity && scopedIdentityIds.has(String(identity)));
  const paidDaysResult = await readAllRows(admin.from("payment_requests")
    .select("location_id,adhoc_client,adhoc_provider_employee_id,adhoc_work_date,status,adhoc_payout_policy,request_no,delivery_payout_station_ids,delivery_identity_confirmed,delivery_provider_employee_id,delivery_work_date,delivery_performer_workforce_id,delivery_performer_mode,adhoc_payout_effect,adhoc_finance_payout_effect")
    .eq("company_id", companyId)
    .or("and(source_system.eq.OPS_ADHOC_DA,adhoc_payout_policy.in.(work_day,retain_pay)),delivery_identity_confirmed.eq.true")
    .in("status", ["processed", "paid"])
    .or(`and(adhoc_work_date.gte.${workforcePaymentMonthStart(fromDate)},adhoc_work_date.lte.${toDate}),and(delivery_work_date.gte.${workforcePaymentMonthStart(fromDate)},delivery_work_date.lte.${toDate})`));
  if (paidDaysResult.error) return { rows: [] as WorkforcePayoutRow[], error: "Unable to verify paid ad hoc work. Retry before calculating payouts." };
  const paidRequestStatus = new Map((paidDaysResult.data ?? []).map(request => [request.request_no, request.status]));
  const [absenceResult, reviewAbsenceResult] = await Promise.all([readAllRows(admin.from("payment_adhoc_driver_absences")
    .select("workforce_id,work_date,request_no").eq("company_id", companyId).eq("active", true)
    .gte("work_date", workforcePaymentMonthStart(fromDate)).lte("work_date", toDate)),
    readAllRows(admin.from('workforce_worked_id_absent_days').select('workforce_id,work_date').eq('company_id',companyId)
      .gte('work_date',workforcePaymentMonthStart(fromDate)).lte('work_date',toDate).order('workforce_id').order('work_date'))]);
  if (absenceResult.error) return { rows: [], error: "Unable to verify replacement-driver absences. Retry before calculating payouts." };
  if (reviewAbsenceResult.error) return { rows: [], error: 'Unable to verify reviewed absences. Retry before calculating payouts.' };
  const absentDays = new Map((absenceResult.data ?? []).map(a => [`${a.workforce_id}|${a.work_date}`, a.request_no]));
  for (const [key, reason] of workedIdAbsenceDays(reviewAbsenceResult.data || [])) absentDays.set(key, reason);
  const absentDay = (workerId: string, date: string) => absentDays.get(`${workerId}|${date}`);
  const absentBreakdown = (date:string, reason:string) => reason===workedIdAbsenceReason ? workedIdAbsentBreakdown(date) : driverAbsentDayBreakdown(date,reason);
  let paidDays: ReturnType<typeof paidAdhocDays>;
  try { paidDays = paidAdhocDays(paidDaysResult.data ?? []); }
  catch (error) { return { rows: [] as WorkforcePayoutRow[], error: error instanceof Error ? error.message : "Unable to verify ad hoc payout treatment." }; }
  const paidDayForMapping = (mapping: any, date: string) => {
    const provider = Array.isArray(mapping.providers) ? mapping.providers[0] : mapping.providers;
    return paidDays.get(adhocPaidDayKey(String(mapping.station_id), `${provider?.code ?? ""} ${provider?.name ?? ""}`, String(mapping.provider_member_id ?? ""), date));
  };
  const paidWorkforceDays = new Map<string, AdhocPaidDayTreatment>();
  const paidWorkerDay = (workerId: string, stationId: string, date: string) => paidWorkforceDays.get(`${workerId}|${stationId}|${date}`);
  const primaryScopedMappings = scopeEnabled ? allMappings.filter(mappingBelongsToScope) : allMappings;
  const scopedMappingIds = new Set(primaryScopedMappings.map((mapping: any) => String(mapping.id)));
  const scopedProviderKeys = new Set(primaryScopedMappings.flatMap((mapping: any) => {
    const providerMemberId = normalizePayoutIdentity(mapping.provider_member_id);
    return providerMemberId ? [`${String(mapping.station_id)}|${providerMemberId}`] : [];
  }));
  // Keep competing mappings for the same station/provider identity so a
  // selected-only recalculation still detects ambiguous ownership correctly.
  const authorizedMappings = allMappings.filter((row: any) => allowed.has(row.station_id)
    && (!scopeEnabled
      || scopedMappingIds.has(String(row.id))
      || scopedProviderKeys.has(`${String(row.station_id)}|${normalizePayoutIdentity(row.provider_member_id)}`)));
  const mappings = authorizedMappings.filter((row: any) => row.payment_method_id && String(row.effective_from) <= toDate && (!row.effective_to || String(row.effective_to) >= fromDate));
  let allDirectAllocations = (directAllocationsResult.data ?? []).filter((row: any) => allowed.has(row.station_id)
    && (!scopeEnabled || scopedIdentityIds.has(String(row.workforce_id))));
  let directAllocations = allDirectAllocations.filter((row: any) => String(row.effective_from) <= toDate && (!row.effective_to || String(row.effective_to) >= fromDate));
  const scopedStationIds = scopeEnabled
    ? new Set([...authorizedMappings, ...allDirectAllocations].map((row: any) => String(row.station_id)).filter(Boolean))
    : null;
  const authorizedStationCodes = [...new Set(locations
    .filter((row) => !scopedStationIds || scopedStationIds.has(String(row.id)))
    .map((row) => String(row.station_code ?? "").trim())
    .filter(Boolean))];
  const directWorkforceIds = Array.from(new Set(directAllocations.map((row: any) => row.workforce_id).filter(Boolean)));
  const sourceIds = Array.from(new Set([...authorizedMappings.flatMap((row: any) => [row.workforce_id, row.contractor_id, row.employee_id, row.field_executive_id]), ...directWorkforceIds].filter(Boolean)));
  const contractorIds = Array.from(new Set(mappings.map((row: any) => row.contractor_id).filter(Boolean)));
  const employeeIds = Array.from(new Set(mappings.map((row: any) => row.employee_id).filter(Boolean)));
  const fieldExecutiveIds = Array.from(new Set(mappings.map((row: any) => row.field_executive_id).filter(Boolean)));
  const workforceIds = Array.from(new Set([...mappings.map((row: any) => row.workforce_id), ...directWorkforceIds].filter(Boolean)));
  const paymentMethodIds = Array.from(new Set([
    ...(scopeEnabled ? authorizedMappings : allMappings),
    ...allDirectAllocations
  ].map((row: any) => row.payment_method_id).filter(Boolean)));
  const [nilMapsResult, workforceBySourceResult, workforceByIdResult, metricsResult, modelsResult, contractorsResult, employeesResult, fieldExecutivesResult, panAadhaarResult, methodComponentsResult] = await Promise.all([
    allowed.size ? readAllRows(admin.from("provider_member_nil_maps")
      .select("provider_id,station_id,provider_member_id,effective_from,effective_to")
      .eq("company_id", companyId).in("station_id", [...allowed])
      .lte("effective_from", toDate).or(`effective_to.is.null,effective_to.gte.${fromDate}`)) : Promise.resolve({ data: [], error: null }),
    loadPostgrestInFilterBatches({
      values: sourceIds,
      loadBatch: (sourceIdChunk) => admin.from("workforce").select("id, source_profile_id, source_profile_type, dropx_id, full_name, designation, designation_id, date_of_join, last_working_date, pan_number, onboarding_status, lifecycle_status, is_active, deleted_at, designations(code,name)").eq("company_id", companyId).in("source_profile_id", sourceIdChunk)
    }),
    loadPostgrestInFilterBatches({
      values: sourceIds,
      loadBatch: (sourceIdChunk) => admin.from("workforce").select("id, source_profile_id, source_profile_type, dropx_id, full_name, designation, designation_id, date_of_join, last_working_date, pan_number, onboarding_status, lifecycle_status, is_active, deleted_at, designations(code,name)").eq("company_id", companyId).in("id", sourceIdChunk)
    }),
    authorizedStationCodes.length ? readAllRows(supabaseAdmin.from("workforce_payout_shipment_facts").select("id, provider_employee_id, provider_employee_name, work_date, station_code, client, total_activity, amazon_delivery, swa_delivery, total_delivery, c_return, mfn, mfn_return, delivery_assigned_count" + conversionSelect).eq("company_id", companyId).in("station_code", authorizedStationCodes).gte("work_date", workforcePaymentMonthStart(fromDate)).lte("work_date", toDate).order("work_date").order("station_code").order("provider_employee_id")) : Promise.resolve({ data: [], error: null }),
    supabaseAdmin.from("location_models").select("id, code, name").eq("company_id", companyId),
    loadPostgrestInFilterBatches({
      values: contractorIds,
      loadBatch: (contractorIdChunk) => admin.from("contractors").select("id, pan_number").eq("company_id", companyId).in("id", contractorIdChunk)
    }),
    loadPostgrestInFilterBatches({
      values: employeeIds,
      loadBatch: (employeeIdChunk) => admin.from("employees").select("id, pan_number").eq("company_id", companyId).in("id", employeeIdChunk)
    }),
    loadPostgrestInFilterBatches({
      values: fieldExecutiveIds,
      loadBatch: (fieldExecutiveIdChunk) => admin.from("workforce").select("id, pan_number").eq("company_id", companyId).in("id", fieldExecutiveIdChunk)
    }),
    loadPostgrestInFilterBatches({
      values: workforceIds,
      loadBatch: (workforceIdChunk) => admin.from("workforce_payout_linked_pan_aadhaar").select("account_id").eq("company_id", companyId).in("account_id", workforceIdChunk)
    }),
    paymentMethodIds.length ? readAllRows(supabaseAdmin.from("payment_method_components").select("payment_method_id,payment_field_id,component_code,component_type,label,pay_schedule,sort_order,payment_fields(id,code,label,pay_schedule,field_type,calculation_type,calculation_source,is_custom_production)").eq("company_id", companyId).eq("is_active", true).in("payment_method_id", paymentMethodIds).order("payment_method_id").order("sort_order").order("id")) : Promise.resolve({ data: [], error: null })
  ]);
  if (workforceBySourceResult.error || workforceByIdResult.error || metricsResult.error || modelsResult.error || contractorsResult.error || employeesResult.error || fieldExecutivesResult.error || panAadhaarResult.error || methodComponentsResult.error) return { rows: [] as WorkforcePayoutRow[], error: workforceBySourceResult.error?.message || workforceByIdResult.error?.message || metricsResult.error?.message || modelsResult.error?.message || contractorsResult.error?.message || employeesResult.error?.message || fieldExecutivesResult.error?.message || panAadhaarResult.error?.message || methodComponentsResult.error?.message || "Unable to load payout data." };
  if (nilMapsResult.error) return { rows: [] as WorkforcePayoutRow[], error: "Unable to load Nill Map status. Please retry." };
  const isNilMappedActivity = indexPayoutNilMaps(nilMapsResult.data ?? []);
  const workerBySource = new Map<string, any>();
  [...(workforceBySourceResult.data ?? []), ...(workforceByIdResult.data ?? [])].forEach((row: any) => {
    if (row.id) workerBySource.set(row.id, row);
    if (row.source_profile_id) workerBySource.set(row.source_profile_id, row);
  });
  // Direct allocations are profile-driven, so a truly Inactive profile must
  // not create a payout row or influence attendance/overlap validation. Keep
  // provider mappings independent: their stored Provider ID remains valid
  // payout evidence even when the linked profile is no longer active.
  for (const payment of paidDaysResult.data ?? []) {
    const paymentDate = String(payment.delivery_work_date ?? payment.adhoc_work_date ?? "");
    const effect = paidAdhocEffect(payment);
    const directTreatment = payment.delivery_identity_confirmed && payment.delivery_performer_workforce_id && effect
      ? { requestNo: String(payment.request_no), effect, workforceId: String(payment.delivery_performer_workforce_id) }
      : null;
    if (directTreatment && paymentDate) {
      for (const stationId of deliveryPayoutStations(payment)) {
        const key = `${directTreatment.workforceId}|${stationId}|${paymentDate}`;
        if (paidWorkforceDays.get(key)?.effect !== "full_day") paidWorkforceDays.set(key, directTreatment);
      }
      continue;
    }
    const matches = allMappings.filter((mapping: any) => String(mapping.station_id) === payment.location_id
      && String(mapping.effective_from) <= paymentDate && (!mapping.effective_to || String(mapping.effective_to) >= paymentDate)
      && paidDayForMapping(mapping, paymentDate)?.requestNo === payment.request_no);
    const identities = [...new Set(matches.map((mapping: any) => workerBySource.get(mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id)?.id).filter(Boolean))];
    const treatment = matches.length ? paidDayForMapping(matches[0], paymentDate) : null;
    if (identities.length === 1 && treatment) {
      const key = `${identities[0]}|${payment.location_id}|${paymentDate}`;
      if (paidWorkforceDays.get(key)?.effect !== "full_day") paidWorkforceDays.set(key, treatment);
    }
  }
  const directAllocationProfileIsVisible = (allocation: any) => directPaymentProfileIsVisible(
    workerBySource.get(String(allocation.workforce_id)) ?? {},
    "workforce"
  );
  allDirectAllocations = allDirectAllocations.filter(directAllocationProfileIsVisible);
  directAllocations = directAllocations.filter(directAllocationProfileIsVisible);
  const visibleDirectWorkforceIds = [...new Set(allDirectAllocations
    .map((allocation: any) => String(allocation.workforce_id ?? ""))
    .filter(Boolean))];
  const canonicalWorkers = Array.from(new Map([
    ...visibleDirectWorkforceIds,
    ...mappings.map((mapping: any) => workerBySource.get(mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id)?.id)
  ].filter(Boolean).map((id) => [id, workerBySource.get(id)])).values()).filter(Boolean);
  const thresholdHistoryStart = workforcePaymentMonthStart(fromDate);
  const payoutInputWorkforceIds = [...new Set(canonicalWorkers.map((worker: any) => String(worker.id)).filter(Boolean))];
  const payoutInputResults = await (async () => {
    const attendance: any[] = [];
    const attendancePeriods: any[] = [];
    const paymentFields: any[] = [];
    const production: any[] = [];
    const chunkResults = await mapWithConcurrency(chunkedValues(payoutInputWorkforceIds, 100), 3, async (workforceChunk) => {
      const [attendanceResult, attendancePeriodsResult, paymentFieldResult, productionResult] = await Promise.all([
        readAllRows(admin.from("workforce_reviewed_attendance_overrides")
          .select("id,workforce_id,station_id,work_date,attendance_status,work_minutes")
          .eq("company_id", companyId)
          .in("workforce_id", workforceChunk)
          .gte("work_date", thresholdHistoryStart)
          .lte("work_date", toDate)
          .order("work_date")
          .order("id")),
        readAllRows(admin.from("workforce_reviewed_attendance_values")
          .select("id,workforce_id,station_id,attendance_basis,effective_from,effective_to,quantity")
          .eq("company_id", companyId)
          .in("workforce_id", workforceChunk)
          .lte("effective_from", toDate)
          .gte("effective_to", thresholdHistoryStart)
          .order("effective_from")
          .order("id")),
        readAllRows(admin.from("workforce_payment_field_overrides")
          .select("id,workforce_id,station_id,payment_field_id,field_code_snapshot,effective_from,effective_to,input_value")
          .eq("company_id", companyId)
          .in("workforce_id", workforceChunk)
          .lte("effective_from", toDate)
          .gte("effective_to", thresholdHistoryStart)
          .order("effective_from")
          .order("id")),
        readAllRows(admin.from("workforce_payout_production_facts")
          .select("id,workforce_id,station_id,payment_field_id,field_code_snapshot,work_date,units")
          .eq("company_id", companyId)
          .in("workforce_id", workforceChunk)
          .gte("work_date", thresholdHistoryStart)
          .lte("work_date", toDate)
          .order("work_date")
          .order("id"))
      ]);
      const error = attendanceResult.error?.message || attendancePeriodsResult.error?.message || paymentFieldResult.error?.message || productionResult.error?.message;
      return {
        attendance: attendanceResult.data ?? [],
        attendancePeriods: attendancePeriodsResult.data ?? [],
        paymentFields: paymentFieldResult.data ?? [],
        production: productionResult.data ?? [],
        error
      };
    });
    for (const chunk of chunkResults) {
      if (chunk.error) return { attendance, attendancePeriods, paymentFields, production, error: chunk.error };
      attendance.push(...chunk.attendance);
      attendancePeriods.push(...chunk.attendancePeriods);
      paymentFields.push(...chunk.paymentFields);
      production.push(...chunk.production);
    }
    return { attendance, attendancePeriods, paymentFields, production, error: null as string | null };
  })();
  const attendanceOverridesResult = { data: payoutInputResults.attendance, error: payoutInputResults.error ? { message: payoutInputResults.error } : null };
  const paymentFieldOverridesResult = { data: payoutInputResults.paymentFields, error: payoutInputResults.error ? { message: payoutInputResults.error } : null };
  const uploadedProductionInputsResult = { data: payoutInputResults.production, error: payoutInputResults.error ? { message: payoutInputResults.error } : null };
  const payoutInputError = attendanceOverridesResult.error?.message
    || paymentFieldOverridesResult.error?.message
    || uploadedProductionInputsResult.error?.message;
  if (payoutInputError) return { rows: [] as WorkforcePayoutRow[], error: payoutInputError };
  let routeContext: RouteDistanceContext = {enabledFrom:null,rows:[],manual:[],rateOverrides:[]};
  if (mappings.some((mapping:any)=>kilometreRate(mapping)!==null)) {
    try { routeContext = await loadRouteDistanceContext(admin,companyId,payoutInputWorkforceIds,thresholdHistoryStart,toDate); }
    catch(error) { return {rows:[] as WorkforcePayoutRow[],error:error instanceof Error?error.message:"Route distance is unavailable."}; }
  }
  const payoutInputMaps = buildWorkforcePayoutInputMaps({
    attendanceOverrides: attendanceOverridesResult.data ?? [],
    attendancePeriods: payoutInputResults.attendancePeriods,
    paymentFieldOverrides: paymentFieldOverridesResult.data ?? [],
    productionInputs: uploadedProductionInputsResult.data ?? []
  });
  const thresholdMappings = mappingsForAuthorizedWorkforce(allMappings, canonicalWorkers)
    .filter((mapping: any) => mapping.payment_method_id
      && String(mapping.effective_from) <= toDate
      && (!mapping.effective_to || String(mapping.effective_to) >= thresholdHistoryStart));
  const allStationCodeById = new Map(allLocations.map((location: any) => [String(location.id), String(location.station_code ?? "").trim().toUpperCase()]));
  const hiddenThresholdStationCodes = [...new Set(thresholdMappings
    .filter((mapping: any) => !allowed.has(mapping.station_id))
    .map((mapping: any) => allStationCodeById.get(String(mapping.station_id)) ?? "")
    .filter(Boolean))];
  const hiddenThresholdMetricsResult = hiddenThresholdStationCodes.length
    ? await readAllRows(supabaseAdmin.from("workforce_payout_shipment_facts")
      .select("provider_employee_id, provider_employee_name, work_date, station_code, client, total_activity, amazon_delivery, swa_delivery, total_delivery, c_return, mfn, mfn_return" + conversionSelect)
      .eq("company_id", companyId)
      .in("station_code", hiddenThresholdStationCodes)
      .gte("work_date", thresholdHistoryStart)
      .lte("work_date", toDate)
      .order("work_date")
      .order("station_code")
      .order("provider_employee_id"))
    : { data: [], error: null };
  if (hiddenThresholdMetricsResult.error) return { rows: [] as WorkforcePayoutRow[], error: hiddenThresholdMetricsResult.error.message };
  const thresholdMetricRows = [...(metricsResult.data ?? []), ...(hiddenThresholdMetricsResult.data ?? [])];
  const attendanceIdentityGroups = [
    { column: "workforce_id", ids: canonicalWorkers.map((worker: any) => worker.id) },
    { column: "employee_id", ids: canonicalWorkers.filter((worker: any) => worker.source_profile_type === "employee").map((worker: any) => worker.source_profile_id) },
    { column: "contractor_id", ids: canonicalWorkers.filter((worker: any) => worker.source_profile_type === "contractor").map((worker: any) => worker.source_profile_id) },
    { column: "field_executive_id", ids: canonicalWorkers.filter((worker: any) => worker.source_profile_type === "field_executive").map((worker: any) => worker.source_profile_id) }
  ].map((group) => ({ ...group, ids: Array.from(new Set(group.ids.filter(Boolean))) }));
  const [stationCheck,attendanceResult] = await Promise.all([
    admin.rpc("worked_id_station_checks", {
      p_company:companyId,p_from:fromDate,p_to:toDate,p_stations:[...allowed]
    }),
    attendanceIdentityGroups.some((group) => group.ids.length) ? (async () => {
    const jobs = attendanceIdentityGroups.flatMap((group) => chunkedValues(group.ids, 100)
      .map((ids) => ({ column: group.column, ids })));
    const results = await mapWithConcurrency(jobs, 4, async (job) => readAllRows(admin.from("workforce_payout_attendance_facts")
          .select("id,workforce_id,employee_id,contractor_id,field_executive_id,location_id,station_code,punch_date,status,in_time,out_time,work_minutes,punch_in_location_id,punch_count,work_mode,in_source,manual_in_request_id,manual_out_request_id")
          .eq("company_id", companyId)
          .in(job.column, job.ids)
          .gte("punch_date", workforcePaymentMonthStart(fromDate))
          .lte("punch_date", toDate)
          .order("punch_date")
          .order("id")));
    const error = results.find((result) => result.error)?.error ?? null;
    if (error) return { data: null, error };
    const rows: any[] = [];
    for (const result of results) {
      rows.push(...(result.data ?? []));
    }
    return { data: [...new Map(rows.map((row) => [row.id, row])).values()], error: null };
  })() : { data: [], error: null }
  ]);
  if (stationCheck.error || !Array.isArray(stationCheck.data))
    return {rows: [] as WorkforcePayoutRow[],error:"Unable to verify cross-station attendance. Retry before calculating payouts."};
  const stationReviewDays = new Set(stationCheck.data.filter((r:any)=>r.pending !== false).map((r:any) => providerAttendanceLocationKey(r.worker,r.station_id,r.day)));
  const needsStationReview = (worker:string,station:string,date:string) =>
    stationReviewDays.has(providerAttendanceLocationKey(worker,station,date)) &&
    !absentDay(worker,date) && !paidWorkerDay(worker,station,date);
  if (attendanceResult.error) return { rows: [] as WorkforcePayoutRow[], error: attendanceResult.error.message };
  const componentsByMethod = new Map<string, DirectPayComponent[]>();
  for (const row of methodComponentsResult.data ?? []) {
    const field: any = Array.isArray(row.payment_fields) ? row.payment_fields[0] : row.payment_fields;
    const component: DirectPayComponent = {
      payment_field_id: String(field?.id ?? row.payment_field_id ?? "") || null,
      component_code: String(row.component_code ?? ""),
      component_type: String(field?.field_type ?? row.component_type ?? ""),
      label: String(field?.label ?? row.label ?? row.component_code ?? ""),
      pay_schedule: String(field?.pay_schedule ?? row.pay_schedule ?? "") || null,
      calculation_type: String(field?.calculation_type ?? "") || null,
      calculation_source: String(field?.calculation_source ?? "") || null,
      is_custom_production: field?.is_custom_production === true,
      sort_order: Number(row.sort_order)
    };
    const methodId = String(row.payment_method_id);
    const existing = componentsByMethod.get(methodId);
    if (existing) existing.push(component);
    else componentsByMethod.set(methodId, [component]);
  }
  const normalizedPaymentValuesBySource = new WeakMap<object, Map<string, unknown>>();
  const normalizedPaymentValues = (configuredValues: Record<string, unknown> | null | undefined) => {
    if (!configuredValues || typeof configuredValues !== "object") return new Map<string, unknown>();
    const cached = normalizedPaymentValuesBySource.get(configuredValues);
    if (cached) return cached;
    const values = new Map<string, unknown>();
    for (const [key, value] of Object.entries(configuredValues)) {
      const code = normalizePaymentFieldCode(key);
      // Object.entries(...).find(...) historically selected the first normalized
      // key. Retain that precedence when legacy snapshots contain aliases.
      if (code && !values.has(code)) values.set(code, value);
    }
    normalizedPaymentValuesBySource.set(configuredValues, values);
    return values;
  };
  const paymentValuesForDate = (
    configuredValues: Record<string, unknown> | null | undefined,
    components: DirectPayComponent[],
    workforceId: string,
    stationId: string,
    date: string
  ) => {
    const values: Record<string, unknown> = { ...(configuredValues ?? {}) };
    const configuredByCode = normalizedPaymentValues(configuredValues);
    for (const component of components) {
      const code = normalizePaymentFieldCode(component.component_code);
      if (!code) continue;
      values[code] = resolveWorkforcePaymentFieldRate(payoutInputMaps, {
        workforceId,
        stationId,
        paymentFieldId: component.payment_field_id,
        fieldCode: code,
        date,
        fallbackRate: configuredByCode.get(code)
      });
    }
    return values;
  };
  const stationIdByCode = new Map(allLocations.map((location: any) => [
    normalizePayoutIdentity(location.station_code),
    String(location.id)
  ]));
  const attendanceByWorkerStationDate = new Map<string, any>();
  const unlocatedAttendanceByWorkerDate = new Map<string, any>();
  const biometricByWorkerStationDate = new Map<string, any>();
  const unlocatedBiometricByWorkerDate = new Map<string, any>();
  // Preserve per-packet production attribution. Only dated fixed/MG delivery
  // attendance should follow the physical biometric site for this review.
  const fixedDeliveryTerms=new Map<string,{effective_from:string;effective_to:string|null}[]>();
  for (const term of [...mappings,...directAllocations] as any[]) {
    const person=workerBySource.get(term.workforce_id||term.contractor_id||term.employee_id||term.field_executive_id);
    if(!person || !workedIdDeliveryRoles.includes(workforceDesignationCode(person)))continue;
    const components=Array.isArray(term.payment_components)?term.payment_components:componentsByMethod.get(term.payment_method_id)||[];
    if(!hasWorkedIdFixedSalary(components,term.payment_values||{}))continue;
    if(!fixedDeliveryTerms.has(person.id))fixedDeliveryTerms.set(person.id,[]);
    fixedDeliveryTerms.get(person.id)!.push(term);
  }
  for (const row of attendanceResult.data ?? []) {
    const sourceId = row.workforce_id || row.employee_id || row.contractor_id || row.field_executive_id;
    const canonicalWorkforceId = workerBySource.get(sourceId)?.id;
    if (!canonicalWorkforceId) continue;
    const fixedDay=fixedDeliveryTerms.get(canonicalWorkforceId)?.some(term=>
      term.effective_from<=row.punch_date&&(!term.effective_to||term.effective_to>=row.punch_date));
    const physical = biometricAttendanceStation(row,!!fixedDay);
    const stationId = String(physical ?? "").trim()
      || stationIdByCode.get(normalizePayoutIdentity(row.station_code))
      || "";
    const target = stationId ? attendanceByWorkerStationDate : unlocatedAttendanceByWorkerDate;
    const biometricTarget = stationId ? biometricByWorkerStationDate : unlocatedBiometricByWorkerDate;
    const key = stationId
      ? providerAttendanceLocationKey(canonicalWorkforceId, stationId, row.punch_date)
      : providerAttendanceWorkerDateKey(canonicalWorkforceId, row.punch_date);
    target.set(key, preferredDirectPayAttendance(target.get(key), row));
    if (row.in_time) biometricTarget.set(key, preferredDirectPayAttendance(biometricTarget.get(key), row));
  }
  const attendanceCaptureHistory = (attendanceCaptureResult.data ?? []) as WorkforceAttendanceCaptureSetting[];
  const stationCodeById = new Map(locations.map((location: any) => [String(location.id), String(location.station_code ?? "").trim().toUpperCase()]));
  const payoutMappingIdentities: WorkforcePayoutMappingIdentity[] = authorizedMappings.map((mapping: any) => {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
    const worker = workerBySource.get(sourceId);
    const provider: any = Array.isArray(mapping.providers) ? mapping.providers[0] : mapping.providers;
    return {
      id: String(mapping.id),
      providerMemberId: String(mapping.provider_member_id ?? ""),
      stationCode: stationCodeById.get(String(mapping.station_id)) ?? "",
      providerIdentity: `${provider?.code ?? ""} ${provider?.name ?? ""}`,
      effectiveFrom: String(mapping.effective_from ?? ""),
      effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null,
      workforceId: String(worker?.id ?? ""),
      paymentMethodId: String(mapping.payment_method_id ?? "")
    };
  });
  const payoutMappingIdentityById = new Map(payoutMappingIdentities.map((mapping) => [mapping.id, mapping]));
  const thresholdPayoutMappingIdentities: WorkforcePayoutMappingIdentity[] = thresholdMappings.map((mapping: any) => {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
    const worker = workerBySource.get(sourceId);
    const provider: any = Array.isArray(mapping.providers) ? mapping.providers[0] : mapping.providers;
    return {
      id: String(mapping.id),
      providerMemberId: String(mapping.provider_member_id ?? ""),
      stationCode: allStationCodeById.get(String(mapping.station_id)) ?? "",
      providerIdentity: `${provider?.code ?? ""} ${provider?.name ?? ""}`,
      effectiveFrom: String(mapping.effective_from ?? ""),
      effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null,
      workforceId: String(worker?.id ?? ""),
      paymentMethodId: String(mapping.payment_method_id ?? "")
    };
  });
  const thresholdPayoutMappingIdentityById = new Map(thresholdPayoutMappingIdentities.map((mapping) => [mapping.id, mapping]));
  const indexMappingsByProviderMember = (identities: WorkforcePayoutMappingIdentity[]) => {
    const index = new Map<string, WorkforcePayoutMappingIdentity[]>();
    for (const identity of identities) {
      const memberId = normalizePayoutIdentity(identity.providerMemberId);
      if (!memberId) continue;
      const existing = index.get(memberId);
      if (existing) existing.push(identity);
      else index.set(memberId, [identity]);
    }
    return index;
  };
  const payoutMappingsByProviderMember = indexMappingsByProviderMember(payoutMappingIdentities);
  const thresholdMappingsByProviderMember = indexMappingsByProviderMember(thresholdPayoutMappingIdentities);
  const resolveIndexedShipment = (
    row: any,
    index: Map<string, WorkforcePayoutMappingIdentity[]>
  ) => resolveShipmentPayoutMapping(
    row,
    index.get(normalizePayoutIdentity(row.provider_employee_id)) ?? []
  );
  const shipmentResolutionByRow = new Map<any, ReturnType<typeof resolveShipmentPayoutMapping>>();
  for (const row of metricsResult.data ?? []) shipmentResolutionByRow.set(row, resolveIndexedShipment(row, payoutMappingsByProviderMember));
  const thresholdShipmentResolutionByRow = new Map<any, ReturnType<typeof resolveShipmentPayoutMapping>>();
  for (const row of thresholdMetricRows) thresholdShipmentResolutionByRow.set(row, resolveIndexedShipment(row, thresholdMappingsByProviderMember));
  const shipmentRowsByMappingId = new Map<string, any[]>();
  const conflictingMappingIdsInPeriod = new Set<string>();
  for (const row of metricsResult.data ?? []) {
    const resolution = shipmentResolutionByRow.get(row);
    if (resolution?.kind === "mapped") {
      for (const match of resolution.matches) {
        if (match.workforceId !== resolution.workforceId) continue;
        const existing = shipmentRowsByMappingId.get(match.id);
        if (existing) existing.push(row);
        else shipmentRowsByMappingId.set(match.id, [row]);
      }
    } else if (resolution?.kind === "conflict") {
      const date = String(row.work_date ?? "");
      if (date < fromDate || date > toDate) continue;
      for (const match of resolution.matches) conflictingMappingIdsInPeriod.add(match.id);
    }
  }
  const thresholdShipmentRowsByMappingId = new Map<string, any[]>();
  for (const row of thresholdMetricRows) {
    const resolution = thresholdShipmentResolutionByRow.get(row);
    if (resolution?.kind !== "mapped") continue;
    for (const match of resolution.matches) {
      if (match.workforceId !== resolution.workforceId) continue;
      const existing = thresholdShipmentRowsByMappingId.get(match.id);
      if (existing) existing.push(row);
      else thresholdShipmentRowsByMappingId.set(match.id, [row]);
    }
  }
  const aggregateShipmentDeliveriesByWorkerStationDate = (
    rows: any[],
    resolutionByRow: Map<any, ReturnType<typeof resolveShipmentPayoutMapping>>,
    reviewCounts?: Map<string, number>
  ) => {
    const totals = new Map<string, number>();
    for (const row of rows) {
      const resolution = resolutionByRow.get(row);
      const stationId = stationIdByCode.get(normalizePayoutIdentity(row.station_code)) ?? "";
      const date = String(row.work_date ?? "");
      if (resolution?.kind !== "mapped" || !resolution.workforceId || !stationId || !date) continue;
      const key = providerAttendanceLocationKey(resolution.workforceId, stationId, date);
      totals.set(key, (totals.get(key) ?? 0) + Math.max(0, Number(row.total_delivery ?? 0) || 0));
      // Count each credited fact once, even if several payment methods match.
      if (reviewCounts && scopedIdentityIds.has(resolution.workforceId)) {
        reviewCounts.set(key, (reviewCounts.get(key) ?? 0) + cpsShipmentCount(row.total_delivery, row.c_return));
      }
    }
    return totals;
  };
  const reviewCounts = scope.includeReviewShipments ? new Map<string, number>() : undefined;
  const authorizedShipmentDeliveriesByWorkerStationDate = aggregateShipmentDeliveriesByWorkerStationDate(
    metricsResult.data ?? [],
    shipmentResolutionByRow,
    reviewCounts
  );
  const attendanceShipmentDeliveriesByWorkerStationDate = aggregateShipmentDeliveriesByWorkerStationDate(
    thresholdMetricRows,
    thresholdShipmentResolutionByRow
  );
  for (const [key, deliveries] of attendanceShipmentDeliveriesByWorkerStationDate) {
    const date = key.slice(-10);
    const capture = workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, date);
    if (capture.capture_method === "shipment_data") {
      attendanceByWorkerStationDate.set(key, shipmentAttendanceRecord(date, deliveries, capture));
    }
  }
  const attendanceOverrideLocationKeys = new Set<string>();
  const attendanceOverrideWorkerDateKeys = new Set<string>();
  for (const [workerDateKey, override] of payoutInputMaps.attendanceByWorkforceDate) {
    const stationId = String(override.station_id ?? "").trim();
    const target = stationId ? attendanceByWorkerStationDate : unlocatedAttendanceByWorkerDate;
    const key = stationId
      ? providerAttendanceLocationKey(override.workforce_id, stationId, override.work_date)
      : workerDateKey;
    const current = target.get(key);
    target.set(key, {
      ...(current ?? {}),
      punch_date: override.work_date,
      status: override.attendance_status,
      work_minutes: override.work_minutes === null ? current?.work_minutes ?? null : override.work_minutes
    });
    if (stationId) attendanceOverrideLocationKeys.add(key);
    else attendanceOverrideWorkerDateKeys.add(workerDateKey);
  }
  const aggregateAttendancePeriodKey = (period: { id?: string | null; workforce_id: string; station_id: string; attendance_basis: string; effective_from: string; effective_to: string }) =>
    String(period.id ?? `${period.workforce_id}|${period.station_id}|${period.attendance_basis}|${period.effective_from}|${period.effective_to}`);
  const aggregateAttendanceSettlementByPeriod = new Map<string, string>();
  const aggregateAttendanceIssueByPeriod = new Map<string, string>();
  const aggregateAttendanceSourceByPeriod = new Map<string, string>();
  const aggregateAttendanceQuantityByPeriod = new Map<string, number>();
  const aggregateAttendanceForDate = (workforceId: string, stationId: string, date: string, sourceKey?: string) => {
    const period = findWorkforcePayoutAttendancePeriod(payoutInputMaps, { workforceId, stationId, date });
    if (!period) return null;
    const periodKey = aggregateAttendancePeriodKey(period);
    const configuredSource = aggregateAttendanceSourceByPeriod.get(periodKey);
    if (sourceKey && configuredSource && configuredSource !== sourceKey) return null;
    const issue = aggregateAttendanceIssueByPeriod.get(periodKey) ?? null;
    const settlementDate = aggregateAttendanceSettlementByPeriod.get(periodKey) ?? period.effective_to;
    const payableQuantity = aggregateAttendanceQuantityByPeriod.get(periodKey) ?? period.quantity;
    return {
      period,
      issue,
      settlementDate,
      input: {
        basis: period.attendance_basis,
        // The workbook value is a total for the inclusive range. Settle it once
        // on the final eligible day while zeroing biometric attendance pay on preceding
        // covered dates, so no quantity is invented or counted twice.
        quantity: !issue && date === settlementDate ? payableQuantity : 0
      }
    } as const;
  };
  let unlocatedAttendanceOwnerStationOn = (_workforceId: string, _date: string) => "";
  const attendanceForDate = (workforceId: string, stationId: string, date: string) => providerAttendanceRecordForStation({
    located: attendanceByWorkerStationDate,
    unlocated: unlocatedAttendanceByWorkerDate,
    workforceId,
    stationId,
    date,
    unlocatedOwnerStationId: unlocatedAttendanceOwnerStationOn(workforceId, date)
  });
  const attendanceUnitForDate = (workforceId: string, stationId: string, date: string, sourceKey?: string) => {
    if (absentDay(workforceId, date)) return 0;
    const aggregate = aggregateAttendanceForDate(workforceId, stationId, date, sourceKey);
    if (aggregate?.period.attendance_basis === "days") return aggregate.input.quantity;
    return directPayAttendanceUnit(attendanceForDate(workforceId, stationId, date));
  };
  const hasImportedAttendanceForDate = (workforceId: string, stationId: string, date: string, sourceKey?: string) =>
    Boolean(aggregateAttendanceForDate(workforceId, stationId, date, sourceKey))
    || attendanceOverrideLocationKeys.has(providerAttendanceLocationKey(workforceId, stationId, date))
    || (unlocatedAttendanceOwnerStationOn(workforceId, date) === stationId
      && attendanceOverrideWorkerDateKeys.has(providerAttendanceWorkerDateKey(workforceId, date)));
  const paymentPolicyHistory = (paymentPolicyResult.data ?? []) as WorkforcePaymentPolicy[];
  const dateRangeCache = new Map<string, string[]>();
  const dateRange = (from: string, to: string) => {
    const key = `${from}|${to}`;
    const cached = dateRangeCache.get(key);
    if (cached) return cached;
    const dates: string[] = [];
    for (let cursor = new Date(`${from}T00:00:00Z`); cursor <= new Date(`${to}T00:00:00Z`); cursor.setUTCDate(cursor.getUTCDate() + 1)) dates.push(cursor.toISOString().slice(0, 10));
    dateRangeCache.set(key, dates);
    return dates;
  };
  const panBySource = new Map([...contractorsResult.data ?? [], ...employeesResult.data ?? [], ...fieldExecutivesResult.data ?? []].map((row: any) => [row.id, row.pan_number]));
  const locationById = new Map(locations.map((row: any) => [row.id, row]));
  const allLocationById = new Map(allLocations.map((row: any) => [row.id, row]));
  const modelById = new Map((modelsResult.data ?? []).map((row: any) => [row.id, row]));
  const locationByCode = new Map(locations.map((row: any) => [normalizePayoutIdentity(row.station_code), row]));
  const allocations = allocationResult.data ?? [];
  const productionAllocationsByProviderId = new Map<any, any[]>();
  for (const allocation of allocations) {
    const existing = productionAllocationsByProviderId.get(allocation.provider_id);
    if (existing) existing.push(allocation);
    else productionAllocationsByProviderId.set(allocation.provider_id, [allocation]);
  }
  const deductionHeads = (deductionHeadsResult.data ?? []) as AutomaticDeductionHead[];
  const panAadhaarLinkedByWorkforceId = new Set((panAadhaarResult.data ?? []).map((row: any) => row.account_id));
  const historyByWorkforceId = new Map<string, PaymentAllocationHistoryEntry[]>();
  const historyByProviderMember = new Map<string, PaymentAllocationHistoryEntry[]>();
  const providerHistoryKey = (stationId: unknown, providerMemberId: unknown) => `${String(stationId ?? "")}|${normalizePayoutIdentity(providerMemberId)}`;
  const appendHistory = (workforceId: string, entry: PaymentAllocationHistoryEntry) => {
    if (!workforceId) return;
    historyByWorkforceId.set(workforceId, [...(historyByWorkforceId.get(workforceId) ?? []), entry]);
  };
  for (const mapping of authorizedMappings) {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
    const worker = workerBySource.get(sourceId);
    const method: any = Array.isArray(mapping.payment_methods) ? mapping.payment_methods[0] : mapping.payment_methods;
    const provider: any = Array.isArray(mapping.providers) ? mapping.providers[0] : mapping.providers;
    const components = componentsByMethod.get(String(mapping.payment_method_id)) ?? [];
    const entry: PaymentAllocationHistoryEntry = {
      id: `provider-${mapping.id}`,
      paymentMethodId: String(mapping.payment_method_id ?? ""),
      paymentMethodName: String(method?.name ?? "Payment method unavailable"),
      effectiveFrom: String(mapping.effective_from ?? ""),
      effectiveTo: String(mapping.effective_to ?? ""),
      storedStatus: String(mapping.status ?? ""),
      sourceLabel: `Provider ID ${String(mapping.provider_member_id ?? "-")} · ${String(provider?.name ?? provider?.code ?? "Provider")}`,
      subjectLabel: worker ? `${String(worker.dropx_id ?? "")} · ${String(worker.full_name ?? "")}`.replace(/^ · | · $/g, "") : "",
      locationLabel: String(locationById.get(mapping.station_id)?.station_code ?? ""),
      reason: String(mapping.reason ?? ""),
      productionThreshold: parseProductionThresholdSnapshot(mapping.production_threshold_config),
      rates: paymentAllocationHistoryRates(mapping.payment_values, components.map((component) => ({ code: component.component_code, label: String(component.label ?? component.component_code), sortOrder: Number(component.sort_order ?? 0) })))
    };
    if (worker?.id) appendHistory(String(worker.id), entry);
    const memberKey = providerHistoryKey(mapping.station_id, mapping.provider_member_id);
    historyByProviderMember.set(memberKey, [...(historyByProviderMember.get(memberKey) ?? []), entry]);
  }
  for (const allocation of allDirectAllocations) {
    const worker = workerBySource.get(allocation.workforce_id);
    if (!worker?.id) continue;
    const method: any = Array.isArray(allocation.payment_methods) ? allocation.payment_methods[0] : allocation.payment_methods;
    const snapshotComponents = Array.isArray(allocation.payment_components)
      ? allocation.payment_components
      : [];
    const components = snapshotComponents.length ? snapshotComponents : componentsByMethod.get(String(allocation.payment_method_id)) ?? [];
    appendHistory(String(worker.id), {
      id: `direct-${allocation.id}`,
      paymentMethodId: String(allocation.payment_method_id ?? ""),
      paymentMethodName: String(method?.name ?? "Payment method unavailable"),
      effectiveFrom: String(allocation.effective_from ?? ""),
      effectiveTo: String(allocation.effective_to ?? ""),
      storedStatus: String(allocation.status ?? ""),
      sourceLabel: "Direct workforce allocation",
      subjectLabel: `${String(worker.dropx_id ?? "")} · ${String(worker.full_name ?? "")}`.replace(/^ · | · $/g, ""),
      locationLabel: String(locationById.get(allocation.station_id)?.station_code ?? ""),
      reason: String(allocation.change_reason ?? ""),
      rates: paymentAllocationHistoryRates(allocation.payment_values, components.map((component: any) => ({ code: String(component.component_code ?? component.code ?? ""), label: String(component.label ?? component.component_code ?? component.code ?? ""), sortOrder: Number(component.sort_order ?? component.sortOrder ?? 0) })))
    });
  }
  for (const [workforceId, history] of historyByWorkforceId) historyByWorkforceId.set(workforceId, sortPaymentAllocationHistory(history));
  for (const [memberKey, history] of historyByProviderMember) historyByProviderMember.set(memberKey, sortPaymentAllocationHistory(history));
  const attendanceComponentsByMethod = new Map<string, DirectPayComponent[]>();
  for (const [methodId, components] of componentsByMethod) {
    attendanceComponentsByMethod.set(
      methodId,
      components.filter((component) => component.component_type !== "production" && component.calculation_source === "attendance_eligibility")
    );
  }
  const attendanceComponentsFor = (mapping: any) => attendanceComponentsByMethod.get(String(mapping.payment_method_id)) ?? [];
  const mappingWorkforceId = (mapping: any) => {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
    return String(workerBySource.get(sourceId)?.id ?? "");
  };
  const allMappingsByWorkforceId = new Map<string, any[]>();
  for (const mapping of allMappings) {
    const workforceId = mappingWorkforceId(mapping);
    if (!workforceId) continue;
    const existing = allMappingsByWorkforceId.get(workforceId);
    if (existing) existing.push(mapping);
    else allMappingsByWorkforceId.set(workforceId, [mapping]);
  }
  const directAllocationsByWorkforceId = new Map<string, any[]>();
  for (const allocation of allDirectAllocations) {
    const workforceId = String(allocation.workforce_id ?? "");
    if (!workforceId) continue;
    const existing = directAllocationsByWorkforceId.get(workforceId);
    if (existing) existing.push(allocation);
    else directAllocationsByWorkforceId.set(workforceId, [allocation]);
  }
  const activeDirectAllocationsByWorkforceId = new Map<string, any[]>();
  for (const allocation of directAllocations) {
    const workforceId = String(allocation.workforce_id ?? "");
    if (!workforceId) continue;
    const existing = activeDirectAllocationsByWorkforceId.get(workforceId);
    if (existing) existing.push(allocation);
    else activeDirectAllocationsByWorkforceId.set(workforceId, [allocation]);
  }
  const attendanceOwnershipMappings: ProviderAttendanceOwnershipMapping[] = allMappings.flatMap((mapping: any) => {
    const workforceId = mappingWorkforceId(mapping);
    const stationId = String(mapping.station_id ?? "");
    const components = attendanceComponentsFor(mapping);
    if (!workforceId || !stationId || !components.length) return [];
    const configuredValues = normalizedPaymentValues(mapping.payment_values);
    return [{
      id: String(mapping.id),
      workforceId,
      stationId,
      effectiveFrom: String(mapping.effective_from),
      effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null,
      setupSignature: providerAttendanceSetupSignature(components.map((component) => {
        const code = normalizePaymentFieldCode(component.component_code);
        return {
          code,
          paySchedule: component.pay_schedule,
          calculationType: component.calculation_type,
          calculationSource: component.calculation_source,
          rate: configuredValues.get(code) ?? null
        };
      }))
    }];
  });
  const attendanceMappingsByWorkforceStation = new Map<string, ProviderAttendanceOwnershipMapping[]>();
  const attendanceMappingsByWorkforceId = new Map<string, ProviderAttendanceOwnershipMapping[]>();
  for (const mapping of attendanceOwnershipMappings) {
    const key = payoutSubjectLocationKey(mapping.workforceId, mapping.stationId);
    attendanceMappingsByWorkforceStation.set(key, [...(attendanceMappingsByWorkforceStation.get(key) ?? []), mapping]);
    attendanceMappingsByWorkforceId.set(mapping.workforceId, [...(attendanceMappingsByWorkforceId.get(mapping.workforceId) ?? []), mapping]);
  }
  const attendanceOwnerByWorkerStationDate = new Map<string, string>();
  const providerAttendanceConflictDates = new Set<string>();
  const attendanceOwnerOn = (workforceId: string, stationId: string, date: string) => {
    const identityKey = payoutSubjectLocationKey(workforceId, stationId);
    const cacheKey = `${identityKey}|${date}`;
    if (attendanceOwnerByWorkerStationDate.has(cacheKey)) return attendanceOwnerByWorkerStationDate.get(cacheKey) ?? "";
    const ownership = providerAttendanceOwnerOn(
      attendanceMappingsByWorkforceStation.get(identityKey) ?? [],
      workforceId,
      stationId,
      date
    );
    // The decision must belong to this worker and date. A cross-site
    // biometric or a second report alone cannot authorize attendance.
    if (ownership.ownerId && needsStationReview(workforceId,stationId,date)) {
      providerAttendanceConflictDates.add(cacheKey);
      attendanceOwnerByWorkerStationDate.set(cacheKey,"");
      return "";
    }
    if (ownership.conflict) providerAttendanceConflictDates.add(cacheKey);
    attendanceOwnerByWorkerStationDate.set(cacheKey, ownership.ownerId);
    return ownership.ownerId;
  };
  const hasProviderAttendanceConflict = (workforceId: string, stationId: string, dates: string[]) =>
    dates.some((date) => {
      attendanceOwnerOn(workforceId, stationId, date);
      return providerAttendanceConflictDates.has(`${payoutSubjectLocationKey(workforceId, stationId)}|${date}`);
    });
  const unlocatedAttendanceStationCache = new Map<string, string>();
  unlocatedAttendanceOwnerStationOn = (workforceId: string, date: string) => {
    const cacheKey = providerAttendanceWorkerDateKey(workforceId, date);
    if (unlocatedAttendanceStationCache.has(cacheKey)) return unlocatedAttendanceStationCache.get(cacheKey) ?? "";
    const stationIds = new Set((attendanceMappingsByWorkforceId.get(workforceId) ?? [])
      .filter((mapping) => mapping.effectiveFrom <= date
        && (!mapping.effectiveTo || mapping.effectiveTo >= date))
      .map((mapping) => mapping.stationId));
    for (const allocation of directAllocationsByWorkforceId.get(workforceId) ?? []) {
      const snapshot = Array.isArray(allocation.payment_components)
        ? allocation.payment_components.filter((component: unknown): component is DirectPayComponent => Boolean(component && typeof component === "object"))
        : [];
      const components = snapshot.length ? snapshot : componentsByMethod.get(String(allocation.payment_method_id)) ?? [];
      if (allocationActiveOn(allocation, date)
        && components.some((component: DirectPayComponent) => component.component_type !== "production" && component.calculation_source === "attendance_eligibility")) {
        stationIds.add(String(allocation.station_id));
      }
    }
    const stationId = stationIds.size === 1 ? [...stationIds][0] : "";
    unlocatedAttendanceStationCache.set(cacheKey, stationId);
    return stationId;
  };
  type AggregateAttendanceSource = {
    key: string;
    values: Record<string, unknown> | null | undefined;
    components: DirectPayComponent[];
  };
  const aggregateAttendancePeriods = [...payoutInputMaps.attendancePeriodsByWorkforceStation.values()].flat();
  const directAllocationComponents = (allocation: any) => {
    const snapshot = Array.isArray(allocation.payment_components)
      ? allocation.payment_components.filter((component: unknown): component is DirectPayComponent => Boolean(component && typeof component === "object"))
      : [];
    return snapshot.length ? snapshot : componentsByMethod.get(String(allocation.payment_method_id)) ?? [];
  };
  const relevantAttendanceComponents = (components: DirectPayComponent[], basis: "hours" | "days") =>
    components.filter((component) => directPayAttendanceBasis(component) === basis);
  const aggregateAttendanceSourcesOn = (period: (typeof aggregateAttendancePeriods)[number], date: string): AggregateAttendanceSource[] => {
    const providerSources = (allMappingsByWorkforceId.get(period.workforce_id) ?? []).flatMap((mapping: any) => {
      if ((mapping.station_id && String(mapping.station_id) !== period.station_id)
        || !allocationActiveOn(mapping, date)) return [];
      const components = relevantAttendanceComponents(
        componentsByMethod.get(String(mapping.payment_method_id)) ?? [],
        period.attendance_basis
      );
      return components.length ? [{ key: `provider:${String(mapping.id)}`, values: mapping.payment_values, components }] : [];
    });
    const directSources = (directAllocationsByWorkforceId.get(period.workforce_id) ?? []).flatMap((allocation: any) => {
      if ((allocation.station_id && String(allocation.station_id) !== period.station_id)
        || !allocationActiveOn(allocation, date)) return [];
      const components = relevantAttendanceComponents(directAllocationComponents(allocation), period.attendance_basis);
      return components.length ? [{ key: `direct:${String(allocation.id)}`, values: allocation.payment_values, components }] : [];
    });
    return [...providerSources, ...directSources];
  };
  const aggregateRateSignature = (period: (typeof aggregateAttendancePeriods)[number], source: AggregateAttendanceSource, date: string) => {
    const values = paymentValuesForDate(source.values, source.components, period.workforce_id, period.station_id, date);
    const rates = source.components.map((component) => {
      const code = normalizePaymentFieldCode(component.component_code);
      const rawRate = values[code];
      const rate = Number(rawRate);
      if (!code || rawRate == null || String(rawRate).trim() === "" || !Number.isFinite(rate) || rate < 0) return null;
      return [
        String(component.payment_field_id ?? ""),
        code,
        String(component.pay_schedule ?? ""),
        String(component.calculation_type ?? ""),
        rate
      ];
    });
    return rates.some((rate) => rate === null)
      ? null
      : JSON.stringify(rates.sort((left, right) => String(left?.[1]).localeCompare(String(right?.[1]))));
  };
  for (const period of aggregateAttendancePeriods) {
    const periodKey = aggregateAttendancePeriodKey(period);
    const overlapsVisiblePeriod = period.effective_from <= toDate && period.effective_to >= fromDate;
    const markIssue = (message: string) => {
      if (!aggregateAttendanceIssueByPeriod.has(periodKey)) aggregateAttendanceIssueByPeriod.set(periodKey, message);
    };
    const periodDates = dateRange(period.effective_from, period.effective_to);
    const adHocDates = periodDates.filter((date) => paidWorkerDay(period.workforce_id, period.station_id, date)?.effect === "full_day");
    if (period.attendance_basis === "days") {
      // Paid ad hoc full-day exclusions already own those calendar days. Cap the
      // uploaded total instead of Configuration incomplete so a later van-driver
      // payment cannot block an otherwise valid November worksheet.
      const payableQuantity = clampAggregateWorkDaysQuantity(period.quantity, periodDates.length, adHocDates.length);
      aggregateAttendanceQuantityByPeriod.set(periodKey, payableQuantity);
      const settlementDate = periodDates.findLast((date) =>
        paidWorkerDay(period.workforce_id, period.station_id, date)?.effect !== "full_day" && !absentDay(period.workforce_id, date));
      if (settlementDate) aggregateAttendanceSettlementByPeriod.set(periodKey, settlementDate);
      else if (payableQuantity > 0) markIssue("There is no eligible day to apply this attendance total.");
    } else if (adHocDates.length || periodDates.some((date) => absentDay(period.workforce_id, date))) {
      markIssue("This hourly attendance range includes an excluded ad hoc or absent day. Use dated attendance.");
    }
    if (overlapsVisiblePeriod && (period.effective_from < fromDate || period.effective_to > toDate)) {
      markIssue("Aggregate attendance cannot be prorated in a partial payout view. Open the complete uploaded attendance range.");
    }
    if (overlapsVisiblePeriod && period.effective_to > today()) {
      markIssue("Aggregate attendance is not payable until its effective range has ended.");
    }
    if (period.effective_from.slice(0, 7) !== period.effective_to.slice(0, 7)) {
      markIssue("Aggregate attendance cannot cross a calendar month. Split the upload at the month boundary.");
    }
    const sourceKeys = new Set<string>();
    const rateSignatures = new Set<string>();
    const policySignatures = new Set<string>();
    for (const date of dateRange(period.effective_from, period.effective_to)) {
      const sources = aggregateAttendanceSourcesOn(period, date);
      if (sources.length !== 1) {
        markIssue("Aggregate attendance must be covered by exactly one stable payment allocation for its entire range.");
        continue;
      }
      const source = sources[0];
      sourceKeys.add(source.key);
      const rateSignature = aggregateRateSignature(period, source, date);
      if (rateSignature === null) markIssue("Aggregate attendance has a missing or invalid payment rate.");
      else rateSignatures.add(rateSignature);
      if (period.attendance_basis === "days" && source.components.some((component) =>
        component.calculation_type === "fixed_monthly" || /month/i.test(String(component.pay_schedule ?? "")))) {
        const policy = workforcePaymentPolicyForDate(paymentPolicyHistory, date);
        policySignatures.add(JSON.stringify([
          policy.calculation_method,
          policy.paid_off_days,
          policy.work_units_per_paid_off,
          policy.cap_at_monthly_amount
        ]));
      }
    }
    if (sourceKeys.size !== 1) markIssue("The payment allocation changes inside the aggregate attendance range. Split the upload at the change date.");
    if (rateSignatures.size > 1) markIssue("A payment rate changes inside the aggregate attendance range. Split the upload at the rate change date.");
    if (policySignatures.size > 1) markIssue("The monthly attendance policy changes inside the aggregate attendance range. Split the upload at the policy change date.");
    const sourceKey = [...sourceKeys][0];
    if (sourceKeys.size === 1 && sourceKey) aggregateAttendanceSourceByPeriod.set(periodKey, sourceKey);
  }
  const aggregateAttendancePeriodsByWorkforceStation = new Map<string, typeof aggregateAttendancePeriods>();
  for (const period of aggregateAttendancePeriods) {
    const key = `${period.workforce_id}|${period.station_id}`;
    const existing = aggregateAttendancePeriodsByWorkforceStation.get(key);
    if (existing) existing.push(period);
    else aggregateAttendancePeriodsByWorkforceStation.set(key, [period]);
  }
  const sourceHasInvalidAggregateAttendance = (
    workforceId: string,
    stationId: string,
    sourceKey: string,
    payoutFrom: string,
    payoutTo: string,
    requiresMonthlyDayHistory: boolean
  ) =>
    (aggregateAttendancePeriodsByWorkforceStation.get(`${workforceId}|${stationId}`) ?? []).some((period) =>
      period.workforce_id === workforceId
      && period.station_id === stationId
      && aggregateAttendanceIssueByPeriod.has(aggregateAttendancePeriodKey(period))
      && (!aggregateAttendanceSourceByPeriod.get(aggregateAttendancePeriodKey(period))
        || aggregateAttendanceSourceByPeriod.get(aggregateAttendancePeriodKey(period)) === sourceKey)
      && aggregateAttendanceIssueAffectsPayoutPeriod({
        attendanceBasis: period.attendance_basis,
        aggregateFrom: period.effective_from,
        aggregateTo: period.effective_to,
        payoutFrom,
        payoutTo,
        requiresMonthlyDayHistory
      }));
  type ProviderProductionRule = {
    allocationKey: string;
    paymentFieldId: string;
    code: string;
    label: string;
    componentType: "production";
    source: string | null;
    customProduction: boolean;
    rate: number;
    sortOrder?: number;
    componentOrder: number;
  };
  const productionRulesByMappingId = new Map<string, ProviderProductionRule[]>();
  const productionRulesFor = (mapping: any, location: any): ProviderProductionRule[] => {
    const mappingId = String(mapping.id);
    const cached = productionRulesByMappingId.get(mappingId);
    if (cached) return cached;
    const configuredOrder = paymentComponentOrderMap(componentsByMethod.get(String(mapping.payment_method_id)) ?? []);
    const matchingAllocations = (productionAllocationsByProviderId.get(mapping.provider_id) ?? []).filter((item: any) => !item.provider_model_id || item.provider_model_id === location?.location_model_id).flatMap((item: any) => {
      const field: any = Array.isArray(item.payment_fields) ? item.payment_fields[0] : item.payment_fields;
      const metric: any = Array.isArray(item.provider_production_metrics) ? item.provider_production_metrics[0] : item.provider_production_metrics;
      if (!field?.code || field.field_type !== "production" || !metric?.source_key) return [];
      return [{ item, field, metric }];
    });
    const allocationByCode = new Map<string, (typeof matchingAllocations)[number]>();
    for (const candidate of matchingAllocations) {
      const code = normalizePaymentFieldCode(candidate.field.code);
      const current = allocationByCode.get(code);
      // A model-specific production source overrides the provider default; it
      // must never create a second copy of the same payable component.
      if (!current || (candidate.item.provider_model_id && !current.item.provider_model_id)) allocationByCode.set(code, candidate);
    }
    const configuredValues = normalizedPaymentValues(mapping.payment_values);
    const rules: ProviderProductionRule[] = [...allocationByCode.values()].map(({ item, field, metric }) => {
      const code = String(field.code);
      return {
        allocationKey: `${String(item.payment_field_id ?? "")}|${String(item.provider_model_id ?? "all")}|${String(metric.source_key)}|${normalizePaymentFieldCode(code)}`,
        paymentFieldId: String(item.payment_field_id ?? ""),
        code,
        label: productionLabel(code, String(field.label || code)),
        componentType: "production" as const,
        source: String(metric.source_key),
        customProduction: false,
        rate: Number(configuredValues.get(normalizePaymentFieldCode(code)) ?? 0),
        sortOrder: configuredOrder.get(normalizePaymentFieldCode(code)),
        componentOrder: 0
      };
    });
    const existingCodes = new Set(rules.map((rule) => normalizePaymentFieldCode(rule.code)));
    for (const component of componentsByMethod.get(String(mapping.payment_method_id)) ?? []) {
      const code = normalizePaymentFieldCode(component.component_code);
      const paymentFieldId = String(component.payment_field_id ?? "");
      if (!code || !paymentFieldId || component.component_type !== "production" || component.is_custom_production !== true || existingCodes.has(code)) continue;
      rules.push({
        allocationKey: `custom|${paymentFieldId}|${code}`,
        paymentFieldId,
        code,
        label: String(component.label ?? component.component_code ?? code),
        componentType: "production",
        source: null,
        customProduction: true,
        rate: Number(configuredValues.get(code) ?? 0),
        sortOrder: configuredOrder.get(code),
        componentOrder: 0
      });
      existingCodes.add(code);
    }
    const ordered = orderPayoutLines(rules, configuredOrder).map((rule, componentOrder) => ({ ...rule, componentOrder }));
    productionRulesByMappingId.set(mappingId, ordered);
    return ordered;
  };
  const providerDailyRowsFor = (mapping: any) => shipmentRowsByMappingId.get(String(mapping.id)) ?? [];
  const thresholdDailyRowsFor = (mapping: any) => thresholdShipmentRowsByMappingId.get(String(mapping.id)) ?? [];
  const conversionRateFor = (mapping: any, location: any, rule: ProviderProductionRule, date: string, rows: any[]) =>
    resolveConversionRate({ rules: conversionRules, companyId, paymentMethodId: String(mapping.payment_method_id),
      paymentFieldId: rule.paymentFieldId, providerId: String(mapping.provider_id),
      modelId: String(location?.location_model_id ?? ""), stationId: String(mapping.station_id),
      date, rows, fallbackRate: rule.rate }).rate;
  const productionThresholdInputId = (mappingId: unknown, date: string, rule: ProviderProductionRule) =>
    `${String(mappingId)}|${date}|${rule.allocationKey}`;
  const thresholdInputs = thresholdMappings
    .flatMap((mapping: any) => {
      const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
      const worker = workerBySource.get(sourceId);
      const location: any = allLocationById.get(mapping.station_id);
      const mappingIdentity = thresholdPayoutMappingIdentityById.get(String(mapping.id));
      if (!worker?.id || !mappingIdentity) return [];
      const activeFrom = [thresholdHistoryStart, String(mapping.effective_from), String(worker.date_of_join ?? thresholdHistoryStart)].sort().at(-1)!;
      const activeTo = [toDate, today(), String(mapping.effective_to ?? toDate), String(worker.last_working_date ?? toDate)].sort()[0];
      if (activeFrom > activeTo) return [];
      const productionRules = productionRulesFor(mapping, location);
      if (!productionRules.length) return [];
      const providerDailyRows = thresholdDailyRowsFor(mapping);
      const providerDailyRowsByDate = new Map<string, any[]>();
      for (const row of providerDailyRows) {
        const date = String(row.work_date);
        providerDailyRowsByDate.set(date, [...(providerDailyRowsByDate.get(date) ?? []), row]);
      }
      const paymentMethod: any = Array.isArray(mapping.payment_methods) ? mapping.payment_methods[0] : mapping.payment_methods;
      return dateRange(activeFrom, activeTo).flatMap((date) => {
        if (paidDayForMapping(mapping, date)?.effect === "full_day") return [];
        const rows = providerDailyRowsByDate.get(date) ?? [];
        return productionRules.filter(rule=>!(isKilometreField(rule.code)&&routeContext.enabledFrom&&date>=routeContext.enabledFrom)).map((rule) => {
          const providerUnits = rule.customProduction
            ? 0
            : rows.reduce((sum: number, daily: any) => sum + metricValue(daily, String(rule.source ?? "")), 0);
          const reportedUnits = Number(resolveWorkforceCustomProductionUnits(payoutInputMaps, {
            workforceId: String(worker.id),
            stationId: String(mapping.station_id),
            paymentFieldId: rule.paymentFieldId,
            fieldCode: rule.code,
            date,
            fallbackUnits: providerUnits
          }));
          const rate = Number(resolveWorkforcePaymentFieldRate(payoutInputMaps, {
            workforceId: String(worker.id),
            stationId: String(mapping.station_id),
            paymentFieldId: rule.paymentFieldId,
            fieldCode: rule.code,
            date,
            fallbackRate: conversionRateFor(mapping, location, rule, date, rows)
          }));
          return {
            id: productionThresholdInputId(mapping.id, date, rule),
            workforceId: String(worker.id),
            mappingId: String(mapping.id),
            date,
            effectiveFrom: String(mapping.effective_from),
            effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null,
            componentCode: rule.code,
            componentOrder: rule.componentOrder,
            reportedUnits,
            rate,
            thresholdConfig: mapping.production_threshold_config,
            methodThresholdConfig: paymentMethod?.production_threshold_config
          };
        });
      });
    });
  const thresholdAllocationById = new Map(allocateCombinedProductionThresholds(thresholdInputs).map((allocation) => [allocation.id, allocation]));
  const providerPaymentSetupKey = (mapping: any) => JSON.stringify({
    paymentMethodId: String(mapping.payment_method_id ?? ""),
    paymentValues: Object.entries(mapping.payment_values ?? {})
      .map(([code, rate]) => [normalizePaymentFieldCode(code), Number(rate)])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    productionThresholdConfig: mapping.production_threshold_config ?? null
  });
  const crossPaySegments: WorkedIdCrossPaySegment[] = [];
  const providerSegments = mappings.flatMap((mapping: any): ProviderPayoutSegment[] => {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id; const worker = workerBySource.get(sourceId); const location: any = locationById.get(mapping.station_id); const model: any = modelById.get(location?.location_model_id); const mappingIdentity = payoutMappingIdentityById.get(String(mapping.id));
    const provider: any = Array.isArray(mapping.providers) ? mapping.providers[0] : mapping.providers;
    if (!worker || !mappingIdentity) return [];
    if (conflictingMappingIdsInPeriod.has(String(mapping.id))) return [];
    const providerDailyRows = providerDailyRowsFor(mapping);
    const providerMemberName = providerDailyRows.find((daily: any) => String(daily.provider_employee_name ?? "").trim())?.provider_employee_name ?? "-";
    const paymentMethod: any = Array.isArray(mapping.payment_methods) ? mapping.payment_methods[0] : mapping.payment_methods;
    const paymentMethodId = String(mapping.payment_method_id);
    const paymentMethodName = String(paymentMethod?.name ?? "-");
    const configuredComponentOrder = paymentComponentOrderMap(componentsByMethod.get(paymentMethodId) ?? []);
    const activeFrom = [fromDate, String(mapping.effective_from), String(worker?.date_of_join ?? fromDate)].sort().at(-1)!;
    const activeTo = [toDate, today(), String(mapping.effective_to ?? toDate), String(worker?.last_working_date ?? toDate)].sort()[0];
    const activeDates = activeFrom <= activeTo ? dateRange(activeFrom, activeTo) : [];
    const eligibleDailyByDate = new Map<string, any[]>();
    if (activeFrom <= activeTo) {
      for (const daily of providerDailyRows) {
        if (daily.work_date < activeFrom || daily.work_date > activeTo) continue;
        const date = String(daily.work_date);
        const existing = eligibleDailyByDate.get(date);
        if (existing) existing.push(daily);
        else eligibleDailyByDate.set(date, [daily]);
      }
    }
    const productionRules = productionRulesFor(mapping, location);
    const attendanceComponents = attendanceComponentsFor(mapping);
    const attendanceSourceKey = `provider:${String(mapping.id)}`;
    const deliveryDayCost = scope.providerCostSegmentsOnly === true && scope.providerDailyCostBasis === "delivery_days";
    const dailyOnlyDeliveryCost = deliveryDayCost && attendanceComponents.length > 0
      && attendanceComponents.every(component => /day/i.test(String(component.pay_schedule ?? ""))
        && component.calculation_type !== "fixed_monthly");
    const requiresMonthlyDayHistory = attendanceComponents.some((component) =>
      directPayAttendanceBasis(component) === "days"
      && (component.calculation_type === "fixed_monthly" || /month/i.test(String(component.pay_schedule ?? ""))));
    const invalidAggregateAttendance = activeFrom <= activeTo && sourceHasInvalidAggregateAttendance(
      String(worker.id),
      String(mapping.station_id),
      attendanceSourceKey,
      activeFrom,
      activeTo,
      requiresMonthlyDayHistory
    );
    const attendanceDates = attendanceComponents.length && worker?.id && activeFrom <= activeTo
      ? dateRange(activeFrom, activeTo).filter((date) => attendanceOwnerOn(String(worker.id), String(mapping.station_id), date) === String(mapping.id))
      : [];
    const paymentSetupConflict = hasProviderAttendanceConflict(String(worker.id), String(mapping.station_id), activeDates);
    const attendanceDateSet = new Set(attendanceDates);
    const dates = [...new Set([...activeDates, ...eligibleDailyByDate.keys()])];
    let missingAttendanceConfiguration = false;
    let missingThresholdConfiguration = false;
    let missingRouteDistance = false;
    const dailyBreakdown: WorkforcePayoutRow["dailyBreakdown"] = dates.sort().reverse().map((date) => {
      const rows = eligibleDailyByDate.get(date) ?? [];
      const withExclusionDetails = (breakdown: WorkforcePayoutRow["dailyBreakdown"][number], reason: string, reference?: string) => ({
        ...breakdown,
        exclusion: {
          reason,
          reference,
          paymentStatus: reference ? paidRequestStatus.get(reference) : undefined,
          production: productionRules.map(rule => ({
            code: rule.code,
            count: rows.length ? Number(resolveWorkforceCustomProductionUnits(payoutInputMaps, {
              workforceId: String(worker.id), stationId: String(mapping.station_id), paymentFieldId: rule.paymentFieldId,
              fieldCode: rule.code, date,
              fallbackUnits: rule.customProduction ? 0 : rows.reduce((sum, daily) => sum + metricValue(daily, String(rule.source ?? "")), 0)
            })) : null,
            rate: Number(resolveWorkforcePaymentFieldRate(payoutInputMaps, {
              workforceId: String(worker.id), stationId: String(mapping.station_id), paymentFieldId: rule.paymentFieldId,
              fieldCode: rule.code, date, fallbackRate: conversionRateFor(mapping, location, rule, date, rows)
            }))
          }))
        }
      });
      const replacement = absentDay(String(worker.id), date);
      if (replacement) return withExclusionDetails(absentBreakdown(date, replacement), replacement === workedIdAbsenceReason ? "Marked absent by Worked ID review" : "Marked absent because a replacement driver was paid", replacement === workedIdAbsenceReason ? undefined : replacement);
      const paidAdhoc = paidDayForMapping(mapping, date);
      if (paidAdhoc?.effect === "full_day") return withExclusionDetails(paidAdhocDayBreakdown(date, paidAdhoc), "Full day excluded because ad hoc payment was already processed", paidAdhoc.requestNo);
      const kmRate = kilometreRate(mapping);
      const routeFuel = kmRate===null?null:routeFuelForDay(routeContext,{workforceId:String(worker.id),stationId:String(mapping.station_id),mappingId:String(mapping.id),date,rate:kmRate,hasActivity:rows.some(daily=>Number(daily.total_activity??daily.total_delivery??0)>0)||attendanceUnitForDate(String(worker.id),String(mapping.station_id),date,attendanceSourceKey)>0});
      missingRouteDistance ||= routeFuel?.status==='pending';
      const productionLines = productionRules.map((rule) => {
        if(isKilometreField(rule.code)&&routeFuel) return {code:rule.code,label:'Fuel allowance · uploaded km',componentType:rule.componentType,count:routeFuel.km??0,rate:routeFuel.rate,amount:routeFuel.amount??0,sortOrder:rule.sortOrder};
        // Kilometres are supplied only by manual inputs; provider metrics never supply fuel units.
        if(isKilometreField(rule.code)&&routeContext.enabledFrom&&date>=routeContext.enabledFrom) {
          const rate = kmRate ?? (Number(rule.rate) || 0);
          return {code:rule.code,label:'Fuel allowance · no uploaded km',componentType:rule.componentType,count:0,rate,amount:0,sortOrder:rule.sortOrder};
        }
        const providerUnits = rule.customProduction
          ? 0
          : rows.reduce((sum, daily) => sum + metricValue(daily, String(rule.source ?? "")), 0);
        const count = Number(resolveWorkforceCustomProductionUnits(payoutInputMaps, {
          workforceId: String(worker.id),
          stationId: String(mapping.station_id),
          paymentFieldId: rule.paymentFieldId,
          fieldCode: rule.code,
          date,
          fallbackUnits: providerUnits
        }));
        const rate = Number(resolveWorkforcePaymentFieldRate(payoutInputMaps, {
          workforceId: String(worker.id),
          stationId: String(mapping.station_id),
          paymentFieldId: rule.paymentFieldId,
          fieldCode: rule.code,
          date,
          fallbackRate: conversionRateFor(mapping, location, rule, date, rows)
        }));
        const allocation = thresholdAllocationById.get(productionThresholdInputId(mapping.id, date, rule));
        if (allocation?.thresholdApplied) {
          missingThresholdConfiguration ||= allocation.thresholdConfigurationMissing;
          return {
            code: rule.code,
            label: rule.label,
            componentType: rule.componentType,
            count: allocation.payableUnits,
            reportedCount: allocation.reportedUnits,
            thresholdDeducted: allocation.thresholdDeducted,
            thresholdPeriod: allocation.thresholdPeriod,
            thresholdMinimum: allocation.thresholdMinimum,
            thresholdConfigurationMissing: allocation.thresholdConfigurationMissing,
            rate: allocation.rate,
            amount: allocation.amount,
            sortOrder: rule.sortOrder
          };
        }
        return {
          code: rule.code,
          label: rule.label,
          componentType: rule.componentType,
          count,
          rate,
          amount: count * rate,
          sortOrder: rule.sortOrder
        };
      });
      const captureSetting = workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, date);
      const aggregateAttendance = aggregateAttendanceForDate(String(worker.id), String(mapping.station_id), date, attendanceSourceKey);
      const ownedAttendanceComponents = paidAdhoc?.effect === "base_only" ? [] : attendanceDateSet.has(date) || aggregateAttendance ? attendanceComponents : [];
      const hasImportedAttendance = hasImportedAttendanceForDate(String(worker.id), String(mapping.station_id), date, attendanceSourceKey);
      const attendancePay = directPayForDay(
        paymentValuesForDate(mapping.payment_values, ownedAttendanceComponents, String(worker.id), String(mapping.station_id), date),
        ownedAttendanceComponents,
        date,
        attendanceForDate(String(worker.id), String(mapping.station_id), date),
        {
          policyHistory: paymentPolicyHistory,
          cumulativeAttendanceUnitsBefore: cumulativeDirectPayUnitsBefore(
            date,
            [String(mapping.effective_from), String(worker?.date_of_join ?? mapping.effective_from)].sort().at(-1)!,
            (candidateDate) => {
              if (paidDayForMapping(mapping, candidateDate)) return 0;
              const sourceAggregate = aggregateAttendanceForDate(String(worker.id), String(mapping.station_id), candidateDate, attendanceSourceKey);
              return sourceAggregate || attendanceOwnerOn(String(worker.id), String(mapping.station_id), candidateDate) === String(mapping.id)
                ? attendanceUnitForDate(String(worker.id), String(mapping.station_id), candidateDate, attendanceSourceKey)
                : 0;
            }
          ),
          attendanceSource: hasImportedAttendance ? "biometric" : captureSetting.capture_method,
          attendanceInput: aggregateAttendance?.input,
          dailyDeliveryCount: deliveryDayCost ? rows.reduce((sum, daily) => sum + Math.max(0, Number(daily.total_delivery ?? (Number(daily.amazon_delivery ?? 0) + Number(daily.swa_delivery ?? 0))) || 0), 0) : undefined
        }
      );
      const workDayUnits = paidAdhoc?.effect === "base_only" ? 0 : attendancePay.attendanceUnit;
      missingAttendanceConfiguration ||= ownedAttendanceComponents.length > 0
        && (attendancePay.missing || (!dailyOnlyDeliveryCost && (Boolean(aggregateAttendance?.issue) || invalidAggregateAttendance)));
      const attendanceLines = (paidAdhoc?.effect === "base_only" ? [] : attendancePay.lines).map((line) => ({
        code: line.code,
        label: line.label,
        componentType: "amount" as const,
        schedule: line.schedule,
        count: line.count,
        rate: line.rate,
        amount: line.amount,
        sortOrder: line.sortOrder
      }));
      const lines: WorkforcePayoutRow["dailyBreakdown"][number]["lines"] = orderPayoutLines([...productionLines, ...attendanceLines], configuredComponentOrder);
      if (paidAdhoc?.effect === "base_only") {
        lines.splice(
          0,
          lines.length,
          ...orderPayoutLines([...lines, baseOnlyAdhocLine(paidAdhoc)], configuredComponentOrder)
        );
      }
      const baseAmount = Math.round(lines.reduce((sum, line) => sum + line.amount, 0) * 100) / 100;
      return {
        date,
        lines,
        baseAmount,
        workDayUnits,
        deliveryReview: workDayUnits > 0 || (authorizedShipmentDeliveriesByWorkerStationDate.get(providerAttendanceLocationKey(worker.id, mapping.station_id, date)) ?? 0) > 0
          ? shipmentAttendanceReview(authorizedShipmentDeliveriesByWorkerStationDate.get(providerAttendanceLocationKey(worker.id, mapping.station_id, date)) ?? 0, captureSetting) ?? undefined : undefined,
        routeFuel: routeFuel??undefined,
        attendanceSource: aggregateAttendance?.period.attendance_basis === "days"
          && !aggregateAttendance.issue
          ? "Bulk upload range"
          : hasImportedAttendance ? "Bulk upload" : attendanceCaptureLabel(captureSetting.capture_method),
        attendanceRange: !dailyOnlyDeliveryCost && aggregateAttendance && date === aggregateAttendance.settlementDate
          ? {
            basis: aggregateAttendance.period.attendance_basis,
            quantity: aggregateAttendance.input.quantity,
            effectiveFrom: aggregateAttendance.period.effective_from,
            effectiveTo: aggregateAttendance.period.effective_to
          }
          : undefined,
        methodAmounts: summarizePaymentMethodAmounts([{ methodId: paymentMethodId, label: paymentMethodName, amount: baseAmount }])
      };
    });
    for (let i = 0; i < dailyBreakdown.length; i++) {
      const day = dailyBreakdown[i];
      const overrides = (inclusionsResult.data ?? []).filter((entry: any) => entry.workforce_id === String(worker.id) && entry.station_id === String(mapping.station_id));
      const templates = day.exclusion ? productionRules.map(rule => ({ code: rule.code, label: rule.label, componentType: rule.componentType,
        rate: day.exclusion?.production.find(p => p.code === rule.code)?.rate ?? 0, count: 0, amount: 0, sortOrder: rule.sortOrder })) : day.lines.filter(line => line.componentType === "production");
      dailyBreakdown[i] = applyCountInclusions(day, templates, overrides);
      if (day.exclusion && !dailyBreakdown[i].methodAmounts.length && dailyBreakdown[i].baseAmount > 0) dailyBreakdown[i].methodAmounts = summarizePaymentMethodAmounts([{ methodId: paymentMethodId, label: paymentMethodName, amount: dailyBreakdown[i].baseAmount }]);
    }
    const productionBreakdown: WorkforcePayoutRow["productionBreakdown"] = orderPayoutLines(
      summarizePayoutBreakdownLines(dailyBreakdown.flatMap((day) => day.lines)),
      configuredComponentOrder
    );
    const production = productionBreakdown.reduce((sum, line) => sum + line.count, 0);
    const baseAmount = Math.round(dailyBreakdown.reduce((sum, day) => sum + day.baseAmount, 0) * 100) / 100;
    const { workDays, source: workDaysSource } = summarizeWorkDays(activeDates.map((date) => {
      const captureSetting = workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, date);
      const aggregateAttendance = aggregateAttendanceForDate(String(worker.id), String(mapping.station_id), date, attendanceSourceKey);
      const importedDayAttendance = hasImportedAttendanceForDate(String(worker.id), String(mapping.station_id), date, attendanceSourceKey)
        || aggregateAttendance?.period.attendance_basis === "days";
      return {
        date,
        attendanceUnit: paidDayForMapping(mapping, date) ? 0 : attendanceUnitForDate(String(worker.id), String(mapping.station_id), date, attendanceSourceKey),
        source: aggregateAttendance?.period.attendance_basis === "days" && !aggregateAttendance.issue
          ? "bulk_upload_range"
          : importedDayAttendance
            ? "biometric"
            : captureSetting.capture_method,
        aggregateRange: aggregateAttendance?.period.attendance_basis === "days"
          && !aggregateAttendance.issue
          && date === aggregateAttendance.settlementDate
      };
    }));
    if (scope.includeReadiness && !scope.providerCostSegmentsOnly) {
      crossPaySegments.push({
        workerId: String(worker.id),
        providerId: String(mapping.provider_id || ""),
        providerMemberId: String(mapping.provider_member_id || ""),
        stationId: String(mapping.station_id),
        dailyBreakdown,
        deliveryCodes: productionRules
          .filter(rule => !rule.customProduction && ["total_delivery", "amazon_delivery", "swa_delivery"].includes(rule.source || ""))
          .map(rule => rule.code),
        pendingFixedDates: hasWorkedIdFixedSalary(componentsByMethod.get(paymentMethodId) || [], mapping.payment_values || {})
          ? activeDates.filter(date => needsStationReview(String(worker.id), String(mapping.station_id), date))
          : []
      });
    }
    const paymentMethodBreakdown = summarizePaymentMethodAmounts([{ methodId: paymentMethodId, label: paymentMethodName, amount: baseAmount }]);
    const categoryCode = mapping.contractor_id ? "contractors" : mapping.employee_id ? "employees" : "workforce";
    const panAadhaarLinked = worker?.id ? panAadhaarLinkedByWorkforceId.has(worker.id) : false;
    const additions = 0; const grossPayment = baseAmount + additions;
    const status = paymentSetupConflict || missingAttendanceConfiguration || missingThresholdConfiguration ? "Configuration incomplete" : missingRouteDistance ? "Route distance pending" : baseAmount > 0 ? "Ready for review" : attendanceDates.length ? "No eligible attendance" : "Awaiting production";
    return [{
      workforceId: String(worker.id),
      categoryCode,
      panNumber: worker?.pan_number ?? panBySource.get(sourceId) ?? null,
      paymentSetupKey: providerPaymentSetupKey(mapping),
      row: { id: mapping.id, reviewSubjectType: "workforce", reviewSubjectId: String(worker.id), dropxId: worker.dropx_id ?? "", dropxStatus: workforcePayoutDropxStatus(worker), name: worker.full_name ?? "Unlinked workforce", designation: workforceDesignation(worker), designationCode: workforceDesignationCode(worker), providerMemberId: mapping.provider_member_id ?? "-", providerMemberName, locationId: mapping.station_id, location: location?.station_code ?? "-", provider: provider?.name ?? "-", paymentSourceIdentity: { stationId: String(mapping.station_id), providerIdentity: String(provider?.name ?? provider?.code ?? ""), providerMemberId: String(mapping.provider_member_id ?? "") }, model: model ? `${model.code} - ${model.name}` : "All models", paymentMethod: paymentMethodName, mappingStatus: paymentSetupConflict ? "Payment setup conflict" : "Mapped", paymentDetailsAvailable: !paymentSetupConflict, workDays, workDaysSource, history: [], paymentMethodBreakdown, production, productionBreakdown, dailyBreakdown, baseAmount, additions, grossPayment, deductions: 0, deductionBreakdown: [], panAadhaarStatus: panAadhaarLinked ? "LINKED" : "NOT LINKED", netAmount: grossPayment, status } satisfies WorkforcePayoutRow
    }];
  });
  const consolidatedProvider = consolidateProviderPayoutSegments(providerSegments);
  if (consolidatedProvider.conflicts.length) return { rows: [] as WorkforcePayoutRow[], error: "Overlapping provider payment methods exist for the same workforce date. Correct the effective dates before calculating payroll." };
  if (scope.providerCostSegmentsOnly) {
    return {
      rows: providerSegments.filter(segment => !scopeEnabled || scopedIdentityIds.has(segment.workforceId)).map(segment => segment.row),
      error: null
    };
  }
  const bonusPunches=new Map<string,Array<{date:string;time:string|null;source?:string;manual?:unknown;location?:string}>>();
  const incentiveInputsByIdentity = new Map<string, {
    designationId: string | null;
    attendance: Array<{
      id: string;
      workDate: string;
      providerId: string;
      locationModelId: string | null;
      stationId: string | null;
      inTime: string | null;
    }>;
    sources: Array<{
      id: string;
      workDate: string;
      providerId: string;
      locationModelId: string | null;
      stationId: string | null;
      totalDelivery: unknown;
      totalActivity: unknown;
      amazonDelivery: unknown;
      swaDelivery: unknown;
      customerReturn: unknown;
      mfn: unknown;
      deliveryAssignedCount: unknown;
    }>;
  }>();
  for (const mapping of mappings) {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
    const worker = workerBySource.get(sourceId);
    const location: any = allLocationById.get(mapping.station_id);
    if (!worker?.id || !location?.id) continue;
    const identityKey = payoutSubjectLocationKey(String(worker.id), String(location.id));
    const group = incentiveInputsByIdentity.get(identityKey) ?? {
      designationId: worker.designation_id ? String(worker.designation_id) : null,
      attendance: [],
      sources: []
    };
    const activeFrom = [fromDate, String(mapping.effective_from ?? fromDate)].sort().at(-1) as string;
    const activeTo = [toDate, String(mapping.effective_to ?? toDate)].sort().at(0) as string;
    if (activeFrom <= activeTo) {
      for (const date of dateRange(activeFrom, activeTo)) {
        const locatedKey = providerAttendanceLocationKey(String(worker.id), String(location.id), date);
        const unlocatedKey = providerAttendanceWorkerDateKey(String(worker.id), date);
        const record = biometricByWorkerStationDate.get(locatedKey)
          ?? (unlocatedAttendanceOwnerStationOn(String(worker.id), date) === String(location.id)
            ? unlocatedBiometricByWorkerDate.get(unlocatedKey)
            : null);
        if(record?.workforce_id===worker.id && (record.location_id===mapping.station_id || (!record.location_id&&record.station_code===location.station_code))
          && !absentDay(String(worker.id), date) && !paidDayForMapping(mapping,date)){
          const punches=bonusPunches.get(mapping.id)??[];
          punches.push({date,time:record.in_time,source:record.in_source,manual:record.manual_in_request_id,location:record.punch_in_location_id});
          bonusPunches.set(mapping.id,punches);
        }
        group.attendance.push({
          id: `${String(mapping.id)}:${date}`,
          workDate: date,
          providerId: String(mapping.provider_id),
          locationModelId: location.location_model_id ? String(location.location_model_id) : null,
          stationId: String(location.id),
          // Only an actual timestamp can satisfy reporting-time eligibility.
          // Shipment-derived and aggregate attendance intentionally remain null.
          inTime: !absentDay(String(worker.id), date) && !paidDayForMapping(mapping, date) && record?.in_time ? String(record.in_time) : null
        });
      }
    }
    for (const daily of providerDailyRowsFor(mapping)) {
      const workDate = String(daily.work_date ?? "");
      if (workDate < fromDate || workDate > toDate || absentDay(String(worker.id), workDate) || paidDayForMapping(mapping, workDate)?.effect === "full_day") continue;
      group.sources.push({
        id: `${String(mapping.id)}:${String(daily.id)}`,
        workDate,
        providerId: String(mapping.provider_id),
        locationModelId: location.location_model_id ? String(location.location_model_id) : null,
        stationId: String(location.id),
        totalDelivery: daily.total_delivery,
        totalActivity: daily.total_activity,
        amazonDelivery: daily.amazon_delivery,
        swaDelivery: daily.swa_delivery,
        customerReturn: daily.c_return,
        mfn: daily.mfn,
        deliveryAssignedCount: daily.delivery_assigned_count
      });
    }
    incentiveInputsByIdentity.set(identityKey, group);
  }
  const incentiveByIdentity = new Map<string, ReturnType<typeof calculateWorkforceIncentives>>();
  for (const [identityKey, input] of incentiveInputsByIdentity) {
    incentiveByIdentity.set(identityKey, calculateWorkforceIncentives({
      companyId,
      designationId: input.designationId,
      from: fromDate,
      to: toDate,
      plans: (incentivePlansResult.data ?? []) as WorkforceIncentivePlan[],
      attendance: input.attendance,
      sources: input.sources
    }));
  }
  // Only the complete monthly worksheet can settle this monthly bonus.
  if(fromDate.endsWith('-01') && Date.parse(toDate)+86400000===Date.parse(nextMonth(fromDate))){
    const today=istToday();
    const assignments=await assignedBonuses(admin,companyId,{stations:locations.map(s=>s.id),from:fromDate,to:toDate});
    for(const a of assignments){
      const key=payoutSubjectLocationKey(a.workforce_id,a.station_id);
      const incentive=incentiveByIdentity.get(key), group=incentiveInputsByIdentity.get(key);
      const prefix=a.mapping_id+':';
      if(!incentive || !group?.attendance.some(r=>r.id.startsWith(prefix)))continue;
      const daily=group.sources.filter(s=>s.id.startsWith(prefix)).map(s=>({
        date:s.workDate,units:Number(s.totalDelivery??0)||Number(s.amazonDelivery??0)+Number(s.swaDelivery??0)
      }));
      const b=evaluateAssignment(a,fromDate.slice(0,7),today,bonusPunches.get(a.mapping_id)??[],daily);
      if(!b.mapped)continue;
      const plan=bonusLine(a,b);
      incentive.amount=Math.round((incentive.amount+plan.amount)*100)/100;
      incentive.plans.push(plan);
    }
  }
  const payoutDeductionContextByRowId = new Map<string, DeductionWorkerContext>();
  const providerRows: WorkforcePayoutRow[] = consolidatedProvider.rows.map(({ workforceId, categoryCode, panNumber, row }) => {
    const deductionContext = { categoryCode, panNumber } satisfies DeductionWorkerContext;
    const incentive = incentiveByIdentity.get(payoutSubjectLocationKey(workforceId, row.locationId));
    const incentiveAmount = incentive?.amount ?? 0;
    const grossPayment = Math.round((row.grossPayment + incentiveAmount + Number.EPSILON) * 100) / 100;
    const deductionBreakdown = row.mappingStatus === "Payment setup conflict"
      ? []
      : calculateAutomaticDeductionLines(grossPayment, deductionHeads, deductionContext);
    const deductions = deductionBreakdown.reduce((sum, line) => sum + line.amount, 0);
    const payoutRow = {
      ...row,
      dailyBreakdown: reviewCounts ? row.dailyBreakdown.map(day => ({
        ...day,
        cpsShipments: reviewCounts.get(providerAttendanceLocationKey(workforceId, row.locationId, day.date))
      })) : row.dailyBreakdown,
      history: historyByWorkforceId.get(workforceId) ?? [],
      incentiveAmount,
      incentiveBreakdown: (incentive?.plans ?? []).map((plan) => ({
        planId: plan.id,
        code: plan.code,
        label: plan.name,
        amount: plan.amount,
        cycles: plan.cycles
      })),
      grossPayment,
      deductions,
      deductionBreakdown,
      netAmount: grossPayment - deductions,
      status: incentiveAmount > 0 && ["No eligible accrual", "No eligible attendance", "Awaiting production"].includes(row.status)
        ? "Ready for review"
        : row.status
    } satisfies WorkforcePayoutRow;
    payoutDeductionContextByRowId.set(payoutRow.id, deductionContext);
    return payoutRow;
  });
  const overlappingPaymentSetup = mappings.some((mapping: any) => {
    const sourceId = mapping.workforce_id || mapping.contractor_id || mapping.employee_id || mapping.field_executive_id;
    const canonicalWorkforceId = workerBySource.get(sourceId)?.id;
    if (!canonicalWorkforceId) return false;
    return (activeDirectAllocationsByWorkforceId.get(String(canonicalWorkforceId)) ?? []).some((allocation: any) => allocation.workforce_id === canonicalWorkforceId
      && String(mapping.effective_from) <= String(allocation.effective_to ?? toDate)
      && String(allocation.effective_from) <= String(mapping.effective_to ?? toDate));
  });
  if (overlappingPaymentSetup) return { rows: [] as WorkforcePayoutRow[], error: "Provider-linked and direct payment allocations overlap. Close one setup before relying on this payout estimate." };
  type ReportOnlyGroup = { kind: "unmapped" | "nil_mapped" | "conflict" | "payment_missing"; workforceId: string; rows: any[] };
  const reportOnlyGroups = new Map<string, ReportOnlyGroup>();
  for (const shipment of metricsResult.data ?? []) {
    const shipmentDate = String(shipment.work_date ?? "");
    if (shipmentDate < fromDate || shipmentDate > toDate || !normalizePayoutIdentity(shipment.provider_employee_id)) continue;
    const resolution = shipmentResolutionByRow.get(shipment) ?? resolveIndexedShipment(shipment, payoutMappingsByProviderMember);
    const nilLocation: any = locationByCode.get(normalizePayoutIdentity(String(shipment.station_code ?? "")));
    const kind = resolution.kind === "unmapped"
      ? isNilMappedActivity(String(nilLocation?.id ?? ""), String(nilLocation?.provider_id ?? ""), String(shipment.provider_employee_id ?? ""), shipmentDate) ? "nil_mapped" : "unmapped"
      : resolution.kind === "conflict"
        ? "conflict"
        : resolution.matches.some((mapping) => mapping.paymentMethodId)
          ? null
          : "payment_missing";
    if (!kind) continue;
    const groupKey = `${kind}|${shipmentIdentityKey(shipment)}|${resolution.workforceId}`;
    const group = reportOnlyGroups.get(groupKey) ?? { kind, workforceId: resolution.workforceId, rows: [] };
    group.rows.push(shipment);
    reportOnlyGroups.set(groupKey, group);
  }
  const reportOnlyRows: WorkforcePayoutRow[] = [...reportOnlyGroups.entries()].map(([groupKey, group]) => {
    const recentRows = [...group.rows].sort((left, right) => String(right.work_date ?? "").localeCompare(String(left.work_date ?? "")));
    const source = recentRows[0] ?? {};
    const namedSource = recentRows.find((row) => String(row.provider_employee_name ?? "").trim()) ?? source;
    const worker = group.kind === "payment_missing" ? workerBySource.get(group.workforceId) : null;
    const stationCode = String(source.station_code ?? "").trim();
    const location: any = locationByCode.get(normalizePayoutIdentity(stationCode));
    const providerMemberId = String(source.provider_employee_id ?? "").trim();
    const providerMemberName = String(namedSource.provider_employee_name ?? "").trim() || providerMemberId;
    const mappingStatus = group.kind === "nil_mapped" ? "Nill mapped" : group.kind === "payment_missing" ? "Mapped" : group.kind === "conflict" ? "Mapping conflict" : "ID not mapped";
    const status = group.kind === "payment_missing" ? "Payment method not allocated" : mappingStatus;
    return {
      id: `provider-report-${encodeURIComponent(groupKey)}`,
      reviewSubjectType: worker?.id ? "workforce" : undefined,
      reviewSubjectId: worker?.id ? String(worker.id) : null,
      dropxId: String(worker?.dropx_id ?? ""),
      dropxStatus: workforcePayoutDropxStatus(worker),
      name: String(worker?.full_name ?? providerMemberName),
      designation: worker ? workforceDesignation(worker) : "", designationCode: workforceDesignationCode(worker),
      providerMemberId,
      providerMemberName,
      paymentSourceIdentity: location?.id ? {
        stationId: String(location.id),
        providerIdentity: String(source.client ?? ""),
        providerMemberId
      } : undefined,
      locationId: location?.id ?? null,
      location: stationCode || "-",
      provider: String(source.client ?? "").trim() || "Provider report",
      model: "",
      paymentMethod: "",
      mappingStatus,
      paymentDetailsAvailable: false,
      workDays: 0,
      workDaysSource: "",
      history: worker?.id
        ? historyByWorkforceId.get(String(worker.id)) ?? []
        : historyByProviderMember.get(providerHistoryKey(location?.id, providerMemberId)) ?? [],
      paymentMethodBreakdown: [],
      production: 0,
      productionBreakdown: [],
      dailyBreakdown: [],
      baseAmount: 0,
      additions: 0,
      grossPayment: 0,
      deductions: 0,
      deductionBreakdown: [],
      panAadhaarStatus: "",
      netAmount: 0,
      status
    };
  });
  const directAllocationGroups = groupPayoutItemsBySubjectLocation(
    directAllocations,
    (allocation: any) => allocation.workforce_id,
    (allocation: any) => allocation.station_id
  );
  const directRows: WorkforcePayoutRow[] = directAllocationGroups.map(({ subjectId: workforceId, locationId, items: workerAllocations }) => {
    const worker = workerBySource.get(workforceId);
    const rawDailyBreakdown = workerAllocations.flatMap((allocation: any) => {
      const snapshotComponents = Array.isArray(allocation.payment_components)
        ? allocation.payment_components.filter((component: unknown): component is DirectPayComponent => Boolean(component && typeof component === "object"))
        : [];
      const components = snapshotComponents.length
        ? snapshotComponents
        : componentsByMethod.get(String(allocation.payment_method_id)) ?? [];
      const method: any = Array.isArray(allocation.payment_methods) ? allocation.payment_methods[0] : allocation.payment_methods;
      const methodId = String(allocation.payment_method_id);
      const methodName = String(method?.name ?? "-");
      const attendanceSourceKey = `direct:${String(allocation.id)}`;
      const currentComponentOrder = paymentComponentOrderMap(componentsByMethod.get(methodId) ?? []);
      const activeFrom = [fromDate, String(allocation.effective_from), String(worker?.date_of_join ?? fromDate)].sort().at(-1)!;
      const activeTo = [toDate, today(), String(allocation.effective_to ?? toDate), String(worker?.last_working_date ?? toDate)].sort()[0];
      const requiresMonthlyDayHistory = components.some((component: DirectPayComponent) =>
        directPayAttendanceBasis(component) === "days"
        && (component.calculation_type === "fixed_monthly" || /month/i.test(String(component.pay_schedule ?? ""))));
      const invalidAggregateAttendance = activeFrom <= activeTo && sourceHasInvalidAggregateAttendance(
        workforceId,
        String(allocation.station_id),
        attendanceSourceKey,
        activeFrom,
        activeTo,
        requiresMonthlyDayHistory
      );
      return activeFrom <= activeTo ? dateRange(activeFrom, activeTo).filter((date) => allocationActiveOn(allocation, date)).map((date) => {
        const replacement = absentDay(workforceId, date);
        if (replacement) return { ...absentBreakdown(date, replacement), missing: false };
        const paidAdhoc = paidWorkerDay(workforceId, String(allocation.station_id), date);
        if (paidAdhoc) return { ...paidAdhocDayBreakdown(date, paidAdhoc), missing: false };
        const captureSetting = workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, date);
        const aggregateAttendance = aggregateAttendanceForDate(workforceId, String(allocation.station_id), date, attendanceSourceKey);
        const hasImportedAttendance = hasImportedAttendanceForDate(workforceId, String(allocation.station_id), date, attendanceSourceKey);
        const hasImportedDayAttendance = hasImportedAttendance
          || aggregateAttendance?.period.attendance_basis === "days";
        const conflict = needsStationReview(workforceId,String(allocation.station_id),date);
        const calculation = directPayForDay(
          paymentValuesForDate(allocation.payment_values, components, workforceId, String(allocation.station_id), date),
          components,
          date,
          conflict ? null : attendanceForDate(workforceId, String(allocation.station_id), date),
          {
            policyHistory: paymentPolicyHistory,
            cumulativeAttendanceUnitsBefore: cumulativeDirectPayUnitsBefore(
              date,
              [String(allocation.effective_from), String(worker?.date_of_join ?? allocation.effective_from)].sort().at(-1)!,
              (candidateDate) => !paidWorkerDay(workforceId, String(allocation.station_id), candidateDate) && allocationActiveOn(allocation, candidateDate)
                ? attendanceUnitForDate(workforceId, String(allocation.station_id), candidateDate, attendanceSourceKey)
                : 0
            ),
            attendanceSource: hasImportedAttendance ? "biometric" : captureSetting.capture_method,
            attendanceInput: conflict ? undefined : aggregateAttendance?.input
          }
        );
        return {
          date,
          baseAmount: calculation.total,
          missing: conflict || calculation.missing
            || Boolean(aggregateAttendance?.issue)
            || invalidAggregateAttendance,
          lines: orderPayoutLines(calculation.lines.map((line) => ({
            code: line.code,
            label: line.label,
            componentType: "amount" as const,
            schedule: line.schedule,
            count: line.count,
            rate: line.rate,
            amount: line.amount,
            sortOrder: line.sortOrder
          })), currentComponentOrder),
          workDayUnits: calculation.attendanceUnit,
          attendanceSource: aggregateAttendance?.period.attendance_basis === "days"
            && !aggregateAttendance.issue
            ? "Bulk upload range"
            : hasImportedAttendance ? "Bulk upload" : attendanceCaptureLabel(captureSetting.capture_method),
          captureMethod: hasImportedDayAttendance ? "biometric" : captureSetting.capture_method,
          workDaysSummarySource: aggregateAttendance?.period.attendance_basis === "days" && !aggregateAttendance.issue
            ? "bulk_upload_range" as const
            : hasImportedDayAttendance ? "biometric" as const : captureSetting.capture_method,
          aggregateWorkDays: aggregateAttendance?.period.attendance_basis === "days"
            && !aggregateAttendance.issue
            && date === aggregateAttendance.settlementDate,
          attendanceRange: aggregateAttendance && date === aggregateAttendance.settlementDate
            ? {
              basis: aggregateAttendance.period.attendance_basis,
              quantity: aggregateAttendance.input.quantity,
              effectiveFrom: aggregateAttendance.period.effective_from,
              effectiveTo: aggregateAttendance.period.effective_to
            }
            : undefined,
          methodAmounts: summarizePaymentMethodAmounts([{ methodId, label: methodName, amount: calculation.total }])
        };
      }) : [];
    }).sort((left, right) => right.date.localeCompare(left.date));
    const dailyByDate = new Map<string, WorkforcePayoutRow["dailyBreakdown"][number] & { missing: boolean }>();
    for (const day of rawDailyBreakdown) {
      const current = dailyByDate.get(day.date);
      dailyByDate.set(day.date, {
        date: day.date,
        baseAmount: Math.round(((current?.baseAmount ?? 0) + day.baseAmount) * 100) / 100,
        missing: Boolean(current?.missing || day.missing),
        lines: [...(current?.lines ?? []), ...day.lines],
        workDayUnits: Math.max(current?.workDayUnits ?? 0, day.workDayUnits),
        attendanceSource: current && current.attendanceSource !== day.attendanceSource ? "Mixed" : day.attendanceSource,
        attendanceRange: current?.attendanceRange ?? day.attendanceRange,
        methodAmounts: summarizePaymentMethodAmounts([...(current?.methodAmounts ?? []).map((item) => ({ methodId: item.id, label: item.label, amount: item.amount })), ...day.methodAmounts.map((item) => ({ methodId: item.id, label: item.label, amount: item.amount }))])
      });
    }
    const dailyBreakdown = [...dailyByDate.values()].sort((left, right) => right.date.localeCompare(left.date));
    const productionBreakdown: WorkforcePayoutRow["productionBreakdown"] = summarizePayoutBreakdownLines(dailyBreakdown.flatMap((day) => day.lines));
    const baseAmount = Math.round(dailyBreakdown.reduce((sum, day) => sum + day.baseAmount, 0) * 100) / 100;
    const workDaySummary = summarizeWorkDays(rawDailyBreakdown.map((day) => ({
      date: day.date,
      attendanceUnit: day.workDayUnits,
      source: day.workDaysSummarySource ?? "shipment_data",
      aggregateRange: day.aggregateWorkDays
    })));
    const workDays = workDaySummary.workDays;
    const workDaysSource = workDaySummary.source;
    const configuredMethodAmounts = workerAllocations.map((allocation: any) => {
      const method: any = Array.isArray(allocation.payment_methods) ? allocation.payment_methods[0] : allocation.payment_methods;
      return { methodId: String(allocation.payment_method_id), label: String(method?.name ?? "-"), amount: 0 };
    });
    const paymentMethodBreakdown = summarizePaymentMethodAmounts([...configuredMethodAmounts, ...rawDailyBreakdown.flatMap((day) => day.methodAmounts.map((item) => ({ methodId: item.id, label: item.label, amount: item.amount })))]);
    const deductionBreakdown = calculateAutomaticDeductionLines(baseAmount, deductionHeads, { categoryCode: "workforce", panNumber: worker?.pan_number ?? null });
    const deductions = deductionBreakdown.reduce((sum, line) => sum + line.amount, 0);
    const panAadhaarLinked = panAadhaarLinkedByWorkforceId.has(workforceId);
    const location: any = locationId ? locationById.get(locationId) : null;
    const methodNames = paymentMethodBreakdown.map((item) => item.label);
    const payoutRow = { id: `direct-${workforceId}-${locationId || "unassigned"}`, reviewSubjectType: "workforce", reviewSubjectId: workforceId, dropxId: worker?.dropx_id ?? "", dropxStatus: workforcePayoutDropxStatus(worker), name: worker?.full_name ?? "Unlinked workforce", designation: workforceDesignation(worker), designationCode: workforceDesignationCode(worker), providerMemberId: "No provider ID", providerMemberName: "Direct allocation", locationId: locationId || null, location: String(location?.station_code ?? "-"), provider: "Direct", model: "Attendance / fixed", paymentMethod: methodNames.join(" / ") || "-", mappingStatus: "Not required", paymentDetailsAvailable: true, workDays, workDaysSource, history: historyByWorkforceId.get(workforceId) ?? [], paymentMethodBreakdown, production: productionBreakdown.reduce((sum, line) => sum + line.count, 0), productionBreakdown, dailyBreakdown: dailyBreakdown.map(({ date, baseAmount, lines, workDayUnits, attendanceSource, methodAmounts, attendanceRange }) => ({ date, baseAmount, lines, workDayUnits, attendanceSource, methodAmounts, attendanceRange })), baseAmount, additions: 0, grossPayment: baseAmount, deductions, deductionBreakdown, panAadhaarStatus: panAadhaarLinked ? "LINKED" : "NOT LINKED", netAmount: baseAmount - deductions, status: dailyBreakdown.some((day) => day.missing) ? "Configuration incomplete" : baseAmount > 0 ? "Ready for review" : "No eligible accrual" } satisfies WorkforcePayoutRow;
    payoutDeductionContextByRowId.set(payoutRow.id, { categoryCode: "workforce", panNumber: worker?.pan_number ?? null });
    return payoutRow;
  });
  const additionalFieldsResult = await readAllRows(supabaseAdmin
    .from("workforce_additional_payment_fields")
    .select("id,code,name,calculation_type,default_rate_value,is_active")
    .eq("company_id", companyId)
    .order("name")
    .order("code"));
  let additionalValuesResult: { data: any[] | null; error: { message: string } | null } = { data: [], error: null };
  let deductionValuesResult: { data: any[] | null; error: { message: string } | null } = { data: [], error: null };
  if (authorization.hasAllLocationAccess || allowed.size) {
    let additionalQuery = supabaseAdmin
      .from("workforce_additional_payment_values")
      .select("id,additional_payment_field_id,workforce_id,station_id,field_code_snapshot,field_name_snapshot,calculation_type_snapshot,input_value,rate_value,final_amount")
      .eq("company_id", companyId)
      .eq("effective_from", fromDate)
      .eq("effective_to", toDate)
      .order("created_at")
      .order("id");
    let deductionQuery = supabaseAdmin
      .from("workforce_payout_deduction_values")
      .select("id,deduction_head_id,workforce_id,station_id,head_code_snapshot,head_name_snapshot,amount,effective_from,effective_to,import_metadata")
      .eq("company_id", companyId)
      .eq("effective_from", fromDate)
      .eq("effective_to", toDate)
      .order("created_at")
      .order("id");
    if (!authorization.hasAllLocationAccess) {
      additionalQuery = additionalQuery.in("station_id", [...allowed]);
      deductionQuery = deductionQuery.in("station_id", [...allowed]);
    }
    if (scopeEnabled) {
      additionalQuery = additionalQuery.in("workforce_id", scopedWorkforceIds);
      deductionQuery = deductionQuery.in("workforce_id", scopedWorkforceIds);
    }
    [additionalValuesResult, deductionValuesResult] = await Promise.all([
      readAllRows(additionalQuery),
      readAllRows(deductionQuery)
    ]);
  }
  if (additionalFieldsResult.error || additionalValuesResult.error || deductionValuesResult.error) {
    return {
      rows: [] as WorkforcePayoutRow[],
      error: additionalFieldsResult.error?.message
        || additionalValuesResult.error?.message
        || deductionValuesResult.error?.message
        || "Unable to load payout additions and deductions."
    };
  }
  const additionalFields = (additionalFieldsResult.data ?? []) as WorkforceAdditionalPaymentField[];
  const additionalValues = (additionalValuesResult.data ?? []) as WorkforceAdditionalPaymentValue[];
  const deductionValues = (deductionValuesResult.data ?? []) as WorkforcePayoutDeductionValue[];
  const payoutValueWorkforceIds = [...new Set([...additionalValues, ...deductionValues]
    .map((value) => String(value.workforce_id))
    .filter(Boolean))];
  const canonicalWorkerById = new Map<string, any>();
  for (const worker of workerBySource.values()) if (worker?.id) canonicalWorkerById.set(String(worker.id), worker);
  const initialRows = [...providerRows, ...reportOnlyRows, ...directRows];
  const missingPayoutValueWorkerIds = payoutValueWorkforceIds.filter((id) => !canonicalWorkerById.has(id));
  const extraWorkerResults = await mapWithConcurrency(chunkedValues(missingPayoutValueWorkerIds, 100), 3, async (workforceChunk) => admin
      .from("workforce")
      .select("id,dropx_id,full_name,designation,source_profile_type,date_of_join,last_working_date,pan_number,onboarding_status,lifecycle_status,is_active,deleted_at,location_id,designations(code,name)")
      .eq("company_id", companyId)
      .in("id", workforceChunk));
  for (const extraWorkers of extraWorkerResults) {
    if (extraWorkers.error) return { rows: [] as WorkforcePayoutRow[], error: extraWorkers.error.message };
    for (const worker of extraWorkers.data ?? []) canonicalWorkerById.set(String(worker.id), worker);
  }
  const additionalGroups = groupPayoutItemsBySubjectLocation(
    additionalValues,
    (value) => value.workforce_id,
    (value) => value.station_id ?? canonicalWorkerById.get(String(value.workforce_id))?.location_id
  );
  const additionalValuesByIdentity = new Map(additionalGroups.map((group) => [
    payoutSubjectLocationKey(group.subjectId, group.locationId),
    group.items
  ]));
  const deductionGroups = groupPayoutItemsBySubjectLocation(
    deductionValues,
    (value) => value.workforce_id,
    (value) => value.station_id ?? canonicalWorkerById.get(String(value.workforce_id))?.location_id
  );
  const deductionValuesByIdentity = new Map(deductionGroups.map((group) => [
    payoutSubjectLocationKey(group.subjectId, group.locationId),
    group.items
  ]));
  const workforceDeductionContext = (workforceId: string) => {
    const worker = canonicalWorkerById.get(workforceId);
    const sourceType = String(worker?.source_profile_type ?? "");
    return {
      worker,
      categoryCode: sourceType === "contractor" ? "contractors" : sourceType === "employee" ? "employees" : "workforce",
      panNumber: worker?.pan_number ?? null
    };
  };
  const applyPayoutValues = (
    row: WorkforcePayoutRow,
    values: WorkforceAdditionalPaymentValue[],
    manualDeductions: WorkforcePayoutDeductionValue[],
    includeAutomaticDeductions = true
  ) => {
    // A setup conflict has no authoritative rate card. Do not let adjustment
    // inputs turn the diagnostic row into a payable payout.
    if (row.mappingStatus === "Payment setup conflict") return row;
    const workforceId = String(row.reviewSubjectId ?? "");
    const additionalPaymentBreakdown = workforceAdditionalPaymentLines(row.baseAmount, additionalFields, values);
    const additions = workforceAdditionalPaymentTotal(additionalPaymentBreakdown);
    const grossPayment = Math.round((row.baseAmount + Number(row.incentiveAmount ?? 0) + additions + Number.EPSILON) * 100) / 100;
    const context = resolveWorkforcePayoutDeductionContext(
      row.id,
      payoutDeductionContextByRowId,
      workforceDeductionContext(workforceId)
    );
    const deductionBreakdown = workforcePayoutDeductionLines(
      grossPayment,
      deductionHeads,
      { categoryCode: context.categoryCode, panNumber: context.panNumber },
      manualDeductions,
      { includeAutomaticDeductions }
    );
    const deductions = workforcePayoutDeductionTotal(deductionBreakdown);
    const hasAdditions = values.length > 0;
    const hasManualDeductions = manualDeductions.length > 0;
    const fallbackMethod = hasAdditions && hasManualDeductions
      ? "Payout adjustments"
      : hasAdditions
        ? "Additional payments only"
        : "Manual deductions only";
    const fallbackModel = hasAdditions && hasManualDeductions
      ? "Additional and deduction inputs"
      : hasAdditions
        ? "Global additional fields"
        : "Manual deduction inputs";
    return {
      ...row,
      paymentDetailsAvailable: row.paymentDetailsAvailable || hasAdditions || hasManualDeductions,
      paymentMethod: row.paymentMethod || fallbackMethod,
      model: row.model || fallbackModel,
      additionalPaymentBreakdown,
      additions,
      grossPayment,
      deductions,
      deductionBreakdown,
      netAmount: Math.round((grossPayment - deductions + Number.EPSILON) * 100) / 100,
      status: (hasAdditions || hasManualDeductions) && ["Payment method not allocated", "No eligible accrual", "No eligible attendance", "Awaiting production"].includes(row.status)
        ? "Ready for review"
        : row.status
    } satisfies WorkforcePayoutRow;
  };
  const applied = new Set<string>();
  const rowsWithPayoutValues = initialRows.map((row) => {
    const workforceId = String(row.reviewSubjectId ?? "");
    const identityKey = payoutSubjectLocationKey(workforceId, row.locationId);
    const values = additionalValuesByIdentity.get(identityKey) ?? [];
    const manualDeductions = deductionValuesByIdentity.get(identityKey) ?? [];
    if (!workforceId || (!values.length && !manualDeductions.length) || applied.has(identityKey)) return row;
    applied.add(identityKey);
    return applyPayoutValues(row, values, manualDeductions);
  });
  const payoutValueGroups = new Map([...additionalGroups, ...deductionGroups].map((group) => [
    payoutSubjectLocationKey(group.subjectId, group.locationId),
    { subjectId: group.subjectId, locationId: group.locationId }
  ]));
  for (const [identityKey, group] of payoutValueGroups) {
    const workforceId = group.subjectId;
    if (applied.has(identityKey)) continue;
    const worker = canonicalWorkerById.get(workforceId);
    if (!worker) continue;
    // This fallback row represents a provider-independent/direct-pay input.
    // Keep genuinely inactive profiles out of Direct Pay even when an old
    // addition or deduction still exists. Provider-mapped rows are assembled
    // above and are intentionally unaffected by this filter.
    if (!directPaymentProfileIsVisible(worker, "workforce")) continue;
    const locationId = group.locationId || null;
    const location: any = locationId ? locationById.get(locationId) : null;
    const values = additionalValuesByIdentity.get(identityKey) ?? [];
    const manualDeductions = deductionValuesByIdentity.get(identityKey) ?? [];
    const hasAdditions = values.length > 0;
    const hasManualDeductions = manualDeductions.length > 0;
    const inputLabel = hasAdditions && hasManualDeductions
      ? "Payout adjustments"
      : hasAdditions
        ? "Additional payment"
        : "Manual deduction";
    const blankRow: WorkforcePayoutRow = {
      id: `payout-input-${workforceId}-${group.locationId || "unassigned"}`,
      reviewSubjectType: "workforce",
      reviewSubjectId: workforceId,
      dropxId: String(worker.dropx_id ?? ""),
      dropxStatus: workforcePayoutDropxStatus(worker),
      name: String(worker.full_name ?? "Workforce"),
      designation: workforceDesignation(worker), designationCode: workforceDesignationCode(worker),
      providerMemberId: "No provider ID",
      providerMemberName: inputLabel,
      locationId,
      location: String(location?.station_code ?? "-"),
      provider: inputLabel,
      model: "",
      paymentMethod: "",
      mappingStatus: "Not required",
      paymentDetailsAvailable: true,
      workDays: 0,
      workDaysSource: "Not required",
      history: historyByWorkforceId.get(workforceId) ?? [],
      paymentMethodBreakdown: [],
      production: 0,
      productionBreakdown: [],
      dailyBreakdown: [],
      baseAmount: 0,
      additions: 0,
      grossPayment: 0,
      deductions: 0,
      deductionBreakdown: [],
      panAadhaarStatus: panAadhaarLinkedByWorkforceId.has(workforceId) ? "LINKED" : "NOT LINKED",
      netAmount: 0,
      status: "Ready for review"
    };
    const payoutValueRow = applyPayoutValues(blankRow, values, manualDeductions, hasAdditions);
    const manualDeductionAmount = manualDeductions.reduce((sum, value) => sum + Math.max(0, Number(value.amount) || 0), 0);
    if (payoutValueRow.additions > 0 || manualDeductionAmount > 0) {
      rowsWithPayoutValues.push(payoutValueRow);
      applied.add(identityKey);
    }
  }
  const lossPeriod = workforceLossRecoveryMonth(fromDate, toDate);
  if (lossPeriod && scope.includeLossRecoveries !== false) {
    const due = await supabaseAdmin.rpc("nl_loss_recovery_due", { p_company: companyId, p_salary_month: lossPeriod, p_target: "workforce" });
    if (due.error && !isMissingLossRecoveryFunction(due.error)) {
      return { rows: [] as WorkforcePayoutRow[], error: `Ops loss recoveries could not be loaded: ${due.error.message}` };
    }
    const dueLines=(due.error ? [] : due.data ?? []) as WorkforceLossRecoveryLine[];
    const payments: {worker_id:string;paid:number;processing:boolean}[]=[];
    if(dueLines.length) {
      const bank=await readAllRows(supabaseAdmin.from("workforce_payout_payment_items")
        .select("id,workforce_id,status,instruction_amount").eq("company_id",companyId)
        .eq("period_start",fromDate).eq("period_end",toDate).in("status",["paid","processing"]).order("id"));
      if(bank.error) return {rows:[] as WorkforcePayoutRow[],error:"Recovery could not verify unpaid bank balances."};
      for(const b of bank.data||[]) {
        let p=payments.find(p=>p.worker_id===b.workforce_id);
        if(!p) {p={worker_id:b.workforce_id,paid:0,processing:false};payments.push(p);}
        if(b.status==='paid') p.paid+=Number(b.instruction_amount);
        if(b.status==='processing') p.processing=true;
      }
    }
    applyWorkforceLossRecoveries(rowsWithPayoutValues,dueLines,payments);
  }
  if (lossPeriod && !scope.providerCostSegmentsOnly) {
    try { await applyWorkforcePaidAdvances(companyId, fromDate, toDate, rowsWithPayoutValues); }
    catch (error) { return { rows: [] as WorkforcePayoutRow[], error: error instanceof Error ? error.message : "Unable to verify advances." }; }
  }
  if (scope.includeReadiness) {
    const overlaps = workedIdCrossPay(crossPaySegments);
    for (const row of rowsWithPayoutValues) {
      if (!row.reviewSubjectId || !row.locationId) continue;
      const conflict = overlaps.get(payoutSubjectLocationKey(row.reviewSubjectId, row.locationId));
      if (conflict) row.crossStationPay = conflict;
    }
    const reports = new Map(rowsWithPayoutValues.map(row => [row.id, row]));
    for (const [key, group] of reportOnlyGroups) {
      const row = reports.get("provider-report-" + encodeURIComponent(key));
      if (!row) continue;
      row.readinessDates = [...new Set(group.rows.map(item => String(item.work_date)))].sort();
      row.reportUnits = group.rows.reduce((total, item) => total + Number(item.total_activity ?? item.total_delivery ?? 0), 0);
    }
    const pending = new Map<string, Set<string>>();
    for (const { worker, station_id, day } of stationCheck.data) {
      if (!needsStationReview(worker, station_id, day)) continue;
      const key = payoutSubjectLocationKey(worker, station_id);
      const dates = pending.get(key) ?? new Set<string>();
      dates.add(day);
      pending.set(key, dates);
    }
    for (const row of rowsWithPayoutValues) {
      if (!row.reviewSubjectId || !row.locationId || row.status !== "Configuration incomplete" && row.mappingStatus !== "Payment setup conflict") continue;
      const dates = pending.get(payoutSubjectLocationKey(row.reviewSubjectId, row.locationId));
      if (dates) row.readinessDates = [...dates].sort();
    }
  }
  return {
    rows: scopeEnabled
      ? rowsWithPayoutValues.filter((row) => scopedIdentityIds.has(String(row.reviewSubjectId ?? "")))
      : rowsWithPayoutValues,
    error: null
  };
}

