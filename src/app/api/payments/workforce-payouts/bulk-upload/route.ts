import { currentAdminAccessSurface } from "@/lib/access-surface";
import { validPayoutSelectionPeriod, PAYOUT_SELECTION_PERIOD_ERROR } from "@/lib/payout-publication-period";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { readAllRows } from "@/lib/supabase-pagination";
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  requiredAttendanceBasisForComponents,
  validateAttendanceImportBases,
  validateAttendanceImportStability,
  type AttendancePaymentSetting,
  type AttendancePaymentComponentBasis,
  type AttendanceRateOverrideBoundary,
  type EffectiveAttendanceAllocation
} from "./attendance-basis";
import {
  normalizeWorkforcePayoutCode,
  parseWorkforcePayoutWorkbook,
  payoutImportRowsOverlap,
  resolveWorkforcePayoutImportRows,
  workforcePayoutSetupFieldCodes,
  type ResolvedWorkforcePayoutImportRow,
  type WorkforcePayoutImportAdditionalField,
  type WorkforcePayoutImportDeductionHead,
  type WorkforcePayoutImportIssue,
  type WorkforcePayoutImportPaymentField,
  type WorkforcePayoutImportSetup,
  type WorkforcePayoutImportWorker
} from "@/lib/workforce-payout-import";
import { refreshWorkforcePayoutPublicationJobs } from "@/lib/workforce-payout-publication-refresh";
import { workforcePayoutImportFingerprint } from "@/lib/workforce-payout-import-fingerprint";
import { resolveRevokedPayoutFingerprint } from "@/lib/workforce-payout-reupload-fingerprint";
import { processHelperPayoutImport } from "@/lib/helper-payout-import-server";
import { loadWorkforcePayoutRows } from "@/lib/workforce-payout-loader";
import { workforcePayoutDependencyHash } from "@/lib/workforce-payout-dependency";
import { resolvePayoutRelativeActions, type RelativePayoutInput } from "@/lib/workforce-payout-relative-actions";
import { validateAttendanceImportPaidExclusionCapacity } from "@/lib/workforce-attendance-adhoc-capacity";
import { indexPaidWorkforceExclusionDayKeys, type PaidExclusionMapping } from "@/lib/workforce-paid-exclusion-days";
import { workforcePaymentMonthStart } from "@/lib/workforce-payment-policy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FILE_PATTERN = /\.(xlsx|xls|csv)$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function errorResponse(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

