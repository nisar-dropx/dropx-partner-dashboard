"use server";

import { prepareVehiclePayment } from "@/lib/vehicle-payment-server";
import { resubmissionQuestions } from "@/lib/payment-resubmission";
import { deliveryIdentityFields, normalizeDeliveryIdentityPolicy } from "@/lib/adhoc-delivery-identity";
import { adhocDaIdentityFields } from "@/lib/adhoc-da-identity";
import { prepareAdhocRequest, validateAdhocResubmission } from "@/lib/adhoc-vehicle-server";

import { randomInt } from "crypto";
import { waitUntil } from "@vercel/functions";
import { findRepeatedExpense } from "@/lib/expense-submission";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePagePermission, requirePagePermissionOrThrow } from "@/lib/authorization";
import {
  paymentWriteErrorMessage,
  promotePaymentRequestDraft,
  releasedDraftApprovalStatus,
  savePaymentRequestDetails
} from "@/lib/payment-request-write";
import { requireCompanyId, withCompany } from "@/lib/company-scope";
import { sendPaymentNotification } from "@/lib/payment-email-notifications";
import { canAccessPaymentLocation } from "@/lib/payment-approval-scope";
import { validatePaymentFile } from "@/lib/payment-file-types";
import { normalizePaymentModes, paymentModeLabel, type PaymentMode } from "@/lib/payment-modes";
import { hasSubmittedPaymentDetails } from "@/lib/payment-details";
import { validatePaymentQuestionDate } from "@/lib/payment-question-date-rules";
import {
  MAX_PAYMENT_REQUEST_ATTACHMENTS,
  paymentRequestAttachments,
  type PaymentRequestAttachment
} from "@/lib/payment-request-attachments";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { findPositionApprover, roleIdsWithPageEditAccess } from "@/lib/position-access";
import { loadApprovalSteps, resolveInitialApprovalTarget, resolveStepApprover, type ApprovalStepRow } from "@/lib/payment-approval-steps";
import { initialStageStatus } from "@/lib/payment-stage-policy";
import { paymentRequestCancelEligibility } from "@/lib/payment-request-cancel";
import { insertPaymentApprovalLog } from "../approvals/actions";

function clean(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  return text.length ? text : null;
}

function paymentIdentityFields(formData: FormData, rawPolicy: unknown) {
  const policy = normalizeDeliveryIdentityPolicy(rawPolicy);
  return policy === "legacy_adhoc_da"
    ? adhocDaIdentityFields(formData)
    : deliveryIdentityFields(formData, policy);
}

function required(value: FormDataEntryValue | null, field: string) {
  const text = clean(value);
  if (!text) throw new Error(`${field} is required`);
  return text;
}


function safeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
}

function paymentRequestsRedirect(params?: Record<string, string>): never {
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  redirect(`/payments/requests${query}`);
}

function expenseRequestsRedirect(params?: Record<string, string>): never {
  const query = params ? `?${new URLSearchParams(params).toString()}` : "";
  redirect(`/payments/expense-request${query}`);
}

function paymentEmailNotice(message: string, reason?: string) {
  return reason ? `${message} Email not sent: ${reason}` : message;
}

function paymentRequestErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Unable to save payment request.";
  const lower = message.toLowerCase();
  if (
    lower.includes("schema cache") ||
    lower.includes("bank_account_no") ||
    lower.includes("account_holder_name") ||
    lower.includes("contact_no") ||
    lower.includes("ifsc")
  ) {
    return "Payment request database columns are missing. Run scripts/payment_requests_v1.sql in Supabase SQL Editor, then refresh.";
  }
  if (
    lower.includes("statement timeout") ||
    lower.includes("lock timeout") ||
    lower.includes("canceling statement") ||
    lower.includes("database is not reachable")
  ) {
    return paymentWriteErrorMessage(error, message);
  }
  return message;
}

async function requirePaymentDetailsWriter(returnToExpense: boolean) {
  return requirePagePermissionOrThrow(returnToExpense ? "expense_requests" : "payment_requests", "add");
}

function missingNotNullColumn(message: string) {
  return message.match(/null value in column "([^"]+)"/i)?.[1] ?? null;
}

function isCategoryCheckError(message: string) {
  return message.toLowerCase().includes("payment_requests_category_check");
}

