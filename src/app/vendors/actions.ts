"use server";

import { randomInt, createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePagePermission, type AuthorizationContext } from "@/lib/authorization";
import { requireCompanyId, withCompany } from "@/lib/company-scope";
import { sendPaymentNotification } from "@/lib/payment-email-notifications";
import { validatePaymentFile } from "@/lib/payment-file-types";
import { loadApprovalSteps, resolveInitialApprovalTarget } from "@/lib/payment-approval-steps";
import { initialStageStatus } from "@/lib/payment-stage-policy";
import { insertPaymentApprovalLog } from "@/app/payments/approvals/actions";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { dateRange, nextVendorPeriod } from "@/lib/vendor-billing";
import { calculateVendorStatement, vendorInvoiceAmounts, type VendorSources } from "@/lib/vendor-statement";

function assertLocation(authorization: AuthorizationContext, locationId: string) {
  if (authorization.readOnly || authorization.isPreview || (!authorization.hasAllLocationAccess && !authorization.locationScopeIds.includes(locationId))) throw new Error("You cannot update vendors for this station.");
}

async function statementSources(companyId: string, contractId: string, start: string, end: string) {
  const result = await supabaseAdmin!.rpc("vendor_statement_sources", { p_company: companyId, p_contract: contractId, p_start: start, p_end: end });
  if (result.error) throw new Error(result.error.message);
  return result.data as VendorSources;
}

const sections = new Set(["overview", "register", "van", "security", "housekeeping", "pest", "contracts", "master"]);

function clean(value: FormDataEntryValue | null) {
  return String(value ?? "").trim();
}

function required(value: FormDataEntryValue | null, label: string) {
  const result = clean(value);
  if (!result) throw new Error(`${label} is required.`);
  return result;
}

function numeric(value: FormDataEntryValue | null, label: string) {
  const result = Number(required(value, label));
  if (!Number.isFinite(result) || result < 0) throw new Error(`${label} must be zero or higher.`);
  return result;
}

function sectionOf(formData: FormData, fallback = "overview") {
  const value = clean(formData.get("return_section"));
  return sections.has(value) ? value : fallback;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The vendor update could not be completed.";
}

function flash(section: string, values: { error?: string; notice?: string }): never {
  const params = new URLSearchParams({ section, ...values });
  redirect(`/vendors?${params.toString()}`);
}

async function execute(section: string, operation: () => Promise<string>) {
  let notice: string;
  try {
    notice = await operation();
  } catch (error) {
    flash(section, { error: errorMessage(error) });
  }
  revalidatePath("/vendors");
  flash(section, { notice });
}

function categoryCode(value: FormDataEntryValue | null) {
  const code = required(value, "Category code").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (code.length < 3 || code.length > 40) throw new Error("Category code must contain 3 to 40 letters or numbers.");
  return code;
}

function allowedMonths(formData: FormData) {
  const months = [...new Set(formData.getAll("allowed_payout_months").map(Number).filter((value) => [1, 3, 6, 12].includes(value)))];
  if (!months.length) throw new Error("Select at least one payout frequency.");
  return months;
}

export async function saveVendorCategory(formData: FormData) {
  const section = sectionOf(formData, "master");
  return execute(section, async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
    const operatingModel = required(formData.get("operating_model"), "Operating model");
    if (!["fleet_attendance", "biometric_attendance", "fixed_contract"].includes(operatingModel)) throw new Error("Operating model is invalid.");
    const code = categoryCode(formData.get("code"));
    const paymentHeadId = clean(formData.get("payment_head_id")) || null;
    if (paymentHeadId) {
      const head = await supabaseAdmin.from("payment_heads").select("id").eq("company_id", companyId).eq("id", paymentHeadId).eq("is_active", true).maybeSingle();
      if (head.error || !head.data) throw new Error("Select an active payment head from this company.");
    }
    const payload = withCompany({
      code,
      name: required(formData.get("name"), "Category name"),
      operating_model: operatingModel,
      allowed_payout_months: allowedMonths(formData),
      requires_invoice: clean(formData.get("requires_invoice")) === "on",
      requires_verified_bank: true,
      payment_head_id: paymentHeadId,
      absence_policy: operatingModel === "fixed_contract" ? "not_applicable" : "missing_mark_absent",
      is_active: clean(formData.get("is_active")) !== "false",
      sort_order: Number(clean(formData.get("sort_order")) || "100"),
      updated_by: authorization.userId
    }, companyId);
    const existingId = clean(formData.get("id"));
    const result = existingId
      ? await supabaseAdmin.from("vendor_service_categories").update(payload).eq("company_id", companyId).eq("id", existingId)
      : await supabaseAdmin.from("vendor_service_categories").insert({ ...payload, created_by: authorization.userId });
    if (result.error) throw new Error(result.error.code === "23505" ? "That category code already exists." : result.error.message);
    return `${payload.name} category saved.`;
  });
}