function payoutPageCode() {
  return currentAdminAccessSurface() === "ops" ? "ops_workforce_payouts" : "workforce_payouts";
}

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function loadReferences(companyId: string, batchFrom: string, batchTo: string) {
  if (!supabaseAdmin) throw new Error("Database configuration is unavailable.");
  const paidFrom = workforcePaymentMonthStart(batchFrom);
  const [workersResult, paymentFieldsResult, additionalFieldsResult, deductionHeadsResult, mappingsResult, allocationsResult, stationsResult, paymentOverridesResult, paymentSettingsResult, paidDaysResult] = await Promise.all([
    readAllRows(supabaseAdmin
      .from("workforce")
      .select("id,dropx_id,full_name,location_id,date_of_join,last_working_date,is_active,deleted_at,migration_state,source_profile_type,source_profile_id")
      .eq("company_id", companyId)
      .is("deleted_at", null)
      .order("id")),
    readAllRows(supabaseAdmin
      .from("payment_fields")
      .select("id,code,label,field_type,calculation_type,is_custom_production,is_active")
      .eq("company_id", companyId)
      .order("code")),
    readAllRows(supabaseAdmin
      .from("workforce_additional_payment_fields")
      .select("id,code,name,calculation_type,default_rate_value,is_active")
      .eq("company_id", companyId)
      .order("code")),
    readAllRows(supabaseAdmin
      .from("workforce_deduction_heads")
      .select("id,code,name,calculation_type,is_system,is_active")
      .eq("company_id", companyId)
      .neq("code", "ADVANCE")
      .order("code")),
    readAllRows(supabaseAdmin
      .from("field_executive_provider_mappings")
      .select("id,workforce_id,employee_id,contractor_id,field_executive_id,station_id,payment_method_id,payment_values,provider_member_id,effective_from,effective_to,status")
      .eq("company_id", companyId)
      .in("status", ["active", "closed"])
      .lte("effective_from", batchTo)
      .or(`effective_to.is.null,effective_to.gte.${batchFrom}`)
      .order("effective_from")
      .order("id")),
    readAllRows(supabaseAdmin
      .from("workforce_payment_allocations")
      .select("id,workforce_id,station_id,payment_method_id,payment_components,effective_from,effective_to,status")
      .eq("company_id", companyId)
      .in("status", ["active", "closed"])
      .lte("effective_from", batchTo)
      .or(`effective_to.is.null,effective_to.gte.${batchFrom}`)
      .order("effective_from")
      .order("id")),
    readAllRows(supabaseAdmin
      .from("stations")
      .select("id,station_code")
      .eq("company_id", companyId)
      .order("station_code")),
    readAllRows(supabaseAdmin
      .from("workforce_payment_field_overrides")
      .select("workforce_id,station_id,payment_field_id,field_code_snapshot,effective_from,effective_to")
      .eq("company_id", companyId)
      .lte("effective_from", batchTo)
      .gte("effective_to", batchFrom)
      .order("effective_from")),
    readAllRows(supabaseAdmin
      .from("workforce_payment_settings")
      .select("calculation_method,paid_off_days,work_units_per_paid_off,cap_at_monthly_amount,effective_from")
      .eq("company_id", companyId)
      .lte("effective_from", batchTo)
      .order("effective_from")),
    readAllRows(supabaseAdmin
      .from("payment_requests")
      .select("location_id,adhoc_client,adhoc_provider_employee_id,adhoc_work_date,status,adhoc_payout_policy,request_no,delivery_payout_station_ids,delivery_identity_confirmed,delivery_provider_employee_id,delivery_work_date,delivery_performer_workforce_id,delivery_performer_mode,adhoc_payout_effect,adhoc_finance_payout_effect")
      .eq("company_id", companyId)
      .or("and(source_system.eq.OPS_ADHOC_DA,adhoc_payout_policy.in.(work_day,retain_pay)),delivery_identity_confirmed.eq.true")
      .in("status", ["processed", "paid"])
      .or(`and(adhoc_work_date.gte.${paidFrom},adhoc_work_date.lte.${batchTo}),and(delivery_work_date.gte.${paidFrom},delivery_work_date.lte.${batchTo})`))
  ]);
  const initialError = workersResult.error?.message
    || paymentFieldsResult.error?.message
    || additionalFieldsResult.error?.message
    || deductionHeadsResult.error?.message
    || mappingsResult.error?.message
    || allocationsResult.error?.message
    || stationsResult.error?.message
    || paymentOverridesResult.error?.message
    || paymentSettingsResult.error?.message
    || paidDaysResult.error?.message;
  if (initialError) throw new Error(initialError);

  const paymentFields: WorkforcePayoutImportPaymentField[] = (paymentFieldsResult.data ?? []).map((field: any) => ({
    id: String(field.id),
    code: normalizeWorkforcePayoutCode(field.code),
    label: String(field.label ?? field.code ?? ""),
    fieldType: field.field_type === "production" ? "production" : "amount",
    calculationType: field.calculation_type ? String(field.calculation_type) : null,
    isCustomProduction: Boolean(field.is_custom_production),
    isActive: Boolean(field.is_active)
  }));
  const fieldCodeById = new Map(paymentFields.map((field) => [field.id, field.code]));
  const methodIds = [...new Set([...(mappingsResult.data ?? []), ...(allocationsResult.data ?? [])]
    .map((row: any) => String(row.payment_method_id ?? ""))
    .filter(Boolean))];
  const componentsResult = methodIds.length
    ? await readAllRows(supabaseAdmin
      .from("payment_method_components")
      .select("payment_method_id,payment_field_id,component_code,component_type,pay_schedule,is_active,payment_fields(field_type,pay_schedule,calculation_type,calculation_source)")
      .eq("company_id", companyId)
      .eq("is_active", true)
      .in("payment_method_id", methodIds)
      .order("payment_method_id")
      .order("id"))
    : { data: [], error: null };
  if (componentsResult.error) throw new Error(componentsResult.error.message);

  const codesByMethod = new Map<string, string[]>();
  const attendanceComponentsByMethod = new Map<string, AttendancePaymentComponentBasis[]>();
  for (const component of componentsResult.data ?? []) {
    const methodId = String(component.payment_method_id ?? "");
    if (!methodId) continue;
    const paymentField: any = Array.isArray(component.payment_fields)
      ? component.payment_fields[0]
      : component.payment_fields;
    const code = fieldCodeById.get(String(component.payment_field_id ?? ""))
      ?? normalizeWorkforcePayoutCode(component.component_code);
    attendanceComponentsByMethod.set(methodId, [
      ...(attendanceComponentsByMethod.get(methodId) ?? []),
      {
        componentType: paymentField?.field_type ?? component.component_type,
        calculationSource: paymentField?.calculation_source,
        paySchedule: paymentField?.pay_schedule ?? component.pay_schedule,
        calculationType: paymentField?.calculation_type,
        paymentFieldId: String(component.payment_field_id ?? ""),
        fieldCode: code
      }
    ]);
    if (!code) continue;
    codesByMethod.set(methodId, [...new Set([...(codesByMethod.get(methodId) ?? []), code])]);
  }

  const canonicalWorkforceByIdentity = new Map<string, string>();
  for (const worker of workersResult.data ?? []) {
    const workerId = String(worker.id ?? "");
    if (!workerId) continue;
    canonicalWorkforceByIdentity.set(`workforce:${workerId}`, workerId);
    const sourceProfileId = String(worker.source_profile_id ?? "");
    const sourceProfileType = String(worker.source_profile_type ?? "");
    if (sourceProfileId && ["employee", "contractor", "field_executive"].includes(sourceProfileType)) {
      canonicalWorkforceByIdentity.set(`${sourceProfileType}:${sourceProfileId}`, workerId);
    }
  }

  function canonicalMappingWorkforceId(mapping: any) {
    const directId = String(mapping.workforce_id ?? "");
    if (directId) return canonicalWorkforceByIdentity.get(`workforce:${directId}`) ?? "";
    for (const profileType of ["employee", "contractor", "field_executive"] as const) {
      const sourceId = String(mapping[`${profileType}_id`] ?? "");
      if (sourceId) return canonicalWorkforceByIdentity.get(`${profileType}:${sourceId}`) ?? "";
    }
    return "";
  }

  const attendanceAllocations: EffectiveAttendanceAllocation[] = [];
  const setups: WorkforcePayoutImportSetup[] = (mappingsResult.data ?? []).flatMap((mapping: any) => {
    const workforceId = canonicalMappingWorkforceId(mapping);
    if (!workforceId) return [];
    const methodId = String(mapping.payment_method_id ?? "");
    attendanceAllocations.push({
      sourceId: `provider:${String(mapping.id ?? "")}`,
      workforceId,
      locationId: mapping.station_id ? String(mapping.station_id) : null,
      effectiveFrom: String(mapping.effective_from),
      effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null,
      requiredBasis: requiredAttendanceBasisForComponents(attendanceComponentsByMethod.get(methodId) ?? []),
      components: attendanceComponentsByMethod.get(methodId) ?? []
    });
    return [{
      workforceId,
      locationId: mapping.station_id ? String(mapping.station_id) : null,
      effectiveFrom: String(mapping.effective_from),
      effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null,
      fieldCodes: workforcePayoutSetupFieldCodes(
        codesByMethod.get(methodId) ?? [],
        mapping.payment_values
      )
    }];
  });
  for (const allocation of allocationsResult.data ?? []) {
    const snapshot = Array.isArray(allocation.payment_components) ? allocation.payment_components : [];
    const snapshotCodes: string[] = snapshot
      .map((component: any) => normalizeWorkforcePayoutCode(component?.component_code))
      .filter((code: string) => Boolean(code));
    setups.push({
      workforceId: String(allocation.workforce_id ?? ""),
      locationId: allocation.station_id ? String(allocation.station_id) : null,
      effectiveFrom: String(allocation.effective_from),
      effectiveTo: allocation.effective_to ? String(allocation.effective_to) : null,
      // A direct allocation is an immutable payment snapshot. Never infer fields
      // from the live method because the master may have changed since it was saved.
      fieldCodes: [...new Set(snapshotCodes)]
    });
    const attendanceComponents = snapshot.map((component: any) => ({
      componentType: component?.component_type,
      calculationSource: component?.calculation_source,
      paySchedule: component?.pay_schedule,
      calculationType: component?.calculation_type,
      paymentFieldId: component?.payment_field_id,
      fieldCode: normalizeWorkforcePayoutCode(component?.component_code)
    }));
    attendanceAllocations.push({
      sourceId: `direct:${String(allocation.id ?? "")}`,
      workforceId: String(allocation.workforce_id ?? ""),
      locationId: allocation.station_id ? String(allocation.station_id) : null,
      effectiveFrom: String(allocation.effective_from),
      effectiveTo: allocation.effective_to ? String(allocation.effective_to) : null,
      requiredBasis: requiredAttendanceBasisForComponents(attendanceComponents),
      components: attendanceComponents
    });
  }

  const workers: WorkforcePayoutImportWorker[] = (workersResult.data ?? [])
    .filter((worker: any) => String(worker.migration_state ?? "") !== "reclassified")
    .map((worker: any) => ({
      id: String(worker.id),
      dropxId: worker.dropx_id ? String(worker.dropx_id) : null,
      fullName: String(worker.full_name ?? worker.dropx_id ?? "Workforce member"),
      locationId: worker.location_id ? String(worker.location_id) : null,
      dateOfJoin: worker.date_of_join ? String(worker.date_of_join) : null,
      lastWorkingDate: worker.last_working_date ? String(worker.last_working_date) : null,
      isActive: Boolean(worker.is_active)
    }));
  const additionalFields: WorkforcePayoutImportAdditionalField[] = (additionalFieldsResult.data ?? []).map((field: any) => ({
    id: String(field.id),
    code: normalizeWorkforcePayoutCode(field.code),
    name: String(field.name ?? field.code ?? ""),
    calculationType: String(field.calculation_type) as WorkforcePayoutImportAdditionalField["calculationType"],
    defaultRateValue: field.default_rate_value === null ? null : Number(field.default_rate_value),
    isActive: Boolean(field.is_active)
  }));
  const deductionHeads: WorkforcePayoutImportDeductionHead[] = (deductionHeadsResult.data ?? []).map((head: any) => ({
    id: String(head.id),
    code: normalizeWorkforcePayoutCode(head.code),
    name: String(head.name ?? head.code ?? ""),
    calculationType: String(head.calculation_type) as WorkforcePayoutImportDeductionHead["calculationType"],
    isSystem: Boolean(head.is_system),
    isActive: Boolean(head.is_active)
  }));
  const locations = (stationsResult.data ?? []).map((station: any) => ({
    id: String(station.id),
    code: normalizeWorkforcePayoutCode(station.station_code)
  })).filter((station) => station.id && station.code);
  const paymentFieldOverrides: AttendanceRateOverrideBoundary[] = (paymentOverridesResult.data ?? []).map((override: any) => ({
    workforceId: String(override.workforce_id ?? ""),
    locationId: String(override.station_id ?? ""),
    paymentFieldId: String(override.payment_field_id ?? ""),
    fieldCode: normalizeWorkforcePayoutCode(override.field_code_snapshot),
    effectiveFrom: String(override.effective_from ?? ""),
    effectiveTo: String(override.effective_to ?? "")
  }));
  const paymentSettings: AttendancePaymentSetting[] = (paymentSettingsResult.data ?? []).map((setting: any) => ({
    effectiveFrom: String(setting.effective_from ?? ""),
    calculationMethod: String(setting.calculation_method ?? "calendar_days"),
    paidOffDays: Number(setting.paid_off_days ?? 4),
    workUnitsPerPaidOff: Number(setting.work_units_per_paid_off ?? 6),
    capAtMonthlyAmount: setting.cap_at_monthly_amount !== false
  }));
  const paidExclusionMappings: PaidExclusionMapping[] = (mappingsResult.data ?? []).flatMap((mapping: any) => {
    const workforceId = canonicalMappingWorkforceId(mapping);
    const stationId = mapping.station_id ? String(mapping.station_id) : "";
    const providerMemberId = String(mapping.provider_member_id ?? "");
    if (!workforceId || !stationId || !providerMemberId) return [];
    return [{
      workforceId,
      stationId,
      providerMemberId,
      effectiveFrom: String(mapping.effective_from),
      effectiveTo: mapping.effective_to ? String(mapping.effective_to) : null
    }];
  });
  let paidExclusionDayKeys = new Set<string>();
  try {
    paidExclusionDayKeys = indexPaidWorkforceExclusionDayKeys(paidDaysResult.data ?? [], paidExclusionMappings);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Unable to verify paid ad hoc exclusions for attendance capacity.");
  }
  return {
    workers,
    paymentFields,
    additionalFields,
    deductionHeads,
    setups,
    locations,
    attendanceAllocations,
    paymentFieldOverrides,
    paymentSettings,
    paidExclusionDayKeys
  };
}