function schemaMissingColumn(message: string) {
  const match = message.match(/(?:column|schema cache).*['"]([a-zA-Z0-9_]+)['"]/i);
  return match?.[1] ?? null;
}

type ApproverTarget = {
  userId: string | null;
  roleId: string | null;
};

type PaymentQuestionForAction = {
  id: string;
  question_text?: string | null;
  answer_type: string;
  dropdown_options?: string | null;
  is_required: boolean;
  field_stage?: string | null;
  sort_order?: number | null;
  date_rule?: string | null;
  date_days?: number | null;
};

function validateQuestionDates(
  formData: FormData,
  questions: PaymentQuestionForAction[],
  existingAnswersByQuestionId?: Map<string, { answer_value?: string | null }>
) {
  for (const question of questions) {
    validatePaymentQuestionDate(clean(formData.get(`answers[${question.id}]`)), question, new Date(), {
      existingValue: existingAnswersByQuestionId?.get(question.id)?.answer_value ?? null,
    });
  }
}

function validateQuestionFile(file: File, question: PaymentQuestionForAction) {
  const error = validatePaymentFile(file, question.dropdown_options);
  if (error) throw new Error(`${question.question_text || "File upload"}: ${error}`);
}

function submittedQuestionFiles(formData: FormData, questionId: string) {
  return formData.getAll(`files[${questionId}]`).filter((entry): entry is File => entry instanceof File && entry.size > 0);
}

function validateQuestionFiles(files: File[], question: PaymentQuestionForAction) {
  if (files.length > MAX_PAYMENT_REQUEST_ATTACHMENTS) {
    throw new Error(`${question.question_text || "File upload"}: upload no more than ${MAX_PAYMENT_REQUEST_ATTACHMENTS} attachments.`);
  }
  files.forEach((file) => validateQuestionFile(file, question));
}

async function uploadQuestionFiles(
  admin: NonNullable<typeof supabaseAdmin>,
  companyId: string,
  requestId: string,
  questionId: string,
  files: File[]
): Promise<PaymentRequestAttachment[]> {
  const uploaded: PaymentRequestAttachment[] = [];
  for (const [index, file] of files.entries()) {
    const path = `${companyId}/${requestId}/${questionId}/${Date.now()}-${index + 1}-${safeFileName(file.name)}`;
    const { error } = await admin.storage.from("payment-request-documents").upload(path, file, { upsert: false });
    if (error) {
      if (uploaded.length) await admin.storage.from("payment-request-documents").remove(uploaded.map((attachment) => attachment.path));
      throw new Error(error.message);
    }
    uploaded.push({ path, name: file.name, size: file.size });
  }
  return uploaded;
}

async function removeQuestionFiles(admin: NonNullable<typeof supabaseAdmin>, answer: {
  file_path?: string | null;
  file_name?: string | null;
  file_size?: number | null;
  attachments?: unknown;
} | null | undefined) {
  const paths = paymentRequestAttachments(answer).map((attachment) => attachment.path);
  if (paths.length) await admin.storage.from("payment-request-documents").remove(paths);
}

function fileAnswerPayload(attachments: PaymentRequestAttachment[]) {
  const first = attachments[0] ?? null;
  return {
    answer_value: first?.name ?? null,
    file_path: first?.path ?? null,
    file_name: first?.name ?? null,
    file_size: first?.size ?? null,
    attachments
  };
}

function questionStage(question: PaymentQuestionForAction) {
  return question.field_stage === "payment" ? "payment" : "expense";
}

function questionsForStage<T extends PaymentQuestionForAction>(questions: T[] | null | undefined, stage: "expense" | "payment") {
  return (questions ?? [])
    .filter((question) => Number(question.sort_order ?? 0) > 0)
    .filter((question) => questionStage(question) === stage);
}

function randomPaymentRequestNo() {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

async function nextPaymentRequestNo(companyId: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const requestNo = randomPaymentRequestNo();
    const { data, error } = await supabaseAdmin
      .from("payment_requests")
      .select("id")
      .eq("company_id", companyId)
      .eq("request_no", requestNo)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return requestNo;
  }

  throw new Error("Unable to generate a unique payment request ID.");
}

async function approverForRoles(companyId: string, roleIds: string[], label: string, locationId?: string | null): Promise<ApproverTarget> {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
  if (!roleIds.length) throw new Error(`${label} is not configured.`);

  // Only route/notify roles that can actually click Approve on this page -
  // otherwise we hand the request to someone Settings > Roles blocks from
  // acting on it, and they bounce off /unauthorized when they try.
  const editableRoleIds = await roleIdsWithPageEditAccess(companyId, roleIds, "payment_approvals");
  const approvableRoleIds = roleIds.filter((roleId) => editableRoleIds.has(roleId));
  if (!approvableRoleIds.length) throw new Error(`No role assigned to ${label} has approval permission. Check Settings > Roles.`);
  roleIds = approvableRoleIds;

  const positionApprover = await findPositionApprover(companyId, roleIds, locationId);
  if (positionApprover) return positionApprover;

  // Product access comes from the person's People designation membership.
  // profile.role_id remains only as a legacy/dashboard fallback, so resolve
  // active, location-scoped product memberships before checking that field.
  const { data: memberships, error: membershipError } = await supabaseAdmin
    .from("company_product_memberships")
    .select("user_id, role_id, has_all_location_access, location_scope_ids")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .in("role_id", roleIds);
  if (membershipError) throw new Error(membershipError.message);

  const scopedMemberships = (memberships ?? []).filter((membership) => (
    !locationId ||
    membership.has_all_location_access ||
    (membership.location_scope_ids ?? []).includes(locationId)
  ));
  if (scopedMemberships.length) {
    const membershipByUser = new Map(scopedMemberships.map((membership) => [membership.user_id, membership]));
    const { data: membershipProfiles, error: membershipProfilesError } = await supabaseAdmin
      .from("profiles")
      .select("id, full_name")
      .eq("company_id", companyId)
      .eq("is_active", true)
      .in("id", [...membershipByUser.keys()]);
    if (membershipProfilesError) throw new Error(membershipProfilesError.message);

    const selectedProfile = [...(membershipProfiles ?? [])].sort((left, right) => {
      const leftMembership = membershipByUser.get(left.id);
      const rightMembership = membershipByUser.get(right.id);
      const roleDifference = roleIds.indexOf(leftMembership?.role_id ?? "") - roleIds.indexOf(rightMembership?.role_id ?? "");
      return roleDifference || String(left.full_name ?? "").localeCompare(String(right.full_name ?? ""));
    })[0];
    const selectedMembership = selectedProfile ? membershipByUser.get(selectedProfile.id) : null;
    if (selectedProfile && selectedMembership?.role_id) {
      return { userId: selectedProfile.id, roleId: selectedMembership.role_id };
    }
  }

  const membershipResult = await supabaseAdmin
    .from("company_product_memberships")
    .select("user_id, role_id, has_all_location_access, location_scope_ids")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .in("role_id", roleIds);
  if (membershipResult.error) throw new Error(membershipResult.error.message);

  const candidates = (membershipResult.data ?? []).filter((membership) => (
    !locationId ||
    membership.has_all_location_access ||
    (membership.location_scope_ids ?? []).includes(locationId)
  ));
  const candidateUserIds = [...new Set(candidates.map((membership) => membership.user_id).filter(Boolean))];
  if (!candidateUserIds.length) throw new Error(`No active user is assigned to any configured ${label}.`);

  const { data: approver, error } = await supabaseAdmin
    .from("profiles")
    .select("id, role_id")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .in("id", candidateUserIds)
    .order("full_name")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!approver) throw new Error(`No active user is assigned to any configured ${label}.`);

  return { userId: approver.id, roleId: approver.role_id ?? candidates[0]?.role_id ?? roleIds[0] };
}

function configuredRoleIds(roleIds: string[] | null | undefined, legacyRoleId: string | null | undefined) {
  // An empty modern array is an intentional "no role" configuration. Only
  // legacy rows where the array is absent should fall back to the old column.
  if (Array.isArray(roleIds)) return roleIds;
  return legacyRoleId ? [legacyRoleId] : [];
}

export async function createExpenseRequest(submissionId: string, formData: FormData) {
  const result = await saveExpenseRequest(submissionId, formData);
  // Next redirects throw. Keep them outside the save catch, including on mail failure.
  expenseRequestsRedirect(result);
}

async function saveExpenseRequest(submissionId: string, formData: FormData): Promise<Record<string, string>> {
  const authorization = await requirePagePermission("expense_requests", "add");
  const companyId = requireCompanyId(authorization);
  if (typeof submissionId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(submissionId)) {
    return { expenseError: "Please refresh the expense form before submitting." };
  }
  let savedNumber: string | undefined;
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const admin = supabaseAdmin;

    const locationId = required(formData.get("location_id"), "Location");
    const paymentHeadId = required(formData.get("payment_head_id"), "Payment Head");
    const amountText = required(formData.get("amount"), "Estimated Amount");
    const remarks = clean(formData.get("remarks"));

    const [locationResult, headResult] = await Promise.all([
      admin.from("stations").select("id, station_code, station_email, station_manager_email").eq("id", locationId).eq("company_id", companyId)
        .eq("is_active", true).or("hide_from_location_list.is.null,hide_from_location_list.eq.false").single(),
      admin
        .from("payment_heads")
        .select("id, code, initial_approval_role_id, initial_approval_role_ids, final_approval_role_id, final_approval_role_ids, payment_process_role_ids, payment_head_questions (id, question_text, answer_type, dropdown_options, is_required, field_stage, sort_order, date_rule, date_days)")
        .eq("id", paymentHeadId)
        .eq("company_id", companyId)
        .single()
    ]);
    if (locationResult.error) throw new Error("Location not found for this company.");
    if (headResult.error) throw new Error("Payment head not found for this company.");
    if (!authorization.hasAllLocationAccess) {
      const userEmail = authorization.email?.trim().toLowerCase() ?? "";
      const locationEmail = locationResult.data.station_email?.trim().toLowerCase();
      const managerEmail = locationResult.data.station_manager_email?.trim().toLowerCase();
      const hasScopedAccess = authorization.locationScopeIds.includes(locationResult.data.id);
      const hasEmailAccess = Boolean(userEmail && (locationEmail === userEmail || managerEmail === userEmail));
      if (!hasScopedAccess && !hasEmailAccess) {
        throw new Error("You can request expense only for your assigned locations.");
      }
    }

    const paymentProcessRoleIds = (headResult.data.payment_process_role_ids ?? []) as string[];
    if (!paymentProcessRoleIds.length) throw new Error("Payment process role is not configured for this payment head.");
    const fuelFields = await prepareVehiclePayment(companyId, headResult.data.code, locationResult.data.station_code, formData, false);
    const adhocRequest = await prepareAdhocRequest(companyId, headResult.data.code, locationResult.data.station_code, formData, headResult.data.payment_head_questions);
    const specialRequest = Boolean(adhocRequest.fields.adhoc_reason_key || fuelFields.details?.adhoc_driver);
    const approvalSteps = adhocRequest.steps ?? await loadApprovalSteps(companyId, paymentHeadId);

    const expenseQuestions = questionsForStage(headResult.data.payment_head_questions, "expense");
    validateQuestionDates(formData, expenseQuestions);
    const fileQuestions = expenseQuestions.filter((question) => question.answer_type === "file");
    for (const question of fileQuestions) {
      const files = submittedQuestionFiles(formData, question.id);
      validateQuestionFiles(files, question);
      if (question.is_required && !files.length) {
        throw new Error("Required file upload is missing.");
      }
    }

    const questionIds = [...new Set(formData.getAll("question_ids").map(String))];
    if (fileQuestions.some(q => submittedQuestionFiles(formData, q.id).length && !questionIds.includes(q.id))) {
      throw new Error("The receipt field changed. Refresh the form and attach the bill again.");
    }
    const proofs = fileQuestions.flatMap(question => submittedQuestionFiles(formData, question.id)
      .map(file => ({ questionId: question.id, file })));
    // A fresh page can retry a saved bill with a new form ID. Only reuse a
    // matching pending, simple expense after checking the actual receipt bytes.
    if (!specialRequest && !fuelFields.details && expenseQuestions.length === 1 && proofs.length === 1 && remarks) {
      const previous = await findRepeatedExpense(admin, {
        companyId, locationId, paymentHeadId, userId: authorization.userId,
        amount: Number(amountText), remarks, ...proofs[0]
      });
      if (previous) return { expenseNotice: `Request ${previous} is already pending with this receipt. No duplicate created.` };
    }
    const requestNo = await nextPaymentRequestNo(companyId);
    const workDate = new Date().toISOString().slice(0, 10);

    let approver: { userId: string | null; roleId: string | null };
    let currentApprovalRoleIds: string[];
    let currentStepOrder: number;
    let totalSteps: number | null;
    let approvalStatus: string;
    let finalApprovalRoleId: string | null;
    let finalApprovalRoleIds: string[];

    if (approvalSteps.length) {
      const target = await resolveInitialApprovalTarget(companyId, approvalSteps, locationResult.data.id);
      approver = target.approver ?? { userId: null, roleId: null };
      currentApprovalRoleIds = target.currentApprovalRoleIds;
      currentStepOrder = target.currentStepOrder;
      totalSteps = target.totalSteps;
      // A missing assignment must not create an invisible pending request.
      if (!target.approver) throw new Error("No active initial approver is assigned for this station and payment head. Ask an administrator to correct Payment Approvals in Master; this request has not been submitted.");
      approvalStatus = initialStageStatus(target.approver);
      const lastStep = approvalSteps[approvalSteps.length - 1];
      finalApprovalRoleIds = lastStep?.candidates.map((candidate) => candidate.role_id) ?? [];
      finalApprovalRoleId = finalApprovalRoleIds[0] ?? null;
    } else {
      const initialApprovalRoleIds = configuredRoleIds(headResult.data.initial_approval_role_ids, headResult.data.initial_approval_role_id);
      finalApprovalRoleIds = configuredRoleIds(headResult.data.final_approval_role_ids, headResult.data.final_approval_role_id);
      if (!finalApprovalRoleIds.length) throw new Error("Final approval role is not configured for this payment head.");
      const requesterIsInitialApprover = authorization.effectiveRoleIds.some((roleId) => initialApprovalRoleIds.includes(roleId));
      const startsWithFinalApproval = !initialApprovalRoleIds.length || requesterIsInitialApprover;
      currentApprovalRoleIds = startsWithFinalApproval ? finalApprovalRoleIds : initialApprovalRoleIds;
      approver = await approverForRoles(
        companyId,
        currentApprovalRoleIds,
        startsWithFinalApproval ? "final approver roles" : "initial approver roles",
        locationResult.data.id
      );
      currentStepOrder = startsWithFinalApproval ? 2 : 1;
      totalSteps = null;
      approvalStatus = startsWithFinalApproval ? "APPROVED" : "PENDING";
      finalApprovalRoleId = finalApprovalRoleIds[0] ?? null;
    }

    const { data: request, error: requestError } = await admin
      .from("payment_requests")
      .insert(withCompany({
        ...adhocRequest.fields,
        ...fuelFields,
        id: submissionId,
        request_no: requestNo,
        location_id: locationResult.data.id,
        location_code: locationResult.data.station_code,
        station_code: locationResult.data.station_code,
        payment_head_id: paymentHeadId,
        category: "expense",
        work_date: workDate,
        requested_for_name: locationResult.data.station_code,
        amount: null,
        amount_requested: Number(amountText),
        bank_account_no: null,
        ifsc: null,
        account_holder_name: null,
        beneficiary_account_no: null,
        beneficiary_account_number: null,
        beneficiary_ifsc: null,
        beneficiary_account_holder: null,
        contact_no: null,
        email: null,
        remarks,
        // Release to approval only once the audit entry and evidence are durable.
        status: "draft",
        approval_status: "DRAFT",
        current_step_order: currentStepOrder,
        total_steps: totalSteps,
        current_approver_user_id: approver.userId,
        current_approver_role_id: approver.roleId,
        current_approver_role_ids: currentApprovalRoleIds,
        final_approval_role_id: finalApprovalRoleId,
        final_approval_role_ids: finalApprovalRoleIds,
        payment_process_role_ids: paymentProcessRoleIds,
        requested_by: authorization.userId
      }, companyId))
      .select("id")
      .single();
    if (requestError?.code === "23505") {
      // The original POST may still be uploading. A replay must not send a second notification.
      const { data: existing } = await admin.from("payment_requests").select("request_no,status")
        .eq("company_id", companyId).eq("requested_by", authorization.userId).eq("location_id", locationId)
        .eq("payment_head_id", paymentHeadId).eq("id", submissionId).maybeSingle();
      if (existing) return { expenseNotice: `Request ${existing.request_no} already exists (${existing.status}). Check its status before retrying.` };
    }
    if (requestError) throw new Error(requestError.message);
    savedNumber = requestNo;

    await insertPaymentApprovalLog(withCompany({
      payment_request_id: request.id,
      request_id: request.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId,
      approval_cycle: 1,
      action: "created",
      comments: remarks || "Expense request created."
    }, companyId), companyId);

    if (questionIds.length) {
      const questionById = new Map(expenseQuestions.map((question) => [question.id, question]));
      const answers = [];
      for (const questionId of questionIds) {
        const question = questionById.get(questionId);
        if (question?.answer_type === "file") {
          const files = submittedQuestionFiles(formData, questionId);
          validateQuestionFiles(files, question);
          const attachments = await uploadQuestionFiles(admin, companyId, request.id, questionId, files);
          answers.push(withCompany({
            payment_request_id: request.id,
            question_id: questionId,
            ...fileAnswerPayload(attachments)
          }, companyId));
          continue;
        }

        answers.push(withCompany({
          payment_request_id: request.id,
          question_id: questionId,
          answer_value: clean(formData.get(`answers[${questionId}]`)),
          file_path: null,
          file_name: null,
          file_size: null,
          attachments: []
        }, companyId));
      }
      const { error: answersError } = await admin.from("payment_request_answers").insert(answers);
      if (answersError) throw new Error(answersError.message);
    }

    await promotePaymentRequestDraft(companyId, request.id, approvalStatus);
  } catch (error) {
    if (savedNumber) {
      console.error("Expense submission could not be confirmed", savedNumber, error);
      return { expenseWarning: `Request ${savedNumber} was recorded but submission could not be confirmed. Check its status before retrying. ${paymentRequestErrorMessage(error)}` };
    }
    return { expenseError: paymentRequestErrorMessage(error) };
  }

  // SMTP and station thread locking must never hold up the receipt or cause a retry.
  waitUntil(sendPaymentNotification({
    actorUserId: authorization.userId, companyId, eventType: "payment_request",
    remarks: clean(formData.get("remarks")), requestId: submissionId
  }).then(result => {
    if (!result.sent) console.warn("Expense notification skipped", savedNumber, result.reason);
  }).catch(error => console.error("Expense notification failed", savedNumber, error)));
  revalidatePath("/payments/expense-request");
  revalidatePath("/payments/requests");
  revalidatePath("/payments/approvals");
  revalidatePath("/payments/report");
  return { expenseNotice: `Request ${savedNumber} submitted for approval.` };
}