export async function createVendorContract(formData: FormData) {
  const section = sectionOf(formData, "contracts");
  return execute(section, async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
    const categoryId = required(formData.get("category_id"), "Service category");
    const vendorId = required(formData.get("vendor_id"), "Vendor");
    const locationId = required(formData.get("location_id"), "Location");
    assertLocation(authorization, locationId);
    const paymentContactId = required(formData.get("payment_contact_id"), "Verified bank account");
    const frequency = Number(required(formData.get("payout_frequency_months"), "Payout frequency"));
    const category = await supabaseAdmin.from("vendor_service_categories")
      .select("id,name,operating_model,allowed_payout_months,requires_invoice,payment_head_id")
      .eq("company_id", companyId).eq("id", categoryId).eq("is_active", true).maybeSingle();
    if (category.error || !category.data) throw new Error("Service category is not active.");
    if (!(category.data.allowed_payout_months ?? []).includes(frequency)) throw new Error("This payout frequency is not enabled in the category master.");
    const paymentHeadId = clean(formData.get("payment_head_id")) || category.data.payment_head_id;
    if (!paymentHeadId) throw new Error("Configure a payment head for this service category before activating a contract.");
    const fleetVehicleId = clean(formData.get("fleet_vehicle_id")) || null;
    if (category.data.operating_model === "fleet_attendance" && !fleetVehicleId) throw new Error("Select the Fleet vehicle for a van vendor contract.");
    const [vendor, station, contact, head] = await Promise.all([
      supabaseAdmin.from("vendors").select("id,full_name,is_active").eq("company_id", companyId).eq("id", vendorId).is("deleted_at", null).maybeSingle(),
      supabaseAdmin.from("stations").select("id,station_code").eq("company_id", companyId).eq("id", locationId).eq("is_active", true).or("hide_from_location_list.is.null,hide_from_location_list.eq.false").maybeSingle(),
      supabaseAdmin.from("payment_contacts").select("id,verified_at,bank_account_no,ifsc").eq("company_id", companyId).eq("id", paymentContactId).maybeSingle(),
      supabaseAdmin.from("payment_heads").select("id,is_active").eq("company_id", companyId).eq("id", paymentHeadId).maybeSingle()
    ]);
    if (vendor.error || !vendor.data?.is_active) throw new Error("Select an active vendor.");
    if (station.error || !station.data) throw new Error("Select a valid location.");
    if (contact.error || !contact.data?.verified_at || !contact.data.bank_account_no || !contact.data.ifsc) throw new Error("The selected bank beneficiary must be verified first.");
    if (head.error || !head.data?.is_active) throw new Error("The selected payment head is not active.");
    if (fleetVehicleId) {
      const vehicle = await supabaseAdmin.from("fleet_vehicles").select("id,station_code,vendor_id").eq("company_id", companyId).eq("id", fleetVehicleId).maybeSingle();
      if (vehicle.error || !vehicle.data || vehicle.data.station_code !== station.data.station_code || vehicle.data.vendor_id !== vendorId) throw new Error("Select the Fleet van linked to this vendor and station.");
    }
    const startDate = required(formData.get("start_date"), "Start date");
    const endDate = clean(formData.get("end_date")) || null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || (endDate && endDate < startDate)) throw new Error("Invalid contract dates.");
    const attendanceSource = required(formData.get("attendance_source"), "Attendance method");
    if (!["manual", "biometric", "fleet", "none"].includes(attendanceSource) || (attendanceSource === "fleet" && !fleetVehicleId)) throw new Error("Select a valid attendance method.");
    const rateType = required(formData.get("rate_type"), "Rate type");
    if (!["fixed_cycle", "daily_attendance", "hourly", "per_visit"].includes(rateType)) throw new Error("Rate type is invalid.");
    if (fleetVehicleId && !["fixed_cycle", "daily_attendance"].includes(rateType)) throw new Error("Van contracts use monthly or daily rates.");
    if (attendanceSource === "none" && rateType !== "fixed_cycle") throw new Error("Measured service needs manual or biometric records.");
    const secondaryRate = Number(clean(formData.get("secondary_hourly_rate")) || 0);
    if (!Number.isFinite(secondaryRate) || secondaryRate < 0 || (fleetVehicleId && secondaryRate > 0)) throw new Error("Invalid housekeeping hourly rate.");
    const existingId = clean(formData.get("contract_id"));
    if (existingId) {
      const old = await supabaseAdmin.from("vendor_service_contracts").select("location_id").eq("company_id", companyId).eq("id", existingId).single();
      if (old.error) throw new Error("Contract not found.");
      assertLocation(authorization, old.data.location_id);
    }
    const payload = withCompany({
      vendor_id: vendorId,
      category_id: categoryId,
      location_id: locationId,
      fleet_vehicle_id: fleetVehicleId,
      contract_no: required(formData.get("contract_no"), "Contract number").toUpperCase(),
      start_date: startDate,
      end_date: endDate,
      payout_frequency_months: frequency,
      rate_type: rateType,
      rate_amount: numeric(formData.get("rate_amount"), "Contract rate"),
      attendance_source: attendanceSource,
      terms: { secondary_hourly_rate: secondaryRate },
      payment_contact_id: paymentContactId,
      payment_head_id: paymentHeadId,
      invoice_required: category.data.requires_invoice,
      status: "active",
      next_period_start: startDate,
      created_by: authorization.userId,
      updated_by: authorization.userId
    }, companyId);
    const created = existingId ? await supabaseAdmin.from("vendor_service_contracts").update(payload).eq("company_id", companyId).eq("id", existingId).select("id").single() : await supabaseAdmin.from("vendor_service_contracts").insert(payload).select("id").single();
    if (created.error) throw new Error(created.error.code === "23505" ? "That contract number already exists." : created.error.message);
    await supabaseAdmin.from("vendor_lifecycle_events").insert(withCompany({
      vendor_id: vendorId,
      contract_id: created.data.id,
      event_type: "contract_activated",
      to_status: "active",
      actor_user_id: authorization.userId,
      details: { category: category.data.name, location_id: locationId }
    }, companyId));
    return `${category.data.name} contract activated for ${vendor.data.full_name}.`;
  });
}