async function appendDatabaseIssues(
  companyId: string,
  batchFrom: string,
  batchTo: string,
  fileSha256: string,
  rows: ResolvedWorkforcePayoutImportRow[],
  issues: WorkforcePayoutImportIssue[]
) {
  if (!supabaseAdmin) return;
  const [priorResult, attendanceOverridesResult, attendanceValuesResult, paymentOverridesResult, additionalValuesResult, deductionValuesResult] = await Promise.all([
    supabaseAdmin
      .from("workforce_payout_import_batches")
      .select("id")
      .eq("company_id", companyId)
      .eq("effective_from", batchFrom)
      .eq("effective_to", batchTo)
      .eq("file_sha256", fileSha256)
      .eq("status", "committed")
      .maybeSingle(),
    readAllRows(supabaseAdmin
      .from("workforce_payout_attendance_overrides")
      .select("workforce_id,station_id,work_date")
      .eq("company_id", companyId)
      .gte("work_date", batchFrom)
      .lte("work_date", batchTo)
      .order("work_date")),
    readAllRows(supabaseAdmin
      .from("workforce_payout_attendance_values")
      .select("workforce_id,station_id,attendance_basis,effective_from,effective_to")
      .eq("company_id", companyId)
      .lte("effective_from", batchTo)
      .gte("effective_to", batchFrom)
      .order("effective_from")),
    readAllRows(supabaseAdmin
      .from("workforce_payment_field_overrides")
      .select("workforce_id,station_id,payment_field_id,effective_from,effective_to")
      .eq("company_id", companyId)
      .lte("effective_from", batchTo)
      .gte("effective_to", batchFrom)
      .order("effective_from")),
    readAllRows(supabaseAdmin
      .from("workforce_additional_payment_values")
      .select("workforce_id,station_id,additional_payment_field_id,effective_from,effective_to")
      .eq("company_id", companyId)
      .lte("effective_from", batchTo)
      .gte("effective_to", batchFrom)
      .order("effective_from")),
    readAllRows(supabaseAdmin
      .from("workforce_payout_deduction_values")
      .select("workforce_id,station_id,deduction_head_id,effective_from,effective_to")
      .eq("company_id", companyId)
      .lte("effective_from", batchTo)
      .gte("effective_to", batchFrom)
      .order("effective_from"))
  ]);
  const error = priorResult.error?.message || attendanceOverridesResult.error?.message
    || attendanceValuesResult.error?.message
    || paymentOverridesResult.error?.message || additionalValuesResult.error?.message
    || deductionValuesResult.error?.message;
  if (error) throw new Error(error);
  if (priorResult.data) {
    issues.push({ rowNumber: null, dropxId: null, message: "This exact workbook was already imported for the selected payout period." });
  }

  const existingPayment = (paymentOverridesResult.data ?? []).map((item: any) => ({
    workforceId: String(item.workforce_id),
    stationId: item.station_id ? String(item.station_id) : null,
    fieldId: String(item.payment_field_id),
    effectiveFrom: String(item.effective_from),
    effectiveTo: String(item.effective_to)
  }));
  const existingAdditional = (additionalValuesResult.data ?? []).map((item: any) => ({
    workforceId: String(item.workforce_id),
    stationId: item.station_id ? String(item.station_id) : null,
    fieldId: String(item.additional_payment_field_id),
    effectiveFrom: String(item.effective_from),
    effectiveTo: String(item.effective_to)
  }));
  const existingDeductions = (deductionValuesResult.data ?? []).map((item: any) => ({
    workforceId: String(item.workforce_id),
    stationId: item.station_id ? String(item.station_id) : null,
    fieldId: String(item.deduction_head_id),
    effectiveFrom: String(item.effective_from),
    effectiveTo: String(item.effective_to)
  }));
  const existingAttendance = (attendanceOverridesResult.data ?? []).map((item: any) => ({
    workforceId: String(item.workforce_id),
    stationId: item.station_id ? String(item.station_id) : null,
    workDate: String(item.work_date)
  }));
  const existingAttendanceValues = (attendanceValuesResult.data ?? []).map((item: any) => ({
    workforceId: String(item.workforce_id),
    stationId: item.station_id ? String(item.station_id) : null,
    attendanceBasis: String(item.attendance_basis ?? ""),
    effectiveFrom: String(item.effective_from),
    effectiveTo: String(item.effective_to)
  }));
  for (const row of rows) {
    if (row.inputType === "ATTENDANCE") {
      const partialAttendanceValue = existingAttendanceValues.find((item) =>
        item.workforceId === row.workforceId
        && item.stationId === row.locationId
        && item.effectiveFrom <= row.effectiveTo
        && item.effectiveTo >= row.effectiveFrom
        && (item.effectiveFrom !== row.effectiveFrom || item.effectiveTo !== row.effectiveTo));
      if (partialAttendanceValue) {
        issues.push({
          rowNumber: row.rowNumber,
          dropxId: row.dropxId,
          message: `This attendance range partially overlaps the stored ${partialAttendanceValue.effectiveFrom} to ${partialAttendanceValue.effectiveTo} ${partialAttendanceValue.attendanceBasis} value. Split the row or clear the existing exact period first.`
        });
      }
      continue;
    }
    const existing = row.inputType === "PAYMENT_FIELD_VALUE" ? existingPayment
      : row.inputType === "ADDITIONAL_PAYMENT" ? existingAdditional
        : row.inputType === "DEDUCTION" ? existingDeductions
        : [];
    if (existing.some((item) => payoutImportRowsOverlap(row, item)
      && (item.effectiveFrom !== row.effectiveFrom || item.effectiveTo !== row.effectiveTo))) {
      issues.push({
        rowNumber: row.rowNumber,
        dropxId: row.dropxId,
        message: "This row partially overlaps an existing value. Use its exact period or clear the existing value first."
      });
    }
    if (row.inputType === "ADDITIONAL_PAYMENT" && existing.some((item) =>
      item.workforceId === row.workforceId
      && item.fieldId === row.additionalPaymentFieldId
      && item.effectiveFrom === row.effectiveFrom
      && item.effectiveTo === row.effectiveTo
      && item.stationId !== row.locationId)) {
      issues.push({
        rowNumber: row.rowNumber,
        dropxId: row.dropxId,
        message: "This additional payment period already belongs to another location. Clear it from that location first."
      });
    }
    if (row.inputType === "DEDUCTION" && existing.some((item) =>
      item.workforceId === row.workforceId
      && item.fieldId === row.deductionHeadId
      && item.effectiveFrom === row.effectiveFrom
      && item.effectiveTo === row.effectiveTo
      && item.stationId !== row.locationId)) {
      issues.push({
        rowNumber: row.rowNumber,
        dropxId: row.dropxId,
        message: "This deduction period already belongs to another location. Clear it from that location first."
      });
    }
  }
}