export async function createPaymentRequest(formData: FormData) {
  const authorization = await requirePagePermission("payment_requests", "add");
  const companyId = requireCompanyId(authorization);
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const admin = supabaseAdmin;

    const locationId = required(formData.get("location_id"), "Location");
    const paymentHeadId = required(formData.get("payment_head_id"), "Payment Head");
    const amountText = required(formData.get("amount"), "Amount");
    const paymentModeValue = clean(formData.get("payment_mode"));
    const paymentMode = paymentModeValue === "online_payment"
      ? "online_payment"
      : paymentModeValue === "upi_payment"
        ? "upi_payment"
        : "account_transfer";
    const isOnlinePayment = paymentMode === "online_payment";
    const isUpiPayment = paymentMode === "upi_payment";
    const isAccountTransfer = paymentMode === "account_transfer";
    const bankAccountNo = isAccountTransfer ? required(formData.get("bank_account_no"), "Bank Account No") : null;
    const ifsc = isAccountTransfer ? required(formData.get("ifsc"), "IFSC") : null;
    const accountHolderName = isAccountTransfer ? required(formData.get("account_holder_name"), "Acc Holder Name") : null;
    const paymentPortal = isOnlinePayment ? required(formData.get("payment_portal"), "Payment Portal") : null;
    const paymentReference = isOnlinePayment
      ? clean(formData.get("payment_reference"))
      : isUpiPayment
        ? required(formData.get("upi_id"), "UPI ID")
        : null;
    const submittedUpiHolderName = isUpiPayment ? required(formData.get("upi_account_holder_name"), "UPI Account Holder Name") : null;
    const upiVerified = clean(formData.get("upi_verified")) === "1";
    const contactNo = clean(formData.get("contact_no"));
    const email = clean(formData.get("email"));
    const remarks = clean(formData.get("remarks"));

    const [locationResult, headResult] = await Promise.all([
      admin.from("stations").select("id, station_code, station_email, station_manager_email").eq("id", locationId).eq("company_id", companyId)
        .eq("is_active", true).or("hide_from_location_list.is.null,hide_from_location_list.eq.false").single(),
      admin
        .from("payment_heads")
        .select("id, code, delivery_identity_policy, initial_approval_role_id, initial_approval_role_ids, final_approval_role_id, final_approval_role_ids, payment_process_role_ids, supported_payment_modes, requires_supporting_document, request_expense_approval, expense_approval_threshold, payment_head_questions (id, question_text, answer_type, dropdown_options, is_required, field_stage, sort_order, date_rule, date_days)")
        .eq("id", paymentHeadId)
        .eq("company_id", companyId)
        .single()
    ]);
    if (locationResult.error) throw new Error("Location not found for this company.");
    if (headResult.error) throw new Error("Payment head not found for this company.");
    if (!normalizePaymentModes(headResult.data.supported_payment_modes).includes(paymentMode)) {
      throw new Error("The selected payment method is not supported by this payment head.");
    }

    let verifiedUpiHolderName: string | null = null;
    if (isUpiPayment && paymentReference && upiVerified) {
      const verifiedContact = await admin
        .from("payment_contacts")
        .select("account_holder_name")
        .eq("company_id", companyId)
        .eq("created_by", authorization.userId)
        .ilike("upi_id", paymentReference)
        .maybeSingle();
      if (verifiedContact.error) throw new Error(verifiedContact.error.message);
      verifiedUpiHolderName = clean(verifiedContact.data?.account_holder_name);
      if (!verifiedUpiHolderName || verifiedUpiHolderName.toUpperCase() !== submittedUpiHolderName?.toUpperCase()) {
        throw new Error("UPI verification has changed. Verify the UPI ID again.");
      }
    }
    const requestedAmount = Number(amountText);
    const expenseApprovalThreshold = headResult.data.expense_approval_threshold == null ? null : Number(headResult.data.expense_approval_threshold);
    if (headResult.data.request_expense_approval && (expenseApprovalThreshold == null || requestedAmount > expenseApprovalThreshold)) {
      throw new Error("Required Expense Approval");
    }
    if (!authorization.hasAllLocationAccess) {
      const userEmail = authorization.email?.trim().toLowerCase() ?? "";
      const locationEmail = locationResult.data.station_email?.trim().toLowerCase();
      const managerEmail = locationResult.data.station_manager_email?.trim().toLowerCase();
      const hasScopedAccess = authorization.locationScopeIds.includes(locationResult.data.id);
      const hasEmailAccess = Boolean(userEmail && (locationEmail === userEmail || managerEmail === userEmail));
      if (!hasScopedAccess && !hasEmailAccess) {
        throw new Error("You can request payment only for your assigned locations.");
      }
    }
    const paymentProcessRoleIds = (headResult.data.payment_process_role_ids ?? []) as string[];
    if (!paymentProcessRoleIds.length) throw new Error("Payment process role is not configured for this payment head.");
    const fuelFields = await prepareVehiclePayment(companyId, headResult.data.code, locationResult.data.station_code, formData, true);
    const adhocRequest = await prepareAdhocRequest(companyId, headResult.data.code, locationResult.data.station_code, formData, headResult.data.payment_head_questions);
    const stagedRequest = Boolean(adhocRequest.fields.adhoc_reason_key || fuelFields.details?.adhoc_driver);
    const approvalSteps = adhocRequest.steps ?? await loadApprovalSteps(companyId, paymentHeadId);

    const requestNo = await nextPaymentRequestNo(companyId);
    const deliveryPolicy = normalizeDeliveryIdentityPolicy(headResult.data.delivery_identity_policy);
    const deliveryFields = paymentIdentityFields(formData, deliveryPolicy);
    const workDate = "delivery_work_date" in deliveryFields
      ? String(deliveryFields.delivery_work_date)
      : "adhoc_work_date" in deliveryFields
        ? String(deliveryFields.adhoc_work_date)
      : new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const legacyAccountValue = bankAccountNo ?? paymentReference ?? paymentPortal ?? locationResult.data.station_code;
    const legacyIfscValue = ifsc ?? (isUpiPayment ? "UPI" : "ONLINE");
    const legacyHolderValue = accountHolderName ?? verifiedUpiHolderName ?? submittedUpiHolderName ?? paymentPortal ?? "Online Payment";

    let approver: { userId: string | null; roleId: string | null };
    let currentApprovalRoleIds: string[];
    let currentStepOrder: number;
    let totalSteps: number | null;
    let approvalStatus: string;
    let finalApprovalRoleId: string | null;
    let finalApprovalRoleIds: string[];

    if (approvalSteps.length) {
      const target = await resolveInitialApprovalTarget(companyId, approvalSteps, locationResult.data.id);
      approver = target.approver ?? { userId: null, roleId: null };
      currentApprovalRoleIds = target.currentApprovalRoleIds;
      currentStepOrder = target.currentStepOrder;
      totalSteps = target.totalSteps;
      // Step order is not evidence of an earlier approval.
      if (!target.approver) throw new Error("No active initial approver is assigned for this station and payment head. Ask an administrator to correct Payment Approvals in Master; this request has not been submitted.");
      approvalStatus = initialStageStatus(target.approver);
      const lastStep = approvalSteps[approvalSteps.length - 1];
      finalApprovalRoleIds = lastStep?.candidates.map((candidate) => candidate.role_id) ?? [];
      finalApprovalRoleId = finalApprovalRoleIds[0] ?? null;
    } else {
      const initialApprovalRoleIds = configuredRoleIds(headResult.data.initial_approval_role_ids, headResult.data.initial_approval_role_id);
      finalApprovalRoleIds = configuredRoleIds(headResult.data.final_approval_role_ids, headResult.data.final_approval_role_id);
      if (!finalApprovalRoleIds.length) throw new Error("Final approval role is not configured for this payment head.");
      const requesterIsInitialApprover = authorization.effectiveRoleIds.some((roleId) => initialApprovalRoleIds.includes(roleId));
      const startsWithFinalApproval = !initialApprovalRoleIds.length || requesterIsInitialApprover;
      currentApprovalRoleIds = startsWithFinalApproval ? finalApprovalRoleIds : initialApprovalRoleIds;
      approver = await approverForRoles(
        companyId,
        currentApprovalRoleIds,
        startsWithFinalApproval ? "final approver roles" : "initial approver roles",
        locationResult.data.id
      );
      currentStepOrder = startsWithFinalApproval ? 2 : 1;
      totalSteps = null;
      approvalStatus = startsWithFinalApproval ? "APPROVED" : "PENDING";
      finalApprovalRoleId = finalApprovalRoleIds[0] ?? null;
    }
    const paymentQuestions = questionsForStage(headResult.data.payment_head_questions, "payment");
    validateQuestionDates(formData, paymentQuestions);
    const fileQuestions = paymentQuestions.filter((question) => question.answer_type === "file");
    for (const question of fileQuestions) {
      const files = submittedQuestionFiles(formData, question.id);
      validateQuestionFiles(files, question);
      if (question.is_required && !files.length) {
        throw new Error("Required file upload is missing.");
      }
    }

    const requestPayload = withCompany({
      ...deliveryFields,
      ...adhocRequest.fields,
        ...fuelFields,
        request_no: requestNo,
      location_id: locationResult.data.id,
      location_code: locationResult.data.station_code,
      station_code: locationResult.data.station_code,
      payment_head_id: paymentHeadId,
      work_date: workDate,
      requested_for_name: locationResult.data.station_code,
      amount: requestedAmount,
      amount_requested: requestedAmount,
      payment_mode: paymentMode,
      payment_portal: paymentPortal,
      payment_reference: paymentReference,
      bank_account_no: legacyAccountValue,
      ifsc: legacyIfscValue,
      account_holder_name: legacyHolderValue,
      beneficiary_account_no: legacyAccountValue,
      beneficiary_account_number: legacyAccountValue,
      beneficiary_ifsc: legacyIfscValue,
      beneficiary_account_holder: legacyHolderValue,
      contact_no: contactNo,
      email,
      remarks,
      status: stagedRequest ? "draft" : "pending",
      approval_status: stagedRequest ? "DRAFT" : approvalStatus,
      current_step_order: currentStepOrder,
      total_steps: totalSteps,
      current_approver_user_id: approver.userId,
      current_approver_role_id: approver.roleId,
      current_approver_role_ids: currentApprovalRoleIds,
      final_approval_role_id: finalApprovalRoleId,
      final_approval_role_ids: finalApprovalRoleIds,
      payment_process_role_ids: paymentProcessRoleIds,
      requested_by: authorization.userId
    }, companyId) as Record<string, unknown>;

    const legacyColumnValues: Record<string, unknown> = {
      category: "expense",
      station_code: locationResult.data.station_code,
      work_date: workDate,
      requested_for_name: locationResult.data.station_code,
      amount_requested: requestedAmount,
      payment_mode: paymentMode,
      payment_portal: paymentPortal,
      payment_reference: paymentReference,
      bank_account_no: legacyAccountValue,
      ifsc: legacyIfscValue,
      account_holder_name: legacyHolderValue,
      beneficiary_account_no: legacyAccountValue,
      beneficiary_account_number: legacyAccountValue,
      beneficiary_ifsc: legacyIfscValue,
      beneficiary_account_holder: legacyHolderValue
    };
    const legacyCategoryFallbacks = ["expense", "other", "advance", "reimbursement", "fuel", "location_expense"];

    const legacyValueForMissingColumn = (column: string): unknown => {
      const name = column.toLowerCase();
      if (name.includes("amount")) return Number(amountText);
      if (name.includes("payment_mode")) return paymentMode;
      if (name.includes("payment_portal") || name.includes("portal")) return paymentPortal ?? "";
      if (name.includes("payment_reference")) return paymentReference ?? "";
      if (name.includes("ifsc")) return legacyIfscValue;
      if (name.includes("account_holder") || name.includes("beneficiary_name") || name.includes("holder")) return legacyHolderValue;
      if (name.includes("account")) return legacyAccountValue;
      if (name.includes("work_date") || name.endsWith("_date") || name.includes("date")) return workDate;
      if (name.includes("station") || name.includes("location")) return locationResult.data.station_code;
      if (name.includes("requested_for") || name.includes("beneficiary")) return locationResult.data.station_code;
      if (name.includes("category")) return "expense";
      if (name.includes("head")) return headResult.data.code;
      if (name.includes("status")) return name.includes("approval") ? "PENDING" : "pending";
      if (name.includes("email")) return email ?? authorization.email ?? "not-provided@example.com";
      if (name.includes("contact") || name.includes("mobile") || name.includes("phone")) return contactNo ?? "0";
      if (name.includes("remarks") || name.includes("description") || name.includes("purpose")) return remarks ?? headResult.data.code;
      if (name === "requested_by" || name.includes("user_id")) return authorization.userId;
      if (name.includes("role_id")) return approver.roleId ?? finalApprovalRoleIds[0];
      if (name.endsWith("_id")) {
        if (name.includes("company")) return companyId;
        if (name.includes("payment_head")) return paymentHeadId;
        if (name.includes("location") || name.includes("station")) return locationResult.data.id;
        return authorization.userId;
      }
      return locationResult.data.station_code;
    };

    let request: { id: string } | null = null;
    const filledLegacyColumns = new Set<string>();
    let categoryFallbackIndex = 0;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const { data, error } = await admin
        .from("payment_requests")
        .insert(requestPayload)
        .select("id")
        .single();
      if (!error) {
        request = data;
        break;
      }
      if (isCategoryCheckError(error.message) && categoryFallbackIndex < legacyCategoryFallbacks.length - 1) {
        categoryFallbackIndex += 1;
        requestPayload.category = legacyCategoryFallbacks[categoryFallbackIndex];
        continue;
      }
      if (isCategoryCheckError(error.message) && "category" in requestPayload) {
        delete requestPayload.category;
        continue;
      }
      const missingSchemaColumn = schemaMissingColumn(error.message);
      if (deliveryPolicy !== "none" && missingSchemaColumn && ["delivery_performer_mode", "delivery_work_date", "delivery_identity_confirmed"].includes(missingSchemaColumn)) {
        throw new Error("Delivery identity tracking is not ready. No request was saved; contact support to complete the database migration.");
      }
      if (missingSchemaColumn && missingSchemaColumn in requestPayload) {
        delete requestPayload[missingSchemaColumn];
        continue;
      }
      const missingColumn = missingNotNullColumn(error.message);
      if (!missingColumn || filledLegacyColumns.has(missingColumn)) {
        throw new Error(error.message);
      }
      filledLegacyColumns.add(missingColumn);
      requestPayload[missingColumn] = legacyColumnValues[missingColumn] ?? legacyValueForMissingColumn(missingColumn);
    }
    if (!request) throw new Error("Unable to save payment request after filling legacy required fields.");

    await insertPaymentApprovalLog(withCompany({
      payment_request_id: request.id,
      request_id: request.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId,
      approval_cycle: 1,
      action: "created",
      comments: remarks || "Payment request created."
    }, companyId), companyId);

    const questionIds = formData.getAll("question_ids").map((value) => String(value));
    if (questionIds.length) {
      const questionById = new Map(paymentQuestions.map((question) => [question.id, question]));
      const answers = [];
      for (const questionId of questionIds) {
        const question = questionById.get(questionId);
        if (question?.answer_type === "file") {
          const files = submittedQuestionFiles(formData, questionId);
          validateQuestionFiles(files, question);
          const attachments = await uploadQuestionFiles(admin, companyId, request.id, questionId, files);
          answers.push(withCompany({
            payment_request_id: request.id,
            question_id: questionId,
            ...fileAnswerPayload(attachments)
          }, companyId));
          continue;
        }

        answers.push(withCompany({
          payment_request_id: request.id,
          question_id: questionId,
          answer_value: clean(formData.get(`answers[${questionId}]`)),
          file_path: null,
          file_name: null,
          file_size: null,
          attachments: []
        }, companyId));
      }
      const { error: answersError } = await admin.from("payment_request_answers").insert(answers);
      if (answersError) throw new Error(answersError.message);
    }

    if (stagedRequest) {
      await promotePaymentRequestDraft(companyId, request.id, approvalStatus);
    }
    revalidatePath("/payments/requests");
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/report");
    const emailResult = await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_request",
      remarks,
      requestId: request.id
    });
    if (!emailResult.sent) {
      paymentRequestsRedirect({
        paymentNotice: paymentEmailNotice("Payment request submitted successfully.", emailResult.reason)
      });
    }
  } catch (error) {
    paymentRequestsRedirect({
      paymentError: paymentRequestErrorMessage(error)
    });
  }

  paymentRequestsRedirect({ paymentNotice: "Payment request submitted successfully." });
}