export async function generateVendorBillingCycle(formData: FormData) {
  return execute(sectionOf(formData, "contracts"), async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    const contractId = required(formData.get("contract_id"), "Contract");
    const result = await supabaseAdmin!.from("vendor_service_contracts").select("id,location_id,start_date,end_date,payout_frequency_months,next_period_start,status").eq("company_id", companyId).eq("id", contractId).single();
    if (result.error) throw new Error(result.error.message);
    assertLocation(authorization, result.data.location_id);
    const cycleId = clean(formData.get("cycle_id"));
    const oldCycle = cycleId ? await supabaseAdmin!.from("vendor_billing_cycles").select("id,period_start,period_end,updated_at").eq("company_id", companyId).eq("contract_id", contractId).eq("id", cycleId).single() : null;
    if (oldCycle?.error) throw new Error(oldCycle.error.message);
    const period = nextVendorPeriod(oldCycle?.data?.period_start ?? result.data.next_period_start, result.data.payout_frequency_months, result.data.end_date);
    if (oldCycle?.data) period.periodEnd = oldCycle.data.period_end;
    const sources = await statementSources(companyId, contractId, period.periodStart, period.periodEnd);
    const calculation = calculateVendorStatement(sources, period.periodStart, period.periodEnd);
    const confirm = clean(formData.get("confirm_statement")) === "yes";
    const saved = await supabaseAdmin!.rpc("vendor_save_statement", {
      p_company: companyId, p_contract: contractId, p_actor: authorization.userId,
      p_start: period.periodStart, p_end: period.periodEnd, p_next: period.nextPeriodStart,
      p_snapshot: calculation, p_confirm: confirm, p_version: clean(formData.get("version")) || null
    });
    if (saved.error) throw new Error(saved.error.message);
    return confirm ? "Service statement and deductions confirmed. Invoice matching is now available." : "Statement calculated. Review service evidence and resolve ad hoc exceptions before confirming.";
  });
}

