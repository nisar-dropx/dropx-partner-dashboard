import { isPaymentProcessingState, canProcessPayment } from "@/lib/payment-processing-policy";
import { AppShell } from "@/components/app-shell";
import { PaymentProcessPanel } from "@/components/payment-process-panel";
import { updatePaymentProcessStatus } from "@/app/payments/process/actions";
import { isCompanyOwner, requirePagePermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { dashboardDateInputValue } from "@/lib/date-format";
import { loadPayAdvanceWorkerContexts, type PayAdvanceWorkerContext } from "@/lib/pay-advance-payment-context";
import { workerCodeFromDetails } from "@/lib/pay-advance-worker-facts";
import { readAllRows } from "@/lib/supabase-pagination";
import { supabaseAdmin } from "@/lib/supabase-admin";

import type { FinanceReview } from "@/components/finance-payment-check";

type PaymentBankRow = {
  id: string;
  bank_code: string;
  display_name: string;
  account_no: string;
  ifsc: string;
  is_active: boolean;
};

type PaymentRequestRow = {
  id: string;
  request_no: string;
  location_id: string | null;
  location_code: string;
  location_name?: string | null;
  payment_head_id: string;
  amount: number | null;
  amount_requested: number | null;
  bank_paid_amount?: number | null;
  payment_mode: string | null;
  payment_portal: string | null;
  payment_reference: string | null;
  beneficiary_account_number: string | null;
  beneficiary_account_no: string | null;
  beneficiary_account_holder: string | null;
  beneficiary_ifsc: string | null;
  bank_account_no: string | null;
  ifsc: string | null;
  account_holder_name: string | null;
  contact_no: string | null;
  email: string | null;
  remarks: string | null;
  requested_by: string | null;
  processed_at: string | null;
  status: string;
  approval_status: string | null;
  approval_routing_reason: string | null;
  current_approver_user_id: string | null;
  current_approver_role_id: string | null;
  current_approver_role_ids: string[] | null;
  payment_process_role_ids: string[] | null;
  created_at: string;
  adhoc_reason_key: string | null;
  work_date: string | null;
  source_type: string | null;
  source_id: string | null;
  requested_for_name: string | null;
  category: string | null;
  details: { worker_code?: string | null } | null;
  payment_heads?: { name: string; code: string } | null;
  payment_details?: Array<{ id: string; label: string; value: string | null; file_name: string | null }>;
  payment_history?: PaymentHistoryRow[];
};

function hasPaymentDetails(request: PaymentRequestRow) {
  if (request.amount == null) return false;
  if (request.payment_mode === "online_payment") return Boolean(request.payment_portal?.trim());
  if (request.payment_mode === "upi_payment") return Boolean(request.payment_reference?.trim() && (request.beneficiary_account_holder || request.account_holder_name)?.trim());
  return Boolean((request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no)?.trim() && (request.beneficiary_ifsc || request.ifsc)?.trim() && (request.beneficiary_account_holder || request.account_holder_name)?.trim());
}

function isFinalApprovedForPayment(request: PaymentRequestRow) {
  const status = String(request.status ?? "").toUpperCase();
  const approvalStatus = String(request.approval_status ?? "").toUpperCase();
  const hasCurrentApprover = Boolean(
    request.current_approver_user_id ||
    request.current_approver_role_id ||
    request.current_approver_role_ids?.length
  );
  if (hasCurrentApprover) return false;
  return status === "APPROVED" ||
    status === "OWNER_APPROVED" ||
    approvalStatus === "APPROVED" ||
    approvalStatus === "FINAL_APPROVED" ||
    approvalStatus === "OWNER_APPROVED" ||
    approvalStatus === "RE_APPROVED";
}

type PaymentApprovalRow = {
  id: string;
  payment_request_id: string;
  action: string;
  comments: string | null;
  created_at: string;
  approver_user_id: string | null;
  approver_role_id: string | null;
};

type PaymentHistoryRow = {
  id: string;
  action: string;
  actor: string;
  role: string;
  comments: string | null;
  created_at: string;
};

type PaymentAnswerRow = {
  id: string;
  payment_request_id: string;
  answer_value: string | null;
  file_name: string | null;
  payment_head_questions?: { question_text: string; sort_order: number | null } | Array<{ question_text: string; sort_order: number | null }> | null;
};

const PROCESS_DETAIL_BATCH_SIZE = 50;

function chunkValues<T>(values: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function firstRelation<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function isProcessedPayment(request: PaymentRequestRow) {
  const status = String(request.status ?? "").toUpperCase();
  const approvalStatus = String(request.approval_status ?? "").toUpperCase();
  return status === "PROCESSED" || approvalStatus === "PROCESSED" || Boolean(request.processed_at);
}

function isReadyForPaymentProcess(request: PaymentRequestRow) {
  const isOnlinePayment = (request.payment_mode ?? "account_transfer") === "online_payment";
  const isUpiPayment = request.payment_mode === "upi_payment";
  const hasPaymentDetails = isOnlinePayment
    ? Boolean(request.amount != null && request.payment_portal?.trim())
    : isUpiPayment
      ? Boolean(request.amount != null && request.payment_reference?.trim())
    : Boolean(
      request.amount != null &&
      (request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no)?.trim() &&
      (request.beneficiary_ifsc || request.ifsc)?.trim() &&
      (request.beneficiary_account_holder || request.account_holder_name)?.trim()
    );
  return hasPaymentDetails && (isPaymentProcessingState(request) || isProcessedPayment(request));
}

function canSeePaymentProcessRequest(
  request: PaymentRequestRow,
  userId: string | null,
  effectiveRoleIds: string[],
  canSeeAllFinalApproved: boolean
) {
  if (canSeeAllFinalApproved) return true;
  const isReturnedToThisUser = String(request.approval_status ?? "").toUpperCase() === "RE_APPROVED" && request.current_approver_user_id === userId;
  return isReturnedToThisUser || (request.payment_process_role_ids ?? []).some((roleId) => effectiveRoleIds.includes(roleId));
}

async function loadPaymentProcess(
  companyId: string,
  userId: string | null,
  effectiveRoleIds: string[],
  canSeeAllFinalApproved: boolean,
  hasAllLocationAccess: boolean,
  locationScopeIds: string[]
) {
  if (!supabaseAdmin) {
    return {
      banks: [] as PaymentBankRow[],
      requests: [] as PaymentRequestRow[],
      awaitingDetails: [] as PaymentRequestRow[],
      error: "Supabase service role key is not configured."
    };
  }
  if (!effectiveRoleIds.length && !canSeeAllFinalApproved) {
    return { banks: [] as PaymentBankRow[], requests: [] as PaymentRequestRow[], awaitingDetails: [] as PaymentRequestRow[], error: "Payment process role is not available." };
  }
  const admin = supabaseAdmin;

  // Paginate past Supabase's default 1,000-row cap. Older approved payouts (e.g. 0R43OER7ZI)
  // were invisible because ~1,800 processed rows filled the first page by created_at.
  let requestsQuery = supabaseAdmin
    .from("payment_requests")
    .select("id, request_no, location_id, location_code, payment_head_id, amount, amount_requested, bank_paid_amount, payment_mode, payment_portal, payment_reference, beneficiary_account_number, beneficiary_account_no, beneficiary_ifsc, beneficiary_account_holder, bank_account_no, ifsc, account_holder_name, contact_no, email, remarks, requested_by, processed_at, status, approval_status, approval_routing_reason, current_approver_user_id, current_approver_role_id, current_approver_role_ids, payment_process_role_ids, created_at, adhoc_reason_key, work_date, source_type, source_id, requested_for_name, category, details, payment_heads ( name, code )")
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (!hasAllLocationAccess) {
    requestsQuery = locationScopeIds.length
      ? requestsQuery.in("location_id", locationScopeIds)
      : requestsQuery.limit(0);
  }

  const [banksResult, requestsResult] = await Promise.all([
    supabaseAdmin
      .from("payment_banks")
      .select("id, bank_code, display_name, account_no, ifsc, is_active")
      .eq("company_id", companyId)
      .eq("is_active", true)
      .order("display_name"),
    hasAllLocationAccess || locationScopeIds.length ? readAllRows(requestsQuery) : Promise.resolve({ data: [], error: null })
  ]);

  const error = banksResult.error?.message || requestsResult.error?.message || null;
  if (error) return { banks: [] as PaymentBankRow[], requests: [] as PaymentRequestRow[], awaitingDetails: [] as PaymentRequestRow[], error };
  const visibleRows = ((requestsResult.data ?? []) as unknown as PaymentRequestRow[])
    .filter((request) => hasAllLocationAccess || Boolean(request.location_id && locationScopeIds.includes(request.location_id)))
    .filter((request) => canSeePaymentProcessRequest(request, userId, effectiveRoleIds, canSeeAllFinalApproved));
  const requestRows = visibleRows
    .filter(isReadyForPaymentProcess)
    .filter((request) => canSeeAllFinalApproved || String(request.approval_status ?? "").toUpperCase() !== "RE_APPROVED" || request.current_approver_user_id === userId || (request.current_approver_role_ids ?? []).some((roleId) => effectiveRoleIds.includes(roleId)))
    // Keep unpaid/processing ahead of already-paid history in the working list.
    .sort((left, right) => {
      const leftDone = isProcessedPayment(left) ? 1 : 0;
      const rightDone = isProcessedPayment(right) ? 1 : 0;
      if (leftDone !== rightDone) return leftDone - rightDone;
      return String(right.created_at).localeCompare(String(left.created_at));
    });
  const awaitingDetailsRows = visibleRows.filter((request) => isFinalApprovedForPayment(request) && !hasPaymentDetails(request));
  // Enrich every actionable row; only a recent processed slice needs full history in the modal.
  const detailRequestIds = [
    ...requestRows.filter((request) => !isProcessedPayment(request)).map((request) => request.id),
    ...requestRows.filter(isProcessedPayment).slice(0, 150).map((request) => request.id)
  ];
  const requestIds = Array.from(new Set(detailRequestIds));
  const requestIdBatches = chunkValues(requestIds, PROCESS_DETAIL_BATCH_SIZE);
  const [answerBatchResults, approvalBatchResults] = requestIds.length ? await Promise.all([
    Promise.all(requestIdBatches.map((batch) => admin
      .from("payment_request_answers")
      .select("id, payment_request_id, answer_value, file_name, payment_head_questions ( question_text, sort_order )")
      .eq("company_id", companyId)
      .in("payment_request_id", batch))),
    Promise.all(requestIdBatches.map((batch) => admin
      .from("payment_request_approvals")
      .select("id, payment_request_id, action, comments, created_at, approver_user_id, approver_role_id")
      .eq("company_id", companyId)
      .in("payment_request_id", batch)
      .order("created_at", { ascending: true })))
  ]) : [[], []];
  const answersResult = {
    data: answerBatchResults.flatMap((result) => result.data ?? []),
    error: answerBatchResults.find((result) => result.error)?.error ?? null
  };
  const approvalsResult = {
    data: approvalBatchResults.flatMap((result) => result.data ?? []),
    error: approvalBatchResults.find((result) => result.error)?.error ?? null
  };
  const relatedError = answersResult.error?.message || approvalsResult.error?.message;
  if (relatedError) return { banks: [] as PaymentBankRow[], requests: [] as PaymentRequestRow[], awaitingDetails: [] as PaymentRequestRow[], error: relatedError };
  const detailsByRequest = new Map<string, PaymentRequestRow["payment_details"]>();
  ((answersResult.data ?? []) as unknown as PaymentAnswerRow[])
    .sort((a, b) => Number(firstRelation(a.payment_head_questions)?.sort_order ?? 0) - Number(firstRelation(b.payment_head_questions)?.sort_order ?? 0))
    .forEach((answer) => {
      const details = detailsByRequest.get(answer.payment_request_id) ?? [];
      details.push({
        id: answer.id,
        label: firstRelation(answer.payment_head_questions)?.question_text ?? "Field",
        value: answer.answer_value,
        file_name: answer.file_name
      });
      detailsByRequest.set(answer.payment_request_id, details);
    });
  const approvalRows = (approvalsResult.data ?? []) as PaymentApprovalRow[];
  const profileIds = Array.from(new Set([
    ...requestRows.map((request) => request.requested_by),
    ...approvalRows.map((approval) => approval.approver_user_id)
  ].filter(Boolean))) as string[];
  const roleIds = Array.from(new Set(approvalRows.map((approval) => approval.approver_role_id).filter(Boolean))) as string[];
  const locationCodes = Array.from(new Set([...requestRows, ...awaitingDetailsRows].map((request) => request.location_code).filter(Boolean)));
  const [profilesResult, rolesResult, locationsResult] = await Promise.all([
    profileIds.length ? supabaseAdmin.from("profiles").select("id, full_name, email").eq("company_id", companyId).in("id", profileIds) : { data: [], error: null },
    roleIds.length ? supabaseAdmin.from("user_roles").select("id, name, code").eq("company_id", companyId).in("id", roleIds) : { data: [], error: null },
    locationCodes.length ? supabaseAdmin.from("stations").select("station_code, station_name, city").eq("company_id", companyId).in("station_code", locationCodes) : { data: [], error: null }
  ]);
  const identityError = profilesResult.error?.message || rolesResult.error?.message || locationsResult.error?.message;
  if (identityError) return { banks: [] as PaymentBankRow[], requests: [] as PaymentRequestRow[], awaitingDetails: [] as PaymentRequestRow[], error: identityError };
  const profilesById = new Map((profilesResult.data ?? []).map((profile) => [profile.id, profile]));
  const rolesById = new Map((rolesResult.data ?? []).map((role) => [role.id, role]));
  const locationsByCode = new Map((locationsResult.data ?? []).map((location) => [location.station_code, location.station_name || location.city || null]));
  const approvalsByRequest = new Map<string, PaymentApprovalRow[]>();
  approvalRows.forEach((approval) => {
    const rows = approvalsByRequest.get(approval.payment_request_id) ?? [];
    rows.push(approval);
    approvalsByRequest.set(approval.payment_request_id, rows);
  });
  return {
    banks: (banksResult.data ?? []) as PaymentBankRow[],
    awaitingDetails: awaitingDetailsRows.map((request) => ({
      ...request,
      location_name: locationsByCode.get(request.location_code) ?? null,
      payment_heads: firstRelation(request.payment_heads),
      payment_details: [],
      payment_history: []
    })),
    requests: requestRows.map((request) => ({
        can_bank_export: canProcessPayment({ userId: userId ?? "", effectiveRoleIds, hasAllLocationAccess, locationScopeIds }, request, canSeeAllFinalApproved),
        ...request,
        location_name: locationsByCode.get(request.location_code) ?? null,
        payment_heads: firstRelation(request.payment_heads),
        payment_details: detailsByRequest.get(request.id) ?? [],
        payment_history: (() => {
          const approvalHistory = approvalsByRequest.get(request.id) ?? [];
          const requester = request.requested_by ? profilesById.get(request.requested_by) : null;
          const history: PaymentHistoryRow[] = approvalHistory.map((approval) => {
            const actor = approval.approver_user_id ? profilesById.get(approval.approver_user_id) : null;
            const role = approval.approver_role_id ? rolesById.get(approval.approver_role_id) : null;
            const roleLabel = role?.name ?? role?.code ?? (approval.action.toLowerCase() === "created" ? "Requester" : "-");
            const locationLabel = `${request.location_code}${locationsByCode.get(request.location_code) ? ` - ${locationsByCode.get(request.location_code)}` : ""}`;
            const isLocationEntry = String(role?.code || role?.name || "").trim().toLowerCase() === "location";
            return {
              id: approval.id,
              action: approval.action,
              actor: isLocationEntry ? locationLabel : actor?.full_name ?? actor?.email ?? "System",
              role: roleLabel,
              comments: approval.comments,
              created_at: approval.created_at
            };
          });
          if (!history.some((entry) => entry.action.toLowerCase() === "created")) {
            history.unshift({
              id: `created-${request.id}`,
              action: "created",
              actor: requester?.full_name ?? requester?.email ?? request.location_code,
              role: "Requester",
              comments: request.remarks || "Payment request created.",
              created_at: request.created_at
            });
          }
          if (request.processed_at && !history.some((entry) => entry.action.toLowerCase() === "processed")) {
            history.push({
              id: `processed-${request.id}`,
              action: "processed",
              actor: "System",
              role: "Payment processing",
              comments: "Payment processing completed.",
              created_at: request.processed_at
            });
          }
          return history.sort((first, second) => new Date(first.created_at).getTime() - new Date(second.created_at).getTime());
        })()
      })),
    error: null
  };
}

export const dynamic = "force-dynamic";

export default async function PaymentProcessPage({
  searchParams
}: {
  searchParams?: { processError?: string; processNotice?: string };
}) {
  const authorization = await requirePagePermission("payment_process", "access");
  const companyId = requireCompanyId(authorization);
  const pagePermission = authorization.permissions.payment_process;
  const canSeeAllFinalApproved = isCompanyOwner(authorization);
  const { banks, requests, awaitingDetails, error } = await loadPaymentProcess(
    companyId,
    authorization.userId,
    authorization.effectiveRoleIds,
    canSeeAllFinalApproved,
    authorization.hasAllLocationAccess,
    authorization.locationScopeIds
  );
  let advanceContexts = new Map<string, PayAdvanceWorkerContext>();
  if (!error) {
    try {
      advanceContexts = await loadPayAdvanceWorkerContexts(companyId, requests.map((request) => ({
        id: request.id,
        sourceId: request.source_id,
        sourceType: request.source_type ?? (request.category === "pay_advance" ? "pay_advance" : null),
        requestedForName: request.requested_for_name,
        workerCode: workerCodeFromDetails(request.details),
        createdAt: request.created_at,
        workDate: request.work_date
      })));
    } catch {
      advanceContexts = new Map();
    }
  }
  const today = dashboardDateInputValue();
  const reviews = new Map<string, FinanceReview>();
  const open = requests.filter(r => !["processed", "paid"].includes(r.status.toLowerCase()));
  if (supabaseAdmin && !error) {
    for (let i = 0; i < open.length; i += 200) {
      const result = await supabaseAdmin.rpc("fin_review_list", {
        co: companyId, actor: authorization.userId, ids: open.slice(i, i+200).map(r => r.id)
      });
      if (result.error) break;
      for (const item of (result.data ?? []) as FinanceReview[]) reviews.set(item.id, item);
    }
  }

  return (
    <AppShell active="Payment Process" pageCode="payment_process">
      {pagePermission.canEdit && !authorization.readOnly && authorization.effectiveRoleCodes?.some(code => ["FINANCE_ACE","FINANCE_FINMGR"].includes(code)) &&
        <div style={{display:"flex",justifyContent:"flex-end",marginBottom:8}}>
          <a className="button secondary compact" href="/payments/process/associates">Reactivate DA ID</a>
        </div>}
      {open.length > reviews.size && <p role="alert">Finance checks could not load. Release is disabled for unverified rows.</p>}
      {error ? (
        <section className="panel message-panel error">
          <div className="panel-body">
            <strong>Payment process setup needed</strong>
            <p className="subtle" style={{ marginTop: 6 }}>{error} Run `scripts/payment_banks_v1.sql` and `scripts/payment_requests_v1.sql` in Supabase SQL Editor, then refresh.</p>
          </div>
        </section>
      ) : null}

      {searchParams?.processError || searchParams?.processNotice ? (
        <section className={`panel message-panel ${searchParams.processError ? "error" : "success"}`}>
          <div className="panel-body">
            <strong>{searchParams.processError ? "Payment process not finalized" : "Payment process finalized"}</strong>
            <p className="subtle" style={{ marginTop: 6 }}>{searchParams.processError || searchParams.processNotice}</p>
          </div>
        </section>
      ) : null}

      {!error && pagePermission.canView ? (
        <PaymentProcessPanel
          awaitingDetails={awaitingDetails.map((request) => ({
            id: request.id,
            request_no: request.request_no,
            can_bank_export: "can_bank_export" in request ? Boolean(request.can_bank_export) : false,
            location_code: request.location_code,
            location_name: request.location_name ?? null,
            amount: request.amount,
            amount_requested: request.amount_requested,
            bank_paid_amount: request.bank_paid_amount,
            payment_mode: request.payment_mode,
            payment_portal: request.payment_portal,
            payment_reference: request.payment_reference,
            odcd: request.adhoc_reason_key==="odcd_absent",
            review: reviews.get(request.id),
            bank_account_no: request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no,
            ifsc: request.beneficiary_ifsc || request.ifsc,
            account_holder_name: request.beneficiary_account_holder || request.account_holder_name,
            contact_no: request.contact_no,
            email: request.email,
            request_remarks: request.remarks,
            payment_details: [],
            payment_history: [],
            status: request.status,
            approval_status: request.approval_status,
            initial_approval_bypassed: request.approval_routing_reason === "Initial approval bypassed",
            created_at: request.created_at,
            payment_head_name: request.payment_heads?.name ?? null
          }))}
          banks={banks.map((bank) => ({
            id: bank.id,
            bank_code: bank.bank_code,
            display_name: bank.display_name,
            account_no: bank.account_no
          }))}
          canEdit={pagePermission.canEdit && !authorization.readOnly}
          requests={requests.map((request) => ({
            id: request.id,
            request_no: request.request_no,
            can_bank_export: "can_bank_export" in request ? Boolean(request.can_bank_export) : false,
            location_code: request.location_code,
            location_name: request.location_name ?? null,
            amount: request.amount,
            amount_requested: request.amount_requested,
            bank_paid_amount: request.bank_paid_amount,
            payment_mode: request.payment_mode,
            payment_portal: request.payment_portal,
            payment_reference: request.payment_reference,
            odcd: request.adhoc_reason_key==="odcd_absent",
            review: reviews.get(request.id),
            bank_account_no: request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no,
            ifsc: request.beneficiary_ifsc || request.ifsc,
            account_holder_name: request.beneficiary_account_holder || request.account_holder_name,
            contact_no: request.contact_no,
            email: request.email,
            request_remarks: request.remarks,
            payment_details: request.payment_details ?? [],
            payment_history: request.payment_history ?? [],
            status: request.status,
            approval_status: request.approval_status,
            initial_approval_bypassed: request.approval_routing_reason === "Initial approval bypassed",
            created_at: request.created_at,
            payment_head_name: request.payment_heads?.name ?? null,
            advance_context: advanceContexts.get(request.id) ?? null
          }))}
          processAction={updatePaymentProcessStatus}
          today={today}
        />
      ) : null}
    </AppShell>
  );
}