export async function submitPaymentBankDetails(formData: FormData) {
  const returnToExpense = clean(formData.get("return_to")) === "expense";
  const authorization = await requirePaymentDetailsWriter(returnToExpense);
  const companyId = requireCompanyId(authorization);
  const requestIdForReturn = clean(formData.get("request_id"));
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const admin = supabaseAdmin;
    const requestId = required(formData.get("request_id"), "Payment request");
    const amountText = required(formData.get("amount"), "Actual Amount");
    const paymentModeValue = clean(formData.get("payment_mode"));
    if (paymentModeValue !== "account_transfer" && paymentModeValue !== "upi_payment" && paymentModeValue !== "online_payment") {
      throw new Error("Select a supported payment method.");
    }
    const paymentMode = paymentModeValue as PaymentMode;
    const isAccountTransfer = paymentMode === "account_transfer";
    const bankAccountNo = isAccountTransfer ? required(formData.get("bank_account_no"), "Bank Account No").toUpperCase() : null;
    const ifsc = isAccountTransfer ? required(formData.get("ifsc"), "IFSC").toUpperCase() : null;
    const submittedHolderName = isAccountTransfer ? required(formData.get("account_holder_name"), "Acc Holder Name") : null;
    const upiId = paymentMode === "upi_payment" ? required(formData.get("upi_id"), "UPI ID") : null;
    const submittedUpiHolderName = paymentMode === "upi_payment" ? required(formData.get("upi_account_holder_name"), "UPI Account Holder Name") : null;
    const paymentPortal = paymentMode === "online_payment" ? required(formData.get("payment_portal"), "Payment Portal") : null;
    const onlineReference = paymentMode === "online_payment" ? clean(formData.get("payment_reference")) : null;
    const bankVerified = clean(formData.get("bank_verified")) === "1";
    const upiVerified = clean(formData.get("upi_verified")) === "1";
    if (bankAccountNo && !/^[A-Z0-9]{4,30}$/.test(bankAccountNo)) throw new Error("Invalid bank account number.");
    if (ifsc && !/^[A-Z0-9]{11}$/.test(ifsc)) throw new Error("Invalid IFSC.");
    if (upiId && !/^[A-Z0-9._-]{2,256}@[A-Z0-9.-]{2,64}$/i.test(upiId)) throw new Error("Invalid UPI ID.");
    const contactNo = clean(formData.get("contact_no"));
    const email = clean(formData.get("email"));
    const remarks = clean(formData.get("remarks"));

    const { data: request, error: requestError } = await admin
      .from("payment_requests")
      .select("details, location_code, id, location_id, payment_head_id, requested_by, status, approval_status, approval_cycle, category, amount, payment_mode, payment_portal, payment_reference, bank_account_no, ifsc, account_holder_name, current_approver_user_id, current_approver_role_id, current_approver_role_ids")
      .eq("id", requestId)
      .eq("company_id", companyId)
      .single();
    if (requestError || !request) throw new Error("Payment request not found.");
    if (!canAccessPaymentLocation(authorization, request.location_id)) {
      throw new Error("You do not have access to this request location.");
    }
    if (request.requested_by !== authorization.userId) throw new Error("Only the initiator can submit bank details.");

    let accountHolderName: string | null = submittedHolderName ?? submittedUpiHolderName;
    if (isAccountTransfer && bankAccountNo && ifsc && bankVerified) {
      const verifiedContact = await admin
        .from("payment_contacts")
        .select("account_holder_name")
        .eq("company_id", companyId)
        .eq("created_by", authorization.userId)
        .ilike("bank_account_no", bankAccountNo)
        .ilike("ifsc", ifsc)
        .maybeSingle();
      if (verifiedContact.error) throw new Error(verifiedContact.error.message);
      if (!verifiedContact.data?.account_holder_name) {
        throw new Error("Verify the bank account before submitting payment details.");
      }
      accountHolderName = String(verifiedContact.data.account_holder_name).trim();
      if (!accountHolderName || accountHolderName.toUpperCase() !== submittedHolderName?.trim().toUpperCase()) {
        throw new Error("Bank verification has changed. Verify the account again.");
      }
    }
    if (paymentMode === "upi_payment" && upiId && upiVerified) {
      const verifiedContact = await admin
        .from("payment_contacts")
        .select("account_holder_name")
        .eq("company_id", companyId)
        .eq("created_by", authorization.userId)
        .ilike("upi_id", upiId)
        .maybeSingle();
      if (verifiedContact.error) throw new Error(verifiedContact.error.message);
      accountHolderName = clean(verifiedContact.data?.account_holder_name);
      if (!accountHolderName || accountHolderName.toUpperCase() !== submittedUpiHolderName?.toUpperCase()) {
        throw new Error("UPI verification has changed. Verify the UPI ID again.");
      }
    }

    const status = String(request.status ?? "").toUpperCase();
    const approvalStatus = String(request.approval_status ?? "").toUpperCase();
    const isRejectedOrReturned = ["REJECTED", "RETURNED", "CANCELLED"].includes(status) || ["REJECTED", "RETURNED", "CANCELLED"].includes(approvalStatus);
    const isAlreadyProcessing = ["PROCESSING", "PROCESSED"].includes(status) || ["PROCESSING", "PROCESSED"].includes(approvalStatus);
    const isApproved = status === "APPROVED" ||
      approvalStatus === "APPROVED" ||
      status === "OWNER_APPROVED" ||
      approvalStatus === "OWNER_APPROVED" ||
      (approvalStatus.endsWith("_APPROVED") && !request.current_approver_user_id && !request.current_approver_role_id && !(request.current_approver_role_ids?.length));
    if (hasSubmittedPaymentDetails(request)) {
      throw new Error("Payment details have already been submitted for this request.");
    }
    if (!isApproved || isRejectedOrReturned || isAlreadyProcessing) {
      throw new Error("Bank details can be submitted only after final approval.");
    }

    const { data: headData, error: headError } = await admin
      .from("payment_heads")
      .select("id, code, delivery_identity_policy, supported_payment_modes, payment_head_questions (id, question_text, answer_type, dropdown_options, is_required, field_stage, sort_order, date_rule, date_days)")
      .eq("id", request.payment_head_id)
      .eq("company_id", companyId)
      .single();
    if (headError || !headData) throw new Error("Payment head not found for this company.");
    const fuelFields = await prepareVehiclePayment(companyId, headData.code, request.location_code, formData, true, request.details, true);
    const deliveryFields = paymentIdentityFields(formData, headData.delivery_identity_policy);
    if (!normalizePaymentModes(headData.supported_payment_modes).includes(paymentMode)) {
      throw new Error("The selected payment method is not supported by this payment head.");
    }

    const paymentQuestions = questionsForStage(headData.payment_head_questions, "payment");
    validateQuestionDates(formData, paymentQuestions);
    const questionIds = formData.getAll("question_ids").map((value) => String(value));
    const questionById = new Map(paymentQuestions.map((question) => [question.id, question]));
    const questionAnswers = [];
    for (const questionId of questionIds) {
      const question = questionById.get(questionId);
      if (!question) continue;
      if (question.answer_type === "file") {
        const files = submittedQuestionFiles(formData, questionId);
        validateQuestionFiles(files, question);
        if (question.is_required && !files.length) throw new Error("Required file upload is missing.");
        const attachments = await uploadQuestionFiles(admin, companyId, request.id, questionId, files);
        questionAnswers.push(withCompany({
          payment_request_id: request.id,
          question_id: questionId,
          ...fileAnswerPayload(attachments)
        }, companyId));
        continue;
      }

      const answerValue = clean(formData.get(`answers[${questionId}]`));
      if (question.is_required && !answerValue) throw new Error("Required payment detail is missing.");
      questionAnswers.push(withCompany({
        payment_request_id: request.id,
        question_id: questionId,
        answer_value: answerValue,
        file_path: null,
        file_name: null,
        file_size: null,
        attachments: []
      }, companyId));
    }
    const answersToSave = questionAnswers;
    if (answersToSave.length) {
      const { data: existingAnswers, error: existingAnswersError } = await admin
        .from("payment_request_answers")
        .select("id, question_id, file_path, file_name, file_size, attachments")
        .eq("company_id", companyId)
        .eq("payment_request_id", request.id)
        .in("question_id", answersToSave.map((answer) => String(answer.question_id)));
      if (existingAnswersError) throw new Error(existingAnswersError.message);
      const { error: deleteAnswersError } = await admin
        .from("payment_request_answers")
        .delete()
        .eq("company_id", companyId)
        .eq("payment_request_id", request.id)
        .in("question_id", answersToSave.map((answer) => String(answer.question_id)));
      if (deleteAnswersError) throw new Error(deleteAnswersError.message);
      await Promise.all((existingAnswers ?? []).map((answer) => removeQuestionFiles(admin, answer)));
      const { error: answersError } = await admin.from("payment_request_answers").insert(answersToSave);
      if (answersError) throw new Error(answersError.message);
    }

    await savePaymentRequestDetails(companyId, request.id, {
      ...deliveryFields,
      ...fuelFields,
      amount: Number(amountText),
      payment_mode: paymentMode,
      payment_portal: paymentMode === "upi_payment" ? "UPI" : paymentPortal,
      payment_reference: upiId ?? onlineReference,
      bank_account_no: bankAccountNo,
      ifsc,
      account_holder_name: accountHolderName,
      beneficiary_account_no: bankAccountNo,
      beneficiary_account_number: bankAccountNo,
      beneficiary_ifsc: ifsc,
      beneficiary_account_holder: accountHolderName,
      contact_no: contactNo,
      email,
      remarks,
      status: "approved",
      approval_status: "APPROVED",
      updated_at: new Date().toISOString()
    });

    await insertPaymentApprovalLog(withCompany({
      payment_request_id: request.id,
      request_id: request.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId,
      approval_cycle: request.approval_cycle,
      action: "submitted",
      comments: String(request.category ?? "").toLowerCase() === "expense" || returnToExpense
        ? `Approved expense payment details submitted via ${paymentModeLabel(paymentMode)}.`
        : `Payment details submitted via ${paymentModeLabel(paymentMode)}.`
    }, companyId), companyId);

    revalidatePath("/payments/requests");
    revalidatePath("/payments/expense-request");
    revalidatePath("/payments/process");
    revalidatePath("/payments/report");
  } catch (error) {
    console.error("Payment details could not be submitted", requestIdForReturn, error);
    if (returnToExpense) {
      expenseRequestsRedirect({
        ...(requestIdForReturn ? { bank: requestIdForReturn } : {}),
        expenseError: paymentRequestErrorMessage(error)
      });
    }
    paymentRequestsRedirect({
      ...(requestIdForReturn ? { bank: requestIdForReturn } : {}),
      paymentError: paymentRequestErrorMessage(error)
    });
  }

  if (returnToExpense) {
    expenseRequestsRedirect({ expenseNotice: "Payment details submitted for payment processing." });
  }
  paymentRequestsRedirect({ paymentNotice: "Payment details submitted for payment processing." });
}