export async function reviewVendorAdhoc(formData: FormData) {
  return execute(sectionOf(formData, "contracts"), async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    const cycleId = required(formData.get("cycle_id"), "Statement");
    const cycle = await supabaseAdmin!.from("vendor_billing_cycles").select("contract_id,period_start,period_end").eq("company_id", companyId).eq("id", cycleId).single();
    if (cycle.error) throw new Error(cycle.error.message);
    const sources = await statementSources(companyId, cycle.data.contract_id, cycle.data.period_start, cycle.data.period_end);
    assertLocation(authorization, sources.contract.location_id);
    const row = sources.adhoc.find(row => row.id === clean(formData.get("request_id")));
    if (!row || row.fingerprint !== clean(formData.get("fingerprint"))) throw new Error("Ad hoc details changed. Refresh the statement before validating.");
    const decision = required(formData.get("decision"), "Decision");
    if (!["deduct", "exclude", "mismatch"].includes(decision)) throw new Error("Invalid validation decision.");
    if (decision === "deduct" && (row.reason !== "vendor_absent" || row.vehicle_id !== sources.contract.fleet_vehicle_id || (row.location_id && row.location_id !== sources.contract.location_id))) throw new Error("Only a matched vendor-absence replacement at this station can deduct this van's rent. Flag incorrect source details for correction.");
    const note = required(formData.get("note"), "Validation reason");
    if (note.length < 5) throw new Error("Add a clear validation reason.");
    const result = await supabaseAdmin!.from("vendor_adhoc_reviews").upsert({ company_id: companyId, contract_id: sources.contract.id, request_id: row.id, source_fingerprint: row.fingerprint, decision, note, reviewed_by: authorization.userId, reviewed_at: new Date().toISOString() }, { onConflict: "contract_id,request_id" });
    if (result.error) throw new Error(result.error.message);
    return "Ad hoc validation saved. Refresh the statement to apply the decision.";
  });
}

export async function recordVendorServiceUnits(formData: FormData) {
  return execute(sectionOf(formData, "contracts"), async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    const contractId = required(formData.get("contract_id"), "Contract");
    const result = await supabaseAdmin!.from("vendor_service_contracts").select("location_id,rate_type,terms,start_date,end_date").eq("company_id", companyId).eq("id", contractId).single();
    if (result.error) throw new Error(result.error.message);
    assertLocation(authorization, result.data.location_id);
    const start = required(formData.get("from_date"), "From date");
    const end = required(formData.get("to_date"), "To date");
    const dates = dateRange(start, end);
    if (!dates.length || dates.length > 366 || start < result.data.start_date || (result.data.end_date && end > result.data.end_date)) throw new Error("Select dates within the contract, at most one year at a time.");
    const service = required(formData.get("service_code"), "Service line");
    if (!["primary", "housekeeping"].includes(service) || (service === "housekeeping" && !Number(result.data.terms?.secondary_hourly_rate))) throw new Error("Service line is not configured on this contract.");
    const units = numeric(formData.get("units"), "Service units per day");
    if (units > 10000 || (service === "primary" && !["hourly", "per_visit"].includes(result.data.rate_type) && units > 1)) throw new Error("Day credit must be between 0 and 1. Hourly or visit entries must not exceed 10,000 units.");
    const note = required(formData.get("note"), "Service evidence / correction reason");
    if (note.length < 5) throw new Error("Describe the service evidence or correction.");
    const saved = await supabaseAdmin!.from("vendor_service_units").upsert(dates.map(day => ({ company_id: companyId, contract_id: contractId, work_date: day, service_code: service, units, note, updated_by: authorization.userId, updated_at: new Date().toISOString() })), { onConflict: "contract_id,work_date,service_code" });
    if (saved.error) throw new Error(saved.error.message);
    return "Service records saved. Refresh any open statement before confirming it.";
  });
}