function rpcRows(rows: RelativePayoutInput[]) {
  return rows.map((row) => ({
    row_number: row.rowNumber,
    action: row.action,
    requested_action: row.requestedAction,
    previous_value: row.previousValue,
    entered_value: row.enteredValue,
    dropx_id: row.dropxId,
    input_type: row.inputType,
    field_code: row.fieldCode || null,
    workforce_id: row.workforceId,
    station_id: row.locationId,
    payment_field_id: row.paymentFieldId,
    additional_payment_field_id: row.additionalPaymentFieldId,
    deduction_head_id: row.deductionHeadId,
    effective_from: row.effectiveFrom,
    effective_to: row.effectiveTo,
    numeric_value: row.numericValue,
    rate_value: row.rateValue ?? null,
    text_value: row.inputType === "ATTENDANCE" ? null : row.textValue,
    work_minutes: row.inputType === "ATTENDANCE" ? null : row.workMinutes,
    remark: row.remark || null
  }));
}

export async function POST(request: Request) {
  const publicationRefreshDeadlineAtMs = Date.now() + (maxDuration - 60) * 1000;
  try {
    if (!sameOrigin(request)) return errorResponse("Invalid request origin.", 403);
    const authorization = await getAuthorization();
    if (!authorization) return errorResponse("Sign in to use payout imports.", 401);
    const pageCode = payoutPageCode();
    if (!hasPermission(authorization, pageCode, "edit")) {
      return errorResponse("Payout edit access is required to preview or apply a bulk upload.", 403);
    }
    if (!supabaseAdmin) return errorResponse("Database configuration is unavailable.", 503);
    const companyId = requireCompanyId(authorization);
    const form = await request.formData();
    if (!validPayoutSelectionPeriod(String(form.get("effective_from") ?? ""), String(form.get("effective_to") ?? "")))
      return errorResponse(PAYOUT_SELECTION_PERIOD_ERROR, 400);
    const audience = String(form.get("audience") ?? "workforce").trim().toLowerCase();
    if (audience === "helpers") {
      return processHelperPayoutImport({ authorization, companyId, form });
    }
    if (audience !== "workforce") return errorResponse("Payout audience is not supported.", 400);
    const mode = String(form.get("mode") ?? "preview");
    const batchFrom = String(form.get("effective_from") ?? "");
    const batchTo = String(form.get("effective_to") ?? "");
    const inputSource = String(form.get("input_source") ?? "workbook").trim().toLowerCase();
    const manualOperationId = String(form.get("manual_operation_id") ?? "").trim();
    const file = form.get("file");
    if (mode !== "preview" && mode !== "commit") return errorResponse("Select preview or commit mode.", 400);
    if (inputSource !== "workbook" && inputSource !== "manual") return errorResponse("Payout input source is not supported.", 400);
    if (inputSource === "manual" && !UUID_PATTERN.test(manualOperationId)) {
      return errorResponse("The manual payout edit session is invalid. Close the editor and try again.", 400);
    }
    if (inputSource !== "manual" && manualOperationId) return errorResponse("Manual operation ID is valid only for manual payout edits.", 400);
    if (!(file instanceof File) || !file.name || !file.size) return errorResponse("Choose a payout input workbook.", 400);
    if (!FILE_PATTERN.test(file.name)) return errorResponse("Upload an Excel or CSV workbook.", 400);
    if (file.size > MAX_FILE_BYTES) return errorResponse("The workbook must be 5 MB or smaller.", 413);

    const bytes = new Uint8Array(await file.arrayBuffer());
    const originalFingerprint = workforcePayoutImportFingerprint(
      bytes,
      inputSource === "manual" ? manualOperationId : null
    );
    const fileSha256 = await resolveRevokedPayoutFingerprint(originalFingerprint, async fingerprint => {
      const batch = await supabaseAdmin!.rpc("workforce_payout_import_replay_state", {
        p_company: companyId, p_from: batchFrom, p_to: batchTo, p_fingerprint: fingerprint
      });
      if (batch.error) throw new Error("Unable to verify the previous upload. Please retry before submitting.");
      if (!batch.data) return null;
      return { id: batch.data.id, revoked: Boolean(batch.data.revoked), excludedAttendanceOnly: Boolean(batch.data.excludedAttendanceOnly) };
    });
    let parsed;
    try {
      parsed = parseWorkforcePayoutWorkbook(bytes, { batchFrom, batchTo });
    } catch (error) {
      return errorResponse(error instanceof Error ? error.message : "The workbook could not be read.", 400);
    }
    if (mode === "commit" && inputSource === "manual") {
      const replay = await supabaseAdmin
        .from("workforce_payout_import_batches")
        .select("id,row_count")
        .eq("company_id", companyId)
        .eq("effective_from", batchFrom)
        .eq("effective_to", batchTo)
        .eq("file_sha256", fileSha256)
        .eq("status", "committed")
        .maybeSingle();
      if (replay.error) throw new Error(replay.error.message);
      if (replay.data) {
        const replayedRows = Number(replay.data.row_count ?? parsed.rows.length);
        return Response.json({
          fileName: file.name,
          fileSha256,
          effectiveFrom: batchFrom,
          effectiveTo: batchTo,
          totalRows: replayedRows,
          matchedRows: replayedRows,
          canCommit: true,
          issues: [],
          counts: Object.fromEntries(["ATTENDANCE", "PRODUCTION_UNITS", "PAYMENT_FIELD_VALUE", "ADDITIONAL_PAYMENT", "DEDUCTION"]
            .map((type) => [type, parsed.rows.filter((row) => row.inputType === type).length])),
          rows: [],
          importId: String(replay.data.id),
          replayed: true,
          warnings: [],
          message: `${replayedRows} payout input row${replayedRows === 1 ? " was" : "s were"} already applied; the retry was accepted safely.`
        }, { headers: { "Cache-Control": "private, no-store" } });
      }
    }
    const references = await loadReferences(companyId, batchFrom, batchTo);
    const allowedLocationIds = authorization.hasAllLocationAccess || isCompanyOwner(authorization)
      ? null
      : new Set(authorization.locationScopeIds);
    const resolved = resolveWorkforcePayoutImportRows(parsed, { ...references, allowedLocationIds });
    const issues = [...resolved.issues];
    let inputActionSnapshot: string | undefined;
    let actionRows: RelativePayoutInput[] = resolved.rows;
    const hasRelativeActions = resolved.rows.some(row => row.action === "ADDITION" || row.action === "REDUCTION");
    if (hasRelativeActions && !issues.length) {
      const before = await workforcePayoutDependencyHash(companyId, batchFrom, batchTo);
      if (before.error || !before.hash) throw Error(before.error || "Payout version is unavailable.");
      if (mode === "commit" && form.get("input_action_snapshot") !== before.hash)
        return errorResponse("Payout inputs changed after validation. Preview again before applying Addition or Reduction.", 409);
      const calculated = await loadWorkforcePayoutRows(companyId, authorization, batchFrom, batchTo, {
        workforceIds: [...new Set(resolved.rows.map(row => row.workforceId))], includeLossRecoveries: false
      });
      if (calculated.error) throw Error(calculated.error);
      const relative = resolvePayoutRelativeActions(resolved.rows, calculated.rows);
      actionRows = relative.rows;
      issues.push(...relative.issues);
      const attendancePolicy = new Map<string, boolean>();
      for (const row of actionRows.filter(row => row.requestedAction)) {
        if (row.inputType === "ATTENDANCE") {
          const month = row.effectiveFrom.slice(0, 7);
          if (!attendancePolicy.has(month)) {
            const allowed = await supabaseAdmin.rpc("workforce_manual_attendance_allowed", { p_company: companyId, p_date: row.effectiveFrom });
            if (allowed.error) throw Error(allowed.error.message);
            attendancePolicy.set(month, Boolean(allowed.data));
          }
          if (!attendancePolicy.get(month)) issues.push({ rowNumber: row.rowNumber, dropxId: row.dropxId, message: "Manual attendance is excluded for this period by the company policy. Addition or Reduction would not affect the payout." });
        }
        const field = references.additionalFields.find(field => field.id === row.additionalPaymentFieldId);
        if (row.inputType === "ADDITIONAL_PAYMENT" && field?.calculationType === "units_x_rate" && row.rateValue == null) {
          row.rateValue = field.defaultRateValue;
          if (row.rateValue == null) issues.push({ rowNumber: row.rowNumber, dropxId: row.dropxId, message: "Supply RATE: no current or default rate exists for this additional payment." });
        }
      }
      const after = await workforcePayoutDependencyHash(companyId, batchFrom, batchTo);
      if (after.error || after.hash !== before.hash) return errorResponse("Payout inputs changed while calculating the preview. Validate again.", 409);
      inputActionSnapshot = before.hash;
    }
    issues.push(...validateAttendanceImportBases(actionRows, references.attendanceAllocations));
    issues.push(...validateAttendanceImportStability(
      actionRows,
      references.attendanceAllocations,
      references.paymentFieldOverrides,
      references.paymentSettings
    ));
    issues.push(...validateAttendanceImportPaidExclusionCapacity(actionRows, references.paidExclusionDayKeys));
    await appendDatabaseIssues(companyId, batchFrom, batchTo, fileSha256, actionRows, issues);

    const preview = {
      inputActionSnapshot,
      fileName: file.name,
      fileSha256,
      effectiveFrom: batchFrom,
      effectiveTo: batchTo,
      totalRows: parsed.rows.length,
      matchedRows: resolved.rows.length,
      canCommit: issues.length === 0,
      issues,
      counts: Object.fromEntries(["ATTENDANCE", "PRODUCTION_UNITS", "PAYMENT_FIELD_VALUE", "ADDITIONAL_PAYMENT", "DEDUCTION"]
        .map((type) => [type, parsed.rows.filter((row) => row.inputType === type).length])),
      rows: actionRows.slice(0, 50).map((row) => ({
        rowNumber: row.rowNumber,
        action: row.requestedAction ?? row.action,
        previousValue: row.previousValue,
        enteredValue: row.enteredValue,
        dropxId: row.dropxId,
        fullName: row.fullName,
        inputType: row.inputType,
        fieldCode: row.fieldCode,
        locationCode: row.locationCode || references.locations.find((location) => location.id === row.locationId)?.code || "",
        effectiveDate: row.effectiveDate || row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        value: row.numericValue ?? row.textValue,
        locationId: row.locationId
      })),
      matchRule: "Canonical company Workforce DROPX_ID only"
    };
    if (mode === "preview") {
      return Response.json(preview, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (issues.length) {
      return Response.json(
        { ...preview, error: "Resolve every blocked row and preview the workbook again before importing." },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      );
    }

    const applied = await supabaseAdmin.rpc(hasRelativeActions ? "workforce_apply_relative_payout_import" : "workforce_apply_payout_import_with_review_reopen", {
      p_company_id: companyId,
      p_effective_from: batchFrom,
      p_effective_to: batchTo,
      p_file_name: file.name.slice(0, 240),
      p_file_sha256: fileSha256,
      p_rows: rpcRows(actionRows),
      ...(hasRelativeActions ? { p_expected_hash: inputActionSnapshot } : {}),
      p_actor_user_id: authorization.userId,
      p_allowed_location_ids: allowedLocationIds ? [...allowedLocationIds] : null
    });
    if (applied.error) {
      const conflict = /already imported|overlap|approved|paid|cancelled|review|notification|sending|processing/i.test(applied.error.message);
      return errorResponse(applied.error.message, conflict ? 409 : 400);
    }
    const importId = String(applied.data);
    const publicationRefresh = await refreshWorkforcePayoutPublicationJobs({
      authorization,
      batchId: importId,
      companyId,
      deadlineAtMs: publicationRefreshDeadlineAtMs,
      limit: 100
    });
    const remainingRefreshJobs = await supabaseAdmin
      .from("workforce_payout_publication_refresh_jobs")
      .select("id,status,next_attempt_at,last_error,claim_attempts,max_attempts")
      .eq("company_id", companyId)
      .eq("input_batch_id", importId)
      .neq("status", "completed");
    const warnings = publicationRefresh.warnings.map((warning) => ({ message: warning.message }));
    const remainingRows = remainingRefreshJobs.data ?? [];
    const remainingQueued = remainingRows.filter((job) => job.status === "pending" || job.status === "processing").length;
    const deadLettered = remainingRows.filter((job) => job.status === "failed").length;
    if (remainingRefreshJobs.error) {
      warnings.push({ message: `Payout inputs were saved, but publication refresh status is unavailable: ${remainingRefreshJobs.error.message}` });
    } else {
      if (remainingQueued > 0) {
        warnings.push({ message: `${remainingQueued} published payout update${remainingQueued === 1 ? " remains" : "s remain"} queued with automatic retry.` });
      }
      if (deadLettered > 0) {
        warnings.push({ message: `${deadLettered} published payout update${deadLettered === 1 ? " requires" : "s require"} operator attention after exhausting automatic retries.` });
      }
    }
    return Response.json({
      ...preview,
      canCommit: false,
      importId,
      publicationRevisions: publicationRefresh.published,
      publicationRefresh: {
        ...publicationRefresh,
        remainingQueued,
        deadLettered
      },
      warnings,
      message: `${parsed.rows.length} payout input row${parsed.rows.length === 1 ? " was" : "s were"} imported atomically.${publicationRefresh.published ? ` ${publicationRefresh.published} published payout revision${publicationRefresh.published === 1 ? " was" : "s were"} refreshed in DropX One.` : ""}`
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error instanceof Error ? error.message : "Unable to process the payout workbook.", 500);
  }
}