export async function completeDraftPaymentRequest(formData: FormData) {
  const returnToExpense = clean(formData.get("return_to")) === "expense";
  const authorization = await requirePaymentDetailsWriter(returnToExpense);
  const companyId = requireCompanyId(authorization);
  const redirectBack = (params: Record<string, string>): never => returnToExpense
    ? expenseRequestsRedirect(params)
    : paymentRequestsRedirect(params);
  let requestNo = "";
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const requestId = required(formData.get("request_id"), "Payment request");
    const { data: request, error: requestError } = await supabaseAdmin
      .from("payment_requests")
      .select("id, request_no, location_id, requested_by, status, approval_status, current_step_order, total_steps, current_approver_user_id, current_approver_role_id, current_approver_role_ids, remarks")
      .eq("id", requestId)
      .eq("company_id", companyId)
      .single();
    if (requestError || !request) throw new Error("Payment request not found.");
    if (!canAccessPaymentLocation(authorization, request.location_id)) {
      throw new Error("You do not have access to this request location.");
    }
    if (request.requested_by !== authorization.userId) {
      throw new Error("Only the initiator can complete this submission.");
    }
    if (String(request.status ?? "").toLowerCase() !== "draft") {
      throw new Error("This request is already submitted. Refresh to see its current status.");
    }

    const approvalStatus = String(request.approval_status ?? "").toUpperCase() === "DRAFT" || !request.approval_status
      ? releasedDraftApprovalStatus(request)
      : request.approval_status;
    await promotePaymentRequestDraft(companyId, request.id, approvalStatus);
    requestNo = request.request_no ?? "";

    waitUntil(sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_request",
      remarks: request.remarks,
      requestId: request.id
    }).catch((error) => console.error("Draft release notification failed", request.request_no, error)));
    revalidatePath("/payments/expense-request");
    revalidatePath("/payments/requests");
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/report");
  } catch (error) {
    redirectBack(returnToExpense
      ? { expenseError: paymentRequestErrorMessage(error) }
      : { paymentError: paymentRequestErrorMessage(error) });
  }

  redirectBack(returnToExpense
    ? { expenseNotice: `Request ${requestNo} submitted for approval.` }
    : { paymentNotice: `Request ${requestNo} submitted for approval.` });
}