export async function saveFleetVendor(formData: FormData) {
  return execute("van", async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    const vehicleId = required(formData.get("vehicle_id"), "Fleet vehicle");
    const vehicle = await supabaseAdmin!.from("fleet_vehicles").select("station_code").eq("company_id", companyId).eq("id", vehicleId).single();
    if (vehicle.error) throw new Error(vehicle.error.message);
    const station = await supabaseAdmin!.from("stations").select("id").eq("company_id", companyId).eq("station_code", vehicle.data.station_code).single();
    if (station.error) throw new Error(station.error.message);
    assertLocation(authorization, station.data.id);
    const existingVendorId = clean(formData.get("existing_vendor_id"));
    if (existingVendorId) {
      const vendor = await supabaseAdmin!.from("vendors").select("location_id").eq("company_id", companyId).eq("id", existingVendorId).single();
      if (vendor.error) throw new Error("Registered vendor was not found.");
      assertLocation(authorization, vendor.data.location_id);
      const attached = await supabaseAdmin!.rpc("vendor_attach_fleet_profile", { p_company: companyId, p_vehicle: vehicleId, p_vendor: existingVendorId, p_actor: authorization.userId });
      if (attached.error) throw new Error(attached.error.message);
      return "Registered vendor linked to this Fleet van. Its existing supplier profile is reused.";
    }
    const mobile = required(formData.get("mobile"), "Vendor mobile");
    const email = required(formData.get("email"), "Vendor email");
    if (!/^[0-9+ ()-]{8,20}$/.test(mobile) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter valid vendor contact details.");
    const saved = await supabaseAdmin!.rpc("vendor_link_fleet_profile", { p_company: companyId, p_vehicle: vehicleId, p_actor: authorization.userId, p_name: required(formData.get("full_name"), "Vendor name"), p_mobile: mobile, p_email: email });
    if (saved.error) throw new Error(saved.error.message);
    return "Fleet vendor details saved. Select Set up contract to choose attendance, rates and a verified beneficiary.";
  });
}

export async function reopenVendorStatement(formData: FormData) {
  return execute(sectionOf(formData, "contracts"), async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    const cycleId = required(formData.get("cycle_id"), "Statement");
    const cycle = await supabaseAdmin!.from("vendor_billing_cycles").select("contract_id,period_start,period_end").eq("company_id", companyId).eq("id", cycleId).single();
    if (cycle.error) throw new Error(cycle.error.message);
    const source = await statementSources(companyId, cycle.data.contract_id, cycle.data.period_start, cycle.data.period_end);
    assertLocation(authorization, source.contract.location_id);
    const result = await supabaseAdmin!.rpc("vendor_reopen_cancelled_statement", { p_company: companyId, p_cycle: cycleId, p_actor: authorization.userId });
    if (result.error) throw new Error(result.error.message);
    return "Statement reopened for correction. The previous request remains in Finance history. Refresh and confirm before submitting the corrected invoice.";
  });
}

function randomPaymentRequestNo() {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

async function nextPaymentRequestNo(companyId: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const requestNo = randomPaymentRequestNo();
    const existing = await supabaseAdmin!.from("payment_requests").select("id").eq("company_id", companyId).eq("request_no", requestNo).maybeSingle();
    if (existing.error) throw new Error(existing.error.message);
    if (!existing.data) return requestNo;
  }
  throw new Error("Could not generate a payment request ID.");
}

