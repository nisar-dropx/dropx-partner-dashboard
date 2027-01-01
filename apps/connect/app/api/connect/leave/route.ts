import { randomUUID } from "node:crypto";
import { userFacingError } from "@/lib/user-facing-error";
import { NextResponse } from "next/server";
import { requireConnectAccount, type ConnectAccount } from "../../../../src/lib/connect-auth";
import { resolveWorkforceLeaveApproval, resolveWorkforceLeaveBalance, resolveWorkforceLeaveEntitlements, type LeaveWorkerType } from "../../../../src/lib/connect-leave-data";
import { notifyConnectLeaveSubmitted } from "../../../../src/lib/connect-leave-notifications";
import { compOffApplyUntil, compOffValidUntil, earnedLeaveAvailable, earnedLeaveLapsedDays, lastOfMonth, leaveDatesOutsideWindow, leaveDateWindow, type LeaveDateWindow } from "../../../../src/lib/leave-date-window";
import { supabaseAdmin } from "../../../../src/lib/supabase-admin";

function db() { if (!supabaseAdmin) throw new Error("Database configuration is unavailable."); return supabaseAdmin; }
function clean(value: unknown) { return String(value ?? "").trim(); }
function workerType(profileType: string): LeaveWorkerType | null { return profileType === "employee" || profileType === "contractor" ? profileType : null; }
function indiaToday() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
function daysBetween(fromDate: string, toDate: string) { return Math.floor((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000) + 1; }
function overlapDays(startDate: string, endDate: string, rangeStart: string, rangeEnd: string) {
  const start = startDate > rangeStart ? startDate : rangeStart;
  const end = endDate < rangeEnd ? endDate : rangeEnd;
  return start <= end ? daysBetween(start, end) : 0;
}
function relation<T>(value: T | T[] | null | undefined): T | null { return Array.isArray(value) ? value[0] ?? null : value ?? null; }
const LEAVE_PROOF_BUCKET = "employee-profile-documents";
const LEAVE_PROOF_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const LEAVE_PROOF_MAX_BYTES = 10 * 1024 * 1024;

function safeFileName(value: string) { return value.replace(/[^a-zA-Z0-9._-]/g, "_") || "medical-proof"; }
function uploadedFile(value: FormDataEntryValue | undefined): value is File { return value instanceof File && value.size > 0; }

async function requestInput(request: Request) {
  if (request.headers.get("content-type")?.includes("multipart/form-data")) {
    const form = await request.formData();
    return {
      body: Object.fromEntries(Array.from(form.entries()).filter(([key]) => key !== "proof")) as Record<string, unknown>,
      proof: form.get("proof") ?? undefined
    };
  }
  return { body: await request.json() as Record<string, unknown>, proof: undefined };
}

function validateProof(file: FormDataEntryValue | undefined) {
  if (!uploadedFile(file)) return null;
  if (!LEAVE_PROOF_TYPES.has(file.type)) throw new Error("Medical proof must be a PDF, JPG, PNG, or WebP file.");
  if (file.size > LEAVE_PROOF_MAX_BYTES) throw new Error("Medical proof must be 10 MB or smaller.");
  return file;
}

async function uploadProof(account: ConnectAccount, type: LeaveWorkerType, file: File) {
  const path = `${account.companyId}/leave-proof/${type}/${account.id}/${Date.now()}-${randomUUID()}-${safeFileName(file.name)}`;
  const result = await db().storage.from(LEAVE_PROOF_BUCKET).upload(path, Buffer.from(await file.arrayBuffer()), {
    contentType: file.type,
    upsert: false
  });
  if (result.error) throw new Error(result.error.message);
  return { path, fileName: file.name.slice(0, 240), mimeType: file.type, fileSize: file.size };
}

async function removeProof(path: string | null | undefined) {
  if (!path) return;
  await db().storage.from(LEAVE_PROOF_BUCKET).remove([path]);
}

async function accountFromRequest(url: URL, body?: Record<string, unknown>) {
  const accountId = clean(body?.accountId ?? url.searchParams.get("accountId"));
  const profileType = clean(body?.profileType ?? url.searchParams.get("profileType"));
  if (!accountId || !profileType) throw new Error("Account is required.");
  const supportedType = workerType(profileType);
  if (!supportedType) throw new Error("Time off is currently available for employees and independent contractors.");
  const account = await requireConnectAccount(profileType as ConnectAccount["profileType"], accountId);
  return { account, workerType: supportedType };
}

async function leaveApprovalPreview(account: ConnectAccount, type: LeaveWorkerType, days: number) {
  try {
    const approval = await resolveWorkforceLeaveApproval({
      companyId: account.companyId,
      workerId: account.id,
      workerType: type,
      days: Math.max(1, days)
    });
    if (approval.direct) {
      return {
        ready: true,
        direct: true,
        policyName: approval.policyName,
        steps: [] as Array<{ stepOrder: number; stepName: string; approverName: string; detail: string }>,
        error: ""
      };
    }
    const personIds = [...new Set(approval.steps.map((step) => step.approver_person_id).filter(Boolean))];
    const peopleResult = personIds.length
      ? await db().from("hr_people").select("id,display_name").eq("company_id", account.companyId).in("id", personIds)
      : { data: [] as Array<{ id: string; display_name: string | null }>, error: null };
    if (peopleResult.error) throw new Error(peopleResult.error.message);
    const names = new Map((peopleResult.data ?? []).map((person) => [person.id, person.display_name || "Approver"]));
    return {
      ready: true,
      direct: false,
      policyName: approval.policyName,
      steps: approval.steps.map((step, index) => ({
        stepOrder: index + 1,
        stepName: step.step_name,
        approverName: names.get(step.approver_person_id) ?? "Approver",
        detail: "People approval workflow"
      })),
      error: ""
    };
  } catch (problem) {
    return {
      ready: false,
      direct: false,
      policyName: "",
      steps: [] as Array<{ stepOrder: number; stepName: string; approverName: string; detail: string }>,
      error: problem instanceof Error ? problem.message : "Leave approval workflow is not ready."
    };
  }
}

/**
 * Dates this person may request for one leave type (see src/lib/leave-date-window.ts).
 * The same result feeds the app's date pickers and the submit check. Comp-off windows
 * come from the person's own comp-off credits and the type's lapse settings.
 */
async function leaveWindowFor(
  account: ConnectAccount,
  type: LeaveWorkerType,
  leaveType: { leave_type_id: string; code: string; balance_mode: string },
  today: string
): Promise<LeaveDateWindow | null> {
  if (leaveType.balance_mode !== "earned_balance") {
    return leaveDateWindow({ code: leaveType.code, balanceMode: leaveType.balance_mode, today });
  }
  const [settings, companySettings, credits] = await Promise.all([
    db().from("hr_leave_types").select("comp_off_week_off_lapses_monthly,comp_off_holiday_lapse_days,comp_off_apply_earliest_mode,comp_off_apply_days_before")
      .eq("company_id", account.companyId).eq("id", leaveType.leave_type_id).maybeSingle(),
    db().from("hr_company_settings").select("regularization_close_day")
      .eq("company_id", account.companyId).maybeSingle(),
    db().from("hr_leave_balance_ledger").select("reference_date,source,usable_from,apply_until")
      .eq("company_id", account.companyId).eq("worker_type", type).eq("worker_id", account.id)
      .eq("leave_type_id", leaveType.leave_type_id).eq("entry_type", "credit").eq("leave_year", 0)
      .not("reference_date", "is", null)
  ]);
  if (settings.error) throw new Error(settings.error.message);
  if (credits.error) throw new Error(credits.error.message);
  if (companySettings.error) throw new Error(companySettings.error.message);
  const closeDay = companySettings.data?.regularization_close_day == null ? null : Number(companySettings.data.regularization_close_day);
  const lapse = {
    weekOffLapsesMonthly: Boolean(settings.data?.comp_off_week_off_lapses_monthly),
    holidayLapseDays: settings.data?.comp_off_holiday_lapse_days ?? null
  };
  const earliestModeRaw = String(settings.data?.comp_off_apply_earliest_mode ?? "day_after");
  const applyEarliest = {
    earliestMode: (earliestModeRaw === "month_start" || earliestModeRaw === "days_before" ? earliestModeRaw : "day_after") as "day_after" | "month_start" | "days_before",
    daysBefore: settings.data?.comp_off_apply_days_before == null ? null : Number(settings.data.comp_off_apply_days_before)
  };
  const noLapseLatest = lastOfMonth(today, 1);
  return leaveDateWindow({
    code: leaveType.code,
    balanceMode: leaveType.balance_mode,
    today,
    applyEarliest,
    credits: (credits.data ?? []).map((credit) => {
      const source = String(credit.source ?? "");
      const validUntil = compOffValidUntil(String(credit.reference_date), source, lapse, noLapseLatest);
      const ledgerApplyUntil = credit.apply_until ? String(credit.apply_until) : null;
      return {
        referenceDate: String(credit.reference_date),
        validUntil: ledgerApplyUntil && ledgerApplyUntil > validUntil ? ledgerApplyUntil : validUntil,
        applyUntil: ledgerApplyUntil ?? compOffApplyUntil(source, validUntil, lapse, closeDay),
        usableFrom: credit.usable_from ? String(credit.usable_from) : null
      };
    })
  });
}

async function leavePayload(account: ConnectAccount, type: LeaveWorkerType, previewDays = 1) {
  const workerColumn = type === "employee" ? "employee_id" : "contractor_id";
  const year = Number(indiaToday().slice(0, 4));
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const [entitlements, requestResult, approvalRoute] = await Promise.all([
    resolveWorkforceLeaveEntitlements({ companyId: account.companyId, workerId: account.id, workerType: type }),
    db().from("hr_leave_requests")
      .select("id,leave_type_id,start_date,end_date,days,reason,status,requested_at,reviewer_note,cancellation_reason,proof_path,proof_file_name,proof_mime_type,hr_leave_types(name,code,color)")
      .eq("company_id", account.companyId).eq(workerColumn, account.id)
      .order("requested_at", { ascending: false }).limit(50),
    leaveApprovalPreview(account, type, previewDays)
  ]);
  if (requestResult.error) throw new Error(requestResult.error.message);
  const requestIds = (requestResult.data ?? []).map((request) => request.id);
  const stepsResult = requestIds.length
    ? await db().from("hr_leave_approval_steps")
      .select("request_id,step_order,step_name,status,decision_note")
      .eq("company_id", account.companyId)
      .in("request_id", requestIds)
      .order("step_order")
    : { data: [] as Array<{ request_id: string; step_order: number; step_name: string; status: string; decision_note?: string | null }>, error: null };
  let leaveSteps = stepsResult;
  if (leaveSteps.error && /decision_note/i.test(leaveSteps.error.message) && requestIds.length) {
    leaveSteps = await db().from("hr_leave_approval_steps")
      .select("request_id,step_order,step_name,status")
      .eq("company_id", account.companyId)
      .in("request_id", requestIds)
      .order("step_order") as typeof leaveSteps;
  }
  if (leaveSteps.error) throw new Error(leaveSteps.error.message);
  const stepsByRequest = new Map<string, Array<{ stepOrder: number; stepName: string; status: string; note: string | null }>>();
  for (const step of leaveSteps.data ?? []) {
    const list = stepsByRequest.get(step.request_id) ?? [];
    list.push({ stepOrder: step.step_order, stepName: step.step_name, status: step.status, note: "decision_note" in step ? (step.decision_note ?? null) : null });
    stepsByRequest.set(step.request_id, list);
  }
  const requests = (requestResult.data ?? []).map((request) => {
    const leaveType = relation(request.hr_leave_types);
    return {
      id: request.id,
      leaveType: leaveType?.name ?? "Time off",
      leaveTypeCode: leaveType?.code ?? "",
      color: leaveType?.color ?? "#6b7280",
      fromDate: request.start_date,
      toDate: request.end_date,
      days: request.days,
      reason: request.reason,
      status: request.status,
      requestedAt: request.requested_at,
      reviewerNote: request.reviewer_note,
      cancellationReason: request.cancellation_reason,
      hasProof: Boolean(request.proof_path),
      proofFileName: request.proof_file_name,
      proofMimeType: request.proof_mime_type,
      proofUrl: request.proof_path
        ? `/api/connect/leave/proof/${request.id}?${new URLSearchParams({ accountId: account.id, profileType: account.profileType })}`
        : null,
      steps: stepsByRequest.get(request.id) ?? []
    };
  });
  // Ledger-backed balance (hr_resolve_leave_balance) - not a re-count of this year's requests
  // here, so it reflects any cancellation, HR adjustment or comp-off credit against the same
  // balance, exactly like the HRMS Leave page. Pending requests are not in the ledger yet
  // (debited on approval), so available nets them out the same way validateLeaveSubmission does.
  const types = await Promise.all(entitlements.map(async (leaveType) => {
    const pending = (requestResult.data ?? []).filter((request) => request.leave_type_id === leaveType.leave_type_id && request.status === "pending")
      .reduce((total, request) => total + overlapDays(request.start_date, request.end_date, yearStart, yearEnd), 0);
    const tracksBalance = leaveType.balance_mode === "annual_balance" || leaveType.balance_mode === "earned_balance";
    const earned = leaveType.balance_mode === "earned_balance";
    const [balance, dateWindow, lapseRows] = await Promise.all([
      tracksBalance
        ? resolveWorkforceLeaveBalance(account.companyId, type, account.id, leaveType.leave_type_id, leaveType.annual_allowance)
        : Promise.resolve({ entitlement: null, used: null, remaining: null }),
      leaveWindowFor(account, type, leaveType, indiaToday()),
      earned
        ? db().from("hr_leave_balance_ledger").select("source,days")
          .eq("company_id", account.companyId).eq("worker_type", type).eq("worker_id", account.id)
          .eq("leave_type_id", leaveType.leave_type_id).eq("leave_year", 0)
        : Promise.resolve({ data: [] as Array<{ source: string | null; days: number | null }>, error: null })
    ]);
    if (lapseRows.error) throw new Error(lapseRows.error.message);
    const remaining = tracksBalance ? balance.remaining : null;
    // Earned comp-off: do not advertise ledger remaining when every credit has
    // already passed its apply-by date (picker is closed). Then subtract pending
    // so the dropdown matches the submit guard (ledger remaining − pending).
    const ledgerAvailable = earned ? earnedLeaveAvailable(remaining, dateWindow) : remaining;
    const available = ledgerAvailable === null ? null : Math.max(0, ledgerAvailable - pending);
    const lapsed = earned ? earnedLeaveLapsedDays(lapseRows.data ?? []) : 0;
    return {
      id: leaveType.leave_type_id,
      name: leaveType.name,
      code: leaveType.code,
      allowance: tracksBalance ? balance.entitlement : null,
      color: leaveType.color,
      used: tracksBalance ? balance.used : 0,
      pending,
      available,
      lapsed,
      isPaid: leaveType.is_paid,
      balanceMode: leaveType.balance_mode,
      dateWindow
    };
  }));
  return {
    year,
    types,
    requests,
    approvalRoute,
    summary: {
      available: types.reduce((total, leaveType) => total + (leaveType.available ?? 0), 0),
      pending: requests.filter((request) => request.status === "pending").length
    }
  };
}

async function validateLeaveSubmission({
  account,
  type,
  leaveTypeId,
  fromDate,
  toDate,
  reason,
  excludeRequestId
}: {
  account: ConnectAccount;
  type: LeaveWorkerType;
  leaveTypeId: string;
  fromDate: string;
  toDate: string;
  reason: string;
  excludeRequestId?: string;
}) {
  const today = indiaToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) throw new Error("Select the leave dates.");
  if (toDate < fromDate) throw new Error("The end date cannot be before the start date.");
  if (fromDate.slice(0, 4) !== toDate.slice(0, 4)) throw new Error("Submit separate requests for each leave year.");
  if (reason.length < 3 || reason.length > 1000) throw new Error("Enter a valid reason between 3 and 1,000 characters.");
  const days = daysBetween(fromDate, toDate);
  const entitlements = await resolveWorkforceLeaveEntitlements({ companyId: account.companyId, workerId: account.id, workerType: type });
  const leaveType = entitlements.find((item) => item.leave_type_id === leaveTypeId);
  if (!leaveType) throw new Error("This leave type is not available for your current location and designation.");
  // Replaces the old blanket "cannot start in the past": CL/SL may use the previous,
  // current and next month; comp-off from the day after the day worked until it
  // lapses; anything else today onwards.
  const outsideWindow = leaveDatesOutsideWindow(await leaveWindowFor(account, type, leaveType, today), fromDate, toDate, leaveType.name);
  if (outsideWindow) throw new Error(outsideWindow);
  const workerColumn = type === "employee" ? "employee_id" : "contractor_id";
  let overlapQuery = db().from("hr_leave_requests").select("id").eq("company_id", account.companyId).eq(workerColumn, account.id)
    .in("status", ["pending", "approved"]).lte("start_date", toDate).gte("end_date", fromDate);
  if (excludeRequestId) overlapQuery = overlapQuery.neq("id", excludeRequestId);
  const [overlapResult, balanceResult] = await Promise.all([
    overlapQuery.limit(1),
    db().from("hr_leave_requests").select("id,start_date,end_date,status").eq("company_id", account.companyId).eq(workerColumn, account.id)
      .eq("leave_type_id", leaveTypeId).in("status", ["pending", "approved"])
      .lte("start_date", `${fromDate.slice(0, 4)}-12-31`).gte("end_date", `${fromDate.slice(0, 4)}-01-01`)
  ]);
  if (overlapResult.error || balanceResult.error) throw new Error(overlapResult.error?.message ?? balanceResult.error?.message ?? "Unable to validate leave.");
  if (overlapResult.data?.length) throw new Error("A pending or approved request already overlaps these dates.");
  const committedDays = (balanceResult.data ?? [])
    .filter((item) => item.id !== excludeRequestId)
    .reduce((total, item) => total + overlapDays(item.start_date, item.end_date, `${fromDate.slice(0, 4)}-01-01`, `${fromDate.slice(0, 4)}-12-31`), 0);
  // DropX One submits through hr_create_workforce_leave_request_with_proof,
  // which (unlike the HRMS _with_steps RPC) has no balance check of its own,
  // so this is the only guard for both balance-tracked kinds of leave.
  // Pending requests are not in the ledger yet (it is debited on approval),
  // so they are subtracted here.
  const pendingDays = (balanceResult.data ?? [])
    .filter((item) => item.id !== excludeRequestId && item.status === "pending")
    .reduce((total, item) => total + overlapDays(item.start_date, item.end_date, `${fromDate.slice(0, 4)}-01-01`, `${fromDate.slice(0, 4)}-12-31`), 0);
  if (leaveType.balance_mode === "annual_balance") {
    // Same ledger + monthly accrual rule HRMS enforces (CL/SL earn 1 day per
    // month from the joining month, unused days carry forward), judged as of
    // the leave's start date. Take the stricter of that and the plain annual
    // count so this can never allow more than it did before.
    const ledger = await resolveWorkforceLeaveBalance(account.companyId, type, account.id, leaveTypeId, leaveType.annual_allowance, fromDate);
    const annualAvailable = leaveType.annual_allowance - committedDays;
    const ledgerAvailable = ledger.remaining === null ? annualAvailable : ledger.remaining - pendingDays;
    const availableDays = Math.max(0, Math.min(annualAvailable, ledgerAvailable));
    if (days > availableDays) throw new Error(`Only ${availableDays} ${leaveType.name} day(s) are available.`);
  } else if (leaveType.balance_mode === "earned_balance") {
    // Comp-off: only days actually credited to the comp-off ledger (week-off or
    // holiday worked, net of lapses and approved use) can be taken. Without
    // this, a comp-off type offered in the app had no limit at all.
    const ledger = await resolveWorkforceLeaveBalance(account.companyId, type, account.id, leaveTypeId, null, fromDate);
    const availableDays = Math.max(0, (ledger.remaining ?? 0) - pendingDays);
    if (days > availableDays) throw new Error(`Only ${availableDays} ${leaveType.name} day(s) are available.`);
  }
  return { days, leaveType };
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const { account, workerType: type } = await accountFromRequest(url);
    const previewDays = Math.max(1, Number(url.searchParams.get("days") || 1) || 1);
    return NextResponse.json(await leavePayload(account, type, previewDays), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to load time off.") }, { status: 400 });
  }
}