export async function resubmitExpenseRequest(formData: FormData) {
  const authorization = await requirePagePermission("expense_requests", "add");
  const companyId = requireCompanyId(authorization);
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const admin = supabaseAdmin;
    const requestId = required(formData.get("request_id"), "Expense request");
    const amountText = required(formData.get("amount"), "Estimated Amount");
    const remarks = required(formData.get("remarks"), "Remarks");

    const { data: request, error: requestError } = await admin
      .from("payment_requests")
      .select("details, location_code, id, location_id, payment_head_id, requested_by, status, approval_status, approval_cycle")
      .eq("id", requestId)
      .eq("company_id", companyId)
      .single();
    if (requestError || !request) throw new Error("Expense request not found.");
    if (!canAccessPaymentLocation(authorization, request.location_id)) {
      throw new Error("You do not have access to this request location.");
    }
    if (request.requested_by !== authorization.userId) {
      throw new Error("Only the initiator can resubmit a returned request.");
    }

    const [locationResult, headResult, returnedApprovalResult] = await Promise.all([
      admin.from("stations").select("id, station_code").eq("id", request.location_id).eq("company_id", companyId).single(),
      admin
        .from("payment_heads")
        .select("id, code, initial_approval_role_id, initial_approval_role_ids, final_approval_role_id, final_approval_role_ids, payment_head_questions (id, question_text, answer_type, dropdown_options, is_required, field_stage, sort_order, date_rule, date_days)")
        .eq("id", request.payment_head_id)
        .eq("company_id", companyId)
        .single(),
      admin
        .from("payment_request_approvals")
        .select("action, approver_user_id, approver_role_id, created_at")
        .eq("company_id", companyId)
        .or(`payment_request_id.eq.${request.id},request_id.eq.${request.id}`)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    ]);
    if (locationResult.error) throw new Error("Location not found for this company.");
    if (headResult.error) throw new Error("Payment head not found for this company.");
    const fuelFields = await prepareVehiclePayment(companyId, headResult.data.code, locationResult.data.station_code, formData, false, request.details);
    const normalizedApprovalStatus = String(request.approval_status ?? "").toUpperCase();
    const normalizedStatus = String(request.status ?? "").toLowerCase();
    const latestReturnedApproval = String(returnedApprovalResult.data?.action ?? "").toLowerCase() === "returned"
      ? returnedApprovalResult.data
      : null;
    if (normalizedApprovalStatus !== "RETURNED" && normalizedStatus !== "returned" && !latestReturnedApproval) {
      throw new Error("Only returned requests can be resubmitted.");
    }

    await validateAdhocResubmission(companyId, request.id, formData);
    const approvalSteps = request.payment_head_id ? await loadApprovalSteps(companyId, request.payment_head_id, request.id) : [];

    let approver: ApproverTarget;
    let currentApprovalRoleIds: string[];
    let currentApprovalStep: number;
    if (approvalSteps.length) {
      const returnedRoleId = latestReturnedApproval?.approver_role_id ?? null;
      const returnedStep = returnedRoleId
        ? approvalSteps.find((step) => step.candidates.some((candidate) => candidate.role_id === returnedRoleId))
        : null;
      const targetStep = returnedStep ?? approvalSteps[0];
      const resolved = await resolveStepApprover(companyId, targetStep, request.location_id);
      currentApprovalRoleIds = targetStep.candidates.map((candidate) => candidate.role_id);
      currentApprovalStep = targetStep.step_order;
      approver = resolved ?? { userId: null, roleId: returnedRoleId ?? currentApprovalRoleIds[0] ?? null };
    } else {
      const initialApprovalRoleIds = configuredRoleIds(headResult.data.initial_approval_role_ids, headResult.data.initial_approval_role_id);
      const finalApprovalRoleIds = configuredRoleIds(headResult.data.final_approval_role_ids, headResult.data.final_approval_role_id);
      if (!finalApprovalRoleIds.length) throw new Error("Final approval role is not configured for this payment head.");

      if (latestReturnedApproval?.approver_user_id) {
        const returnedRoleId = latestReturnedApproval.approver_role_id ?? null;
        const returnedToInitialApproval = initialApprovalRoleIds.includes(returnedRoleId ?? "");
        const returnedToFinalApproval = finalApprovalRoleIds.includes(returnedRoleId ?? "");
        currentApprovalRoleIds = returnedToInitialApproval
          ? initialApprovalRoleIds
          : returnedToFinalApproval
            ? finalApprovalRoleIds
            : returnedRoleId ? [returnedRoleId] : [];
        currentApprovalStep = returnedToInitialApproval ? 1 : 2;
        approver = {
          userId: returnedToInitialApproval || returnedToFinalApproval ? null : latestReturnedApproval.approver_user_id,
          roleId: returnedRoleId
        };
      } else {
        const startsWithFinalApproval = !initialApprovalRoleIds.length;
        currentApprovalRoleIds = startsWithFinalApproval ? finalApprovalRoleIds : initialApprovalRoleIds;
        currentApprovalStep = startsWithFinalApproval ? 2 : 1;
        approver = await approverForRoles(
          companyId,
          currentApprovalRoleIds,
          startsWithFinalApproval ? "final approver roles" : "initial approver roles",
          request.location_id
        );
      }
    }

    const { data: existingAnswers, error: existingAnswersError } = await admin
      .from("payment_request_answers")
      .select("id, question_id, answer_value, file_name, file_path, file_size, attachments")
      .eq("company_id", companyId)
      .eq("payment_request_id", request.id);
    if (existingAnswersError) throw new Error(existingAnswersError.message);
    const existingAnswerByQuestionId = new Map((existingAnswers ?? []).map((answer) => [answer.question_id, answer]));
    const expenseQuestions = resubmissionQuestions(headResult.data.payment_head_questions, "expense");
    validateQuestionDates(formData, expenseQuestions, existingAnswerByQuestionId);
    const questionById = new Map(expenseQuestions.map((question) => [question.id, question]));

    for (const questionId of formData.getAll("question_ids").map(String)) {
      const question = questionById.get(questionId);
      if (!question) continue;
      const existingAnswer = existingAnswerByQuestionId.get(questionId);
      const answerPayload = withCompany({
        payment_request_id: request.id,
        question_id: questionId,
        updated_at: new Date().toISOString()
      }, companyId) as Record<string, unknown>;

      if (question.answer_type === "file") {
        const files = submittedQuestionFiles(formData, questionId);
        validateQuestionFiles(files, question);
        if (files.length) {
          const attachments = await uploadQuestionFiles(admin, companyId, request.id, questionId, files);
          await removeQuestionFiles(admin, existingAnswer);
          Object.assign(answerPayload, fileAnswerPayload(attachments));
        } else if (question.is_required && !paymentRequestAttachments(existingAnswer).length) {
          throw new Error("Required file upload is missing.");
        } else {
          continue;
        }
      } else {
        const answerValue = clean(formData.get(`answers[${questionId}]`));
        if (question.is_required && !answerValue) throw new Error("A required expense detail is missing.");
        answerPayload.answer_value = answerValue;
        answerPayload.file_path = null;
        answerPayload.file_name = null;
        answerPayload.file_size = null;
      }

      const answerWrite = existingAnswer
        ? await admin.from("payment_request_answers").update(answerPayload).eq("id", existingAnswer.id).eq("company_id", companyId)
        : await admin.from("payment_request_answers").insert(answerPayload);
      if (answerWrite.error) throw new Error(answerWrite.error.message);
    }

    const nextApprovalCycle = (Number(request.approval_cycle) || 1) + 1;
    const { error: updateError } = await admin
      .from("payment_requests")
      .update({
        ...fuelFields,
        location_code: locationResult.data.station_code,
        station_code: locationResult.data.station_code,
        amount: null,
        amount_requested: Number(amountText),
        remarks,
        status: "resubmitted",
        approval_status: currentApprovalStep === 1 ? "RE_PENDING" : "RE_CLUSTER_APPROVED",
        approval_cycle: nextApprovalCycle,
        current_step_order: currentApprovalStep,
        current_approver_user_id: approver.userId,
        current_approver_role_id: approver.roleId,
        current_approver_role_ids: currentApprovalRoleIds,
        updated_at: new Date().toISOString()
      })
      .eq("id", request.id)
      .eq("company_id", companyId);
    if (updateError) throw new Error(updateError.message);

    await insertPaymentApprovalLog(withCompany({
      payment_request_id: request.id,
      request_id: request.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId,
      approval_cycle: nextApprovalCycle,
      action: "resubmitted",
      comments: remarks
    }, companyId), companyId);

    revalidatePath("/payments/expense-request");
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/report");
  } catch (error) {
    expenseRequestsRedirect({ expenseError: paymentRequestErrorMessage(error) });
  }

  expenseRequestsRedirect({ expenseNotice: "Expense request resubmitted for approval." });
}