export async function submitVendorBillingCycle(formData: FormData) {
  const section = sectionOf(formData, "contracts");
  return execute(section, async () => {
    const authorization = await requirePagePermission("vendors", "edit");
    const companyId = requireCompanyId(authorization);
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
    const cycleId = required(formData.get("cycle_id"), "Billing cycle");
    const result = await supabaseAdmin.from("vendor_billing_cycles").select(`
      id,period_start,period_end,payable_amount,status,reviewed_at,attendance_snapshot,
      vendor_service_contracts!inner(
        id,vendor_id,location_id,payment_contact_id,payment_head_id,invoice_required,contract_no,
        vendors!inner(full_name,mobile,email),
        stations!inner(station_code),
        vendor_service_categories!inner(name,code)
      )
    `).eq("company_id", companyId).eq("id", cycleId).maybeSingle();
    if (result.error || !result.data) throw new Error("Billing cycle was not found.");
    if (result.data.status !== "ready") throw new Error("Only a ready billing cycle can be submitted.");
    const contract = Array.isArray(result.data.vendor_service_contracts) ? result.data.vendor_service_contracts[0] : result.data.vendor_service_contracts;
    if (!contract) throw new Error("Contract details are missing.");
    assertLocation(authorization, contract.location_id);
    if (!result.data.reviewed_at) throw new Error("Confirm the service statement before submitting its invoice.");
    const source = await statementSources(companyId, contract.id, result.data.period_start, result.data.period_end);
    if (source.hash !== result.data.attendance_snapshot?.hash) throw new Error("Service evidence changed. Refresh and confirm the statement again.");
    const invoiceNumber = required(formData.get("invoice_number"), "Invoice number");
    const amounts = vendorInvoiceAmounts(Number(result.data.payable_amount), numeric(formData.get("tax_amount"), "Invoice tax"), numeric(formData.get("withholding_amount"), "Withholding"), numeric(formData.get("invoice_total"), "Invoice total"));
    if (amounts.payable <= 0) throw new Error("No positive payout is due on this statement.");
    const vendor = Array.isArray(contract.vendors) ? contract.vendors[0] : contract.vendors;
    const station = Array.isArray(contract.stations) ? contract.stations[0] : contract.stations;
    const category = Array.isArray(contract.vendor_service_categories) ? contract.vendor_service_categories[0] : contract.vendor_service_categories;
    const [contact, head] = await Promise.all([
      supabaseAdmin.from("payment_contacts").select("account_holder_name,bank_account_no,ifsc,verified_at,contact_no,email")
        .eq("company_id", companyId).eq("id", contract.payment_contact_id).maybeSingle(),
      supabaseAdmin.from("payment_heads").select("id,code,payment_process_role_ids,is_active")
        .eq("company_id", companyId).eq("id", contract.payment_head_id).maybeSingle()
    ]);
    if (contact.error || !contact.data?.verified_at || !contact.data.bank_account_no || !contact.data.ifsc) throw new Error("The contract bank account is no longer verified.");
    if (head.error || !head.data?.is_active || !(head.data.payment_process_role_ids ?? []).length) throw new Error("The contract payment head or Finance processor is not configured.");
    const invoice = formData.get("invoice");
    const file = invoice instanceof File && invoice.size > 0 ? invoice : null;
    if (!file) throw new Error("Invoice is required for this service category.");
    if (file) {
      const fileError = validatePaymentFile(file);
      if (fileError) throw new Error(fileError);
    }
    const invoiceHash = createHash("sha256").update(Buffer.from(await file!.arrayBuffer())).digest("hex");
    const approvalSteps = await loadApprovalSteps(companyId, head.data.id);
    if (!approvalSteps.length) throw new Error("Configure this payment head in Payment Approvals master before submitting vendor invoices.");
    const target = await resolveInitialApprovalTarget(companyId, approvalSteps, contract.location_id);
    if (!target.approver) throw new Error("No active approver is mapped for this location and payment head.");
    const requestNo = await nextPaymentRequestNo(companyId);
    let storagePath: string | null = null;
    if (file) {
      const extension = (file.name.split(".").pop() || "bin").replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
      storagePath = `${companyId}/vendor-invoices/${cycleId}/${crypto.randomUUID()}.${extension}`;
      const upload = await supabaseAdmin.storage.from("payment-request-documents").upload(storagePath, file, { upsert: false });
      if (upload.error) throw new Error(`Invoice upload failed: ${upload.error.message}`);
    }
    const lastStep = approvalSteps.at(-1);
    const finalRoleIds = lastStep?.candidates.map(candidate => candidate.role_id) ?? [];
    const remarks = clean(formData.get("remarks")) || `${category?.name ?? "Vendor"} invoice ${result.data.period_start} to ${result.data.period_end}`;
    const request = await supabaseAdmin.from("payment_requests").insert(withCompany({
      request_no: requestNo,
      location_id: contract.location_id,
      location_code: station?.station_code,
      station_code: station?.station_code,
      payment_head_id: head.data.id,
      category: "expense",
      work_date: result.data.period_end,
      requested_for_name: vendor?.full_name ?? category?.name ?? "Vendor",
      amount: amounts.payable,
      amount_requested: amounts.payable,
      payment_mode: "account_transfer",
      bank_account_no: contact.data.bank_account_no,
      ifsc: contact.data.ifsc,
      account_holder_name: contact.data.account_holder_name,
      beneficiary_account_no: contact.data.bank_account_no,
      beneficiary_account_number: contact.data.bank_account_no,
      beneficiary_ifsc: contact.data.ifsc,
      beneficiary_account_holder: contact.data.account_holder_name,
      beneficiary_verification_status: "verified",
      contact_no: contact.data.contact_no ?? vendor?.mobile,
      email: contact.data.email ?? vendor?.email,
      remarks,
      notes: remarks,
      supporting_document_path: storagePath,
      details: {
        vendor_cycle_id: cycleId,
        vendor_contract_id: contract.id,
        contract_no: contract.contract_no,
        service_category: category?.code,
        period_start: result.data.period_start,
        period_end: result.data.period_end,
        invoice_number: invoiceNumber, invoice_sha256: invoiceHash, invoice_total: amounts.total, tax_amount: amounts.tax, withholding_amount: amounts.withholding, service_amount: amounts.base, service_lines: result.data.attendance_snapshot?.lines
      },
      status: "pending",
      approval_status: initialStageStatus(target.approver),
      current_step_order: target.currentStepOrder,
      total_steps: target.totalSteps,
      current_approver_user_id: target.approver.userId,
      current_approver_role_id: target.approver.roleId,
      current_approver_role_ids: target.currentApprovalRoleIds,
      final_approval_role_id: finalRoleIds[0] ?? null,
      final_approval_role_ids: finalRoleIds,
      payment_process_role_ids: head.data.payment_process_role_ids,
      requested_by: authorization.userId,
      source_system: "vendor_lifecycle",
      source_type: "vendor_billing_cycle",
      source_id: cycleId,
      source_record_id: cycleId,
      approval_steps_snapshot: approvalSteps,
      approval_pending_since: new Date().toISOString(),
      approval_routing_reason: target.approver.routingReason ?? "Vendor service payment workflow"
    }, companyId)).select("id").single();
    if (request.error) {
      if (storagePath) await supabaseAdmin.storage.from("payment-request-documents").remove([storagePath]);
      throw new Error(request.error.message);
    }
    await insertPaymentApprovalLog(withCompany({
      payment_request_id: request.data.id,
      request_id: request.data.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId,
      approval_cycle: 1,
      action: "created",
      comments: remarks
    }, companyId), companyId);
    await supabaseAdmin.from("vendor_lifecycle_events").insert(withCompany({
      vendor_id: contract.vendor_id,
      contract_id: contract.id,
      billing_cycle_id: cycleId,
      event_type: "submitted_for_approval",
      from_status: "ready",
      to_status: "approval_pending",
      actor_user_id: authorization.userId,
      details: { payment_request_id: request.data.id, request_no: requestNo }
    }, companyId));
    await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_request",
      remarks,
      requestId: request.data.id
    });
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/process");
    return `Invoice submitted as payment request ${requestNo}.`;
  });
}