export async function POST(request: Request) {
  let uploadedPath: string | null = null;
  try {
    const { body, proof: proofValue } = await requestInput(request);
    const { account, workerType: type } = await accountFromRequest(new URL(request.url), body);
    const leaveTypeId = clean(body.leaveTypeId);
    const fromDate = clean(body.fromDate);
    const toDate = clean(body.toDate);
    const reason = clean(body.reason);
    const { days, leaveType } = await validateLeaveSubmission({ account, type, leaveTypeId, fromDate, toDate, reason });
    const proofFile = validateProof(proofValue);
    if (proofFile && leaveType.code.toUpperCase() !== "SICK") throw new Error("Medical proof can be attached only to sick leave.");
    if (leaveType.code.toUpperCase() === "SICK" && days > 1 && !proofFile) {
      throw new Error("Medical proof is mandatory for sick leave longer than one day.");
    }
    const proof = proofFile ? await uploadProof(account, type, proofFile) : null;
    uploadedPath = proof?.path ?? null;

    const approval = await resolveWorkforceLeaveApproval({ companyId: account.companyId, workerId: account.id, workerType: type, days });
    let requestId = "";
    if (approval.direct) {
      if (!approval.requesterUserId) throw new Error("A linked People login is required to record top-level time off.");
      const directResult = await db().from("hr_leave_requests").insert({
        company_id: account.companyId,
        employee_id: type === "employee" ? account.id : null,
        contractor_id: type === "contractor" ? account.id : null,
        leave_type_id: leaveTypeId,
        start_date: fromDate,
        end_date: toDate,
        reason,
        status: "approved",
        requested_by: approval.requesterUserId,
        requested_profile_type: type,
        requested_profile_id: account.id,
        reviewed_by: approval.requesterUserId,
        reviewed_at: new Date().toISOString(),
        reviewer_note: "Recorded directly for a top-level assignment in DropX One.",
        proof_path: proof?.path ?? null,
        proof_file_name: proof?.fileName ?? null,
        proof_mime_type: proof?.mimeType ?? null,
        proof_file_size: proof?.fileSize ?? null,
        proof_uploaded_at: proof ? new Date().toISOString() : null
      }).select("id").single();
      if (directResult.error) throw new Error(directResult.error.message);
      requestId = directResult.data.id;
    } else {
      const createResult = await db().rpc("hr_create_workforce_leave_request_with_proof", {
        p_company_id: account.companyId,
        p_worker_type: type,
        p_profile_id: account.id,
        p_leave_type_id: leaveTypeId,
        p_start_date: fromDate,
        p_end_date: toDate,
        p_reason: reason,
        p_proof_path: proof?.path ?? null,
        p_proof_file_name: proof?.fileName ?? null,
        p_proof_mime_type: proof?.mimeType ?? null,
        p_proof_file_size: proof?.fileSize ?? null,
        p_steps: approval.steps
      });
      if (createResult.error) throw new Error(createResult.error.message);
      requestId = String(createResult.data ?? "");
      // The creation RPC owns the transaction and the step order. Persist the
      // resolver provenance immediately afterwards so temporary leave-cover
      // owners can be restored automatically when the original manager returns.
      for (const [index, step] of approval.steps.entries()) {
        if (!step.route_id) continue;
        const metadata = await db().from("hr_leave_approval_steps").update({
          route_id: step.route_id,
          resolved_via: step.resolved_via ?? null,
          original_approver_person_id: step.original_approver_person_id ?? null,
          fallback_reason: step.fallback_reason ?? null
        }).eq("company_id", account.companyId).eq("request_id", requestId).eq("step_order", index + 1);
        if (metadata.error) throw new Error(metadata.error.message);
      }
    }
    let notification: Awaited<ReturnType<typeof notifyConnectLeaveSubmitted>> | null = null;
    if (!approval.direct) {
      try { notification = await notifyConnectLeaveSubmitted({ companyId: account.companyId, requestId }); }
      catch (error) { notification = { status: "failed", error: userFacingError(error, "Email delivery failed.") }; }
    }
    return NextResponse.json({
      ok: true,
      requestId,
      notice: approval.direct
        ? "Time off recorded. No approval is required for this top-level assignment."
        : `${`Request submitted through ${approval.policyName}.`}${notification?.status === "sent" ? " Your manager was notified by email." : notification?.error ? ` Email warning: ${notification.error}` : ""}`
    });
  } catch (error) {
    await removeProof(uploadedPath);
    return NextResponse.json({ error: userFacingError(error, "Unable to submit time off.") }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  let uploadedPath: string | null = null;
  try {
    const { body, proof: proofValue } = await requestInput(request);
    const { account, workerType: type } = await accountFromRequest(new URL(request.url), body);
    const requestId = clean(body.requestId);
    const leaveTypeId = clean(body.leaveTypeId);
    const fromDate = clean(body.fromDate);
    const toDate = clean(body.toDate);
    const reason = clean(body.reason);
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error("Leave request is invalid.");
    const workerColumn = type === "employee" ? "employee_id" : "contractor_id";
    const existing = await db().from("hr_leave_requests")
      .select("proof_path,proof_file_name,proof_mime_type,proof_file_size")
      .eq("company_id", account.companyId).eq("id", requestId).eq(workerColumn, account.id).eq("status", "pending").maybeSingle();
    if (existing.error || !existing.data) throw new Error(existing.error?.message ?? "Leave request was not found or can no longer be edited.");
    const { days, leaveType } = await validateLeaveSubmission({ account, type, leaveTypeId, fromDate, toDate, reason, excludeRequestId: requestId });
    const proofFile = validateProof(proofValue);
    if (proofFile && leaveType.code.toUpperCase() !== "SICK") throw new Error("Medical proof can be attached only to sick leave.");
    if (leaveType.code.toUpperCase() === "SICK" && days > 1 && !proofFile && !existing.data.proof_path) {
      throw new Error("Medical proof is mandatory for sick leave longer than one day.");
    }
    const proof = proofFile ? await uploadProof(account, type, proofFile) : null;
    uploadedPath = proof?.path ?? null;
    const result = await db().rpc("hr_update_workforce_leave_request_with_proof", {
      p_company_id: account.companyId,
      p_request_id: requestId,
      p_worker_type: type,
      p_profile_id: account.id,
      p_leave_type_id: leaveTypeId,
      p_start_date: fromDate,
      p_end_date: toDate,
      p_reason: reason,
      p_proof_path: proof?.path ?? existing.data.proof_path,
      p_proof_file_name: proof?.fileName ?? existing.data.proof_file_name,
      p_proof_mime_type: proof?.mimeType ?? existing.data.proof_mime_type,
      p_proof_file_size: proof?.fileSize ?? existing.data.proof_file_size
    });
    if (result.error) throw new Error(result.error.message);
    if (proof && existing.data.proof_path && existing.data.proof_path !== proof.path) await removeProof(existing.data.proof_path);
    if (leaveType.code.toUpperCase() !== "SICK" && existing.data.proof_path) await removeProof(existing.data.proof_path);
    return NextResponse.json({ ok: true, notice: "Time-off request updated." });
  } catch (error) {
    await removeProof(uploadedPath);
    return NextResponse.json({ error: userFacingError(error, "Unable to update time off.") }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const { account, workerType: type } = await accountFromRequest(new URL(request.url), body);
    const requestId = clean(body.requestId);
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error("Leave request is invalid.");
    const result = await db().rpc("hr_cancel_workforce_leave_request", {
      p_company_id: account.companyId,
      p_request_id: requestId,
      p_worker_type: type,
      p_profile_id: account.id
    });
    if (result.error) throw new Error(result.error.message);
    return NextResponse.json({ ok: true, notice: "Time-off request withdrawn." });
  } catch (error) {
    return NextResponse.json({ error: userFacingError(error, "Unable to withdraw time off.") }, { status: 400 });
  }
}