export async function resubmitPaymentRequest(formData: FormData) {
  const returnToExpense = clean(formData.get("return_to")) === "expense";
  const authorization = await requirePaymentDetailsWriter(returnToExpense);
  const companyId = requireCompanyId(authorization);
  const redirectBack = (params: { notice?: string; error?: string }): never => returnToExpense
    ? expenseRequestsRedirect(params.error ? { expenseError: params.error } : { expenseNotice: params.notice ?? "" })
    : paymentRequestsRedirect(params.error ? { paymentError: params.error } : { paymentNotice: params.notice ?? "" });
  let notice = "Payment request resubmitted successfully.";
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const admin = supabaseAdmin;
    const requestId = required(formData.get("request_id"), "Payment request");
    const amountText = required(formData.get("amount"), "Amount");
    const paymentModeValue = clean(formData.get("payment_mode"));
    const paymentMode = paymentModeValue === "online_payment"
      ? "online_payment"
      : paymentModeValue === "upi_payment"
        ? "upi_payment"
        : "account_transfer";
    const isOnlinePayment = paymentMode === "online_payment";
    const isUpiPayment = paymentMode === "upi_payment";
    const isAccountTransfer = paymentMode === "account_transfer";
    const bankAccountNo = isAccountTransfer ? required(formData.get("bank_account_no"), "Bank Account No").toUpperCase() : null;
    const ifsc = isAccountTransfer ? required(formData.get("ifsc"), "IFSC").toUpperCase() : null;
    const submittedAccountHolderName = isAccountTransfer ? required(formData.get("account_holder_name"), "Acc Holder Name") : null;
    const paymentPortal = isOnlinePayment ? required(formData.get("payment_portal"), "Payment Portal") : null;
    const paymentReference = isOnlinePayment
      ? clean(formData.get("payment_reference"))
      : isUpiPayment
        ? required(formData.get("upi_id"), "UPI ID")
        : null;
    const submittedUpiHolderName = isUpiPayment ? required(formData.get("upi_account_holder_name"), "UPI Account Holder Name") : null;
    const upiVerified = clean(formData.get("upi_verified")) === "1";
    const contactNo = clean(formData.get("contact_no"));
    const email = clean(formData.get("email"));
    const remarks = required(formData.get("remarks"), "Remarks");

    const { data: request, error: requestError } = await admin
      .from("payment_requests")
      .select("details, location_code, id, location_id, payment_head_id, requested_by, status, approval_status, approval_cycle, processed_at, utr_cin")
      .eq("id", requestId)
      .eq("company_id", companyId)
      .single();
    if (requestError || !request) throw new Error("Payment request not found.");
    if (!canAccessPaymentLocation(authorization, request.location_id)) {
      throw new Error("You do not have access to this request location.");
    }
    if (request.requested_by !== authorization.userId) throw new Error("Only the initiator can resubmit a returned request.");
    const nextApprovalCycle = (Number(request.approval_cycle) || 1) + 1;

    const [locationResult, headResult, returnedApprovalResult] = await Promise.all([
      admin.from("stations").select("id, station_code, station_manager_email").eq("id", request.location_id).eq("company_id", companyId).single(),
      admin
        .from("payment_heads")
        .select("id, code, initial_approval_role_id, initial_approval_role_ids, final_approval_role_id, final_approval_role_ids, payment_process_role_ids, supported_payment_modes, payment_head_questions (id, question_text, answer_type, dropdown_options, is_required, field_stage, sort_order, date_rule, date_days)")
        .eq("id", request.payment_head_id)
        .eq("company_id", companyId)
        .single(),
      admin
        .from("payment_request_approvals")
        .select("action, approver_user_id, approver_role_id, role_code, approval_cycle, created_at")
        .eq("company_id", companyId)
        .or(`payment_request_id.eq.${request.id},request_id.eq.${request.id}`)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    ]);
    if (locationResult.error) throw new Error("Location not found for this company.");
    if (headResult.error) throw new Error("Payment head not found for this company.");
    const fuelFields = await prepareVehiclePayment(companyId, headResult.data.code, locationResult.data.station_code, formData, true, request.details);
    if (!normalizePaymentModes(headResult.data.supported_payment_modes).includes(paymentMode)) {
      throw new Error("The selected payment method is not supported by this payment head.");
    }
    if (paymentReference && !isOnlinePayment && !/^[A-Z0-9._-]{2,256}@[A-Z0-9.-]{2,64}$/i.test(paymentReference)) {
      throw new Error("Invalid UPI ID.");
    }

    let verifiedUpiHolderName: string | null = null;
    if (isUpiPayment && paymentReference && upiVerified) {
      const verifiedContact = await admin
        .from("payment_contacts")
        .select("account_holder_name")
        .eq("company_id", companyId)
        .eq("created_by", authorization.userId)
        .ilike("upi_id", paymentReference)
        .maybeSingle();
      if (verifiedContact.error) throw new Error(verifiedContact.error.message);
      verifiedUpiHolderName = clean(verifiedContact.data?.account_holder_name);
      if (!verifiedUpiHolderName || verifiedUpiHolderName.toUpperCase() !== submittedUpiHolderName?.toUpperCase()) {
        throw new Error("UPI verification has changed. Verify the UPI ID again.");
      }
    }

    const normalizedApprovalStatus = String(request.approval_status ?? "").toUpperCase();
    const normalizedStatus = String(request.status ?? "").toLowerCase();
    const latestReturnedApproval =
      String(returnedApprovalResult.data?.action ?? "").toLowerCase() === "returned"
        ? returnedApprovalResult.data
        : null;
    if (
      normalizedApprovalStatus !== "RETURNED" &&
      normalizedStatus !== "returned" &&
      !latestReturnedApproval
    ) {
      throw new Error("Only returned requests can be resubmitted.");
    }

    let approver: { userId: string | null; roleId: string | null } = { userId: null, roleId: null };
    let currentApprovalRoleIds: string[] = [];
    let currentApprovalStep = 1;
    const paymentProcessRoleIds = (headResult.data.payment_process_role_ids ?? []) as string[];
    await validateAdhocResubmission(companyId, request.id, formData);
    const approvalSteps: ApprovalStepRow[] = request.payment_head_id ? await loadApprovalSteps(companyId, request.payment_head_id, request.id) : [];

    const returnedRoleId = latestReturnedApproval?.approver_role_id ?? null;
    const returnedByProcessor = String(latestReturnedApproval?.role_code ?? "").toUpperCase() === "BANK" ||
      Boolean(returnedRoleId && paymentProcessRoleIds.includes(returnedRoleId));
    let resubmittedApprovalStatus = "RE_PENDING";

    if (approvalSteps.length) {
      // Configured-step model: find which step the return happened at (by
      // matching the returning role into a step's candidates), then re-run
      // that same step's resolution - or, for a processor return, go
      // straight back to processing rather than back through approval.
      if (returnedByProcessor) {
        approver = { userId: null, roleId: returnedRoleId ?? paymentProcessRoleIds[0] ?? null };
        currentApprovalRoleIds = paymentProcessRoleIds;
        currentApprovalStep = approvalSteps.length + 1;
        resubmittedApprovalStatus = "RE_APPROVED";
      } else {
        const returnedStep = returnedRoleId
          ? approvalSteps.find((step) => step.candidates.some((candidate) => candidate.role_id === returnedRoleId))
          : null;
        const targetStep = returnedStep ?? approvalSteps[0];
        const resolved = await resolveStepApprover(companyId, targetStep, request.location_id);
        currentApprovalRoleIds = targetStep.candidates.map((candidate) => candidate.role_id);
        currentApprovalStep = targetStep.step_order;
        approver = resolved ?? { userId: null, roleId: returnedRoleId ?? currentApprovalRoleIds[0] ?? null };
        resubmittedApprovalStatus = targetStep.step_order <= 1 ? "RE_PENDING" : "RE_CLUSTER_APPROVED";
      }
    } else {
      // No configured steps yet for this payment head - legacy two-phase fallback.
      const initialApprovalRoleIds = configuredRoleIds(headResult.data.initial_approval_role_ids, headResult.data.initial_approval_role_id);
      const finalApprovalRoleIds = configuredRoleIds(headResult.data.final_approval_role_ids, headResult.data.final_approval_role_id);
      if (!finalApprovalRoleIds.length) throw new Error("Final approval role is not configured for this payment head.");

      if (returnedByProcessor) {
        approver = { userId: null, roleId: returnedRoleId ?? paymentProcessRoleIds[0] ?? null };
        currentApprovalRoleIds = paymentProcessRoleIds;
        currentApprovalStep = 3;
        resubmittedApprovalStatus = "RE_APPROVED";
      } else if (latestReturnedApproval?.approver_user_id) {
        const returnedToInitialApproval = initialApprovalRoleIds.includes(returnedRoleId ?? "");
        const returnedToFinalApproval = finalApprovalRoleIds.includes(returnedRoleId ?? "");
        currentApprovalRoleIds = returnedToInitialApproval
          ? initialApprovalRoleIds
          : returnedToFinalApproval
            ? finalApprovalRoleIds
            : returnedRoleId ? [returnedRoleId] : [];
        currentApprovalStep = returnedToInitialApproval ? 1 : 2;
        approver = {
          userId: returnedToInitialApproval || returnedToFinalApproval ? null : latestReturnedApproval.approver_user_id,
          roleId: returnedRoleId
        };
        resubmittedApprovalStatus = currentApprovalStep === 1 ? "RE_PENDING" : "RE_CLUSTER_APPROVED";
      } else {
        const startsWithFinalApproval = !initialApprovalRoleIds.length;
        currentApprovalRoleIds = startsWithFinalApproval ? finalApprovalRoleIds : initialApprovalRoleIds;
        currentApprovalStep = startsWithFinalApproval ? 2 : 1;
        approver = await approverForRoles(
          companyId,
          currentApprovalRoleIds,
          startsWithFinalApproval ? "final approver roles" : "initial approver roles",
          request.location_id
        );
        resubmittedApprovalStatus = startsWithFinalApproval ? "RE_CLUSTER_APPROVED" : "RE_PENDING";
      }
    }

    const { data: existingAnswers } = await admin
      .from("payment_request_answers")
      .select("id, question_id, answer_value, file_name, file_path, file_size, attachments")
      .eq("company_id", companyId)
      .eq("payment_request_id", request.id);
    const existingAnswerByQuestionId = new Map((existingAnswers ?? []).map((answer) => [answer.question_id, answer]));

    const questionIds = formData.getAll("question_ids").map((value) => String(value));
    if (questionIds.length) {
      const paymentQuestions = resubmissionQuestions(headResult.data.payment_head_questions, "payment");
      validateQuestionDates(formData, paymentQuestions, existingAnswerByQuestionId);
      const questionById = new Map(paymentQuestions.map((question) => [question.id, question]));
      for (const questionId of questionIds) {
        const question = questionById.get(questionId);
        if (!question) continue;
        const existingAnswer = existingAnswerByQuestionId.get(questionId);
        const answerPayload = withCompany({
          payment_request_id: request.id,
          question_id: questionId,
          updated_at: new Date().toISOString()
        }, companyId) as Record<string, unknown>;

        if (question.answer_type === "file") {
          const files = submittedQuestionFiles(formData, questionId);
          validateQuestionFiles(files, question);
          if (files.length) {
            const attachments = await uploadQuestionFiles(admin, companyId, request.id, questionId, files);
            await removeQuestionFiles(admin, existingAnswer);
            Object.assign(answerPayload, fileAnswerPayload(attachments));
          } else if (question.is_required && !paymentRequestAttachments(existingAnswer).length) {
            throw new Error("Required file upload is missing.");
          } else {
            continue;
          }
        } else {
          answerPayload.answer_value = clean(formData.get(`answers[${questionId}]`));
          answerPayload.file_path = null;
          answerPayload.file_name = null;
          answerPayload.file_size = null;
        }

        const answerWrite = existingAnswer
          ? await admin.from("payment_request_answers").update(answerPayload).eq("id", existingAnswer.id).eq("company_id", companyId)
          : await admin.from("payment_request_answers").insert(answerPayload);
        if (answerWrite.error) throw new Error(answerWrite.error.message);
      }
    }

    const legacyAccountValue = bankAccountNo ?? paymentReference ?? paymentPortal ?? locationResult.data.station_code;
    const legacyIfscValue = ifsc ?? (isUpiPayment ? "UPI" : "ONLINE");
    const legacyHolderValue = submittedAccountHolderName ?? verifiedUpiHolderName ?? submittedUpiHolderName ?? paymentPortal ?? "Online Payment";
    const statusPayload = {
        status: "resubmitted",
        approval_status: resubmittedApprovalStatus,
        approval_cycle: nextApprovalCycle,
        current_step_order: currentApprovalStep,
        current_approver_user_id: approver.userId,
        current_approver_role_id: approver.roleId,
        current_approver_role_ids: currentApprovalRoleIds
      };

    const { error: updateError } = await admin
      .from("payment_requests")
      .update({
        ...fuelFields,
        location_code: locationResult.data.station_code,
        station_code: locationResult.data.station_code,
        amount: Number(amountText),
        // Keep the expense estimate when actual payment details are resubmitted.
        payment_mode: paymentMode,
        payment_portal: isUpiPayment ? "UPI" : paymentPortal,
        payment_reference: paymentReference,
        bank_account_no: legacyAccountValue,
        ifsc: legacyIfscValue,
        account_holder_name: legacyHolderValue,
        beneficiary_account_no: legacyAccountValue,
        beneficiary_account_number: legacyAccountValue,
        beneficiary_ifsc: legacyIfscValue,
        beneficiary_account_holder: legacyHolderValue,
        contact_no: contactNo,
        email,
        remarks,
        ...statusPayload,
        updated_at: new Date().toISOString()
      })
      .eq("id", request.id)
      .eq("company_id", companyId);
    if (updateError) throw new Error(updateError.message);

    await insertPaymentApprovalLog(withCompany({
        payment_request_id: request.id,
        request_id: request.id,
        approver_user_id: authorization.userId,
        approver_role_id: authorization.roleId,
        approval_cycle: nextApprovalCycle,
        action: "resubmitted",
        comments: remarks
      }, companyId), companyId);

    revalidatePath("/payments/requests");
    revalidatePath("/payments/expense-request");
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/process");
    revalidatePath("/payments/report");
    const emailResult = await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_request",
      remarks,
      requestId: request.id
    });
    // Redirect after the try block: redirect() throws, and the catch would report it as a failure.
    if (!emailResult.sent) notice = paymentEmailNotice(notice, emailResult.reason);
  } catch (error) {
    redirectBack({ error: paymentRequestErrorMessage(error) });
  }

  redirectBack({ notice });
}

export async function cancelPaymentRequest(formData: FormData) {
  const authorization = await requirePagePermission("payment_requests", "add");
  const companyId = requireCompanyId(authorization);
  let requestNo = "";
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
    const admin = supabaseAdmin;
    const requestId = required(formData.get("request_id"), "Payment request");
    const reason = required(formData.get("cancel_reason"), "Reason for cancelling");
    if (reason.length > 1000) throw new Error("Keep the reason under 1000 characters.");

    const { data: request, error: requestError } = await admin
      .from("payment_requests")
      .select("id, request_no, location_id, requested_by, status, approval_status, approval_cycle")
      .eq("id", requestId)
      .eq("company_id", companyId)
      .single();
    if (requestError || !request) throw new Error("Payment request not found.");
    if (!canAccessPaymentLocation(authorization, request.location_id)) {
      throw new Error("You do not have access to this request location.");
    }
    requestNo = request.request_no ?? "";

    const approvals = await admin
      .from("payment_request_approvals")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("action", "approved")
      .or(`payment_request_id.eq.${request.id},request_id.eq.${request.id}`);
    if (approvals.error) throw new Error(approvals.error.message);
    const eligibility = paymentRequestCancelEligibility(request, authorization.userId, (approvals.count ?? 0) > 0);
    if (!eligibility.allowed) throw new Error(eligibility.reason);

    // Logged before the status change: if the log can't be written (e.g. the action check
    // migration hasn't run), nothing changes and the requester sees the error.
    await insertPaymentApprovalLog(withCompany({
      payment_request_id: request.id,
      request_id: request.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId,
      approval_cycle: Number(request.approval_cycle) || 1,
      action: "cancelled",
      comments: reason
    }, companyId), companyId);

    const { error: updateError } = await admin
      .from("payment_requests")
      .update({
        status: "cancelled",
        approval_status: "CANCELLED",
        current_approver_user_id: null,
        current_approver_role_id: null,
        current_approver_role_ids: [],
        updated_at: new Date().toISOString()
      })
      .eq("id", request.id)
      .eq("company_id", companyId);
    if (updateError) throw new Error(updateError.message);

    revalidatePath("/payments/requests");
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/report");
  } catch (error) {
    paymentRequestsRedirect({ paymentError: paymentRequestErrorMessage(error) });
  }

  paymentRequestsRedirect({ paymentNotice: `Payment request ${requestNo} cancelled.` });
}
