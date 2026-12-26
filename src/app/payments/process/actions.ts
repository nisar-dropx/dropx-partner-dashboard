"use server";

import * as XLSX from "xlsx";
import {canProcessPayment} from "@/lib/payment-processing-policy";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isCompanyOwner, requirePagePermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { sendPaymentLocationNotification, sendPaymentNotification } from "@/lib/payment-email-notifications";
import { notifyReimbursementPayment } from "@/lib/reimbursement-payment-notifications";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { insertPaymentApprovalLog } from "../approvals/actions";

type BankFinalizeRow = {
  requestNo: string;
  creditAccount: string;
  ifsc: string;
  debitAmount: number;
  status: string;
  utrCin: string;
  remarks: string;
};

type PaymentRequestFinalizeRow = {
  location_id: string | null;
  payment_process_role_ids: string[] | null;
  id: string;
  request_no: string;
  amount: number | null;
  amount_requested: number | null;
  payment_mode: string | null;
  bank_account_no: string | null;
  beneficiary_account_no: string | null;
  beneficiary_account_number: string | null;
  ifsc: string | null;
  beneficiary_ifsc: string | null;
  status?: string | null;
  approval_status?: string | null;
  current_approver_user_id?: string | null;
  current_approver_role_id: string | null;
  current_approver_role_ids?: string[] | null;
  approval_cycle?: number | null;
  processing_started_at?: string | null;
};

type PaymentProcessAction = "finance_approve" | "processing" | "processed" | "returned" | "rejected";

export type PaymentProcessActionState = {
  ok: boolean;
  error: string;
  notice: string;
  requestId: string;
  resultKey: string;
};

function cleanCell(value: unknown) {
  return String(value ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeMatch(value: unknown) {
  return cleanCell(value).replace(/\s+/g, "").toUpperCase();
}

function numberValue(value: unknown) {
  if (typeof value === "number") return value;
  const parsed = Number(cleanCell(value).replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function amountMatches(left: unknown, right: unknown) {
  return Math.round(numberValue(left) * 100) === Math.round(numberValue(right) * 100);
}

function requiredHeader(row: Record<string, unknown>, header: string) {
  return cleanCell(row[header]);
}

function parseBankFinalizeRows(file: File) {
  return file.arrayBuffer().then((buffer) => {
    const workbook = XLSX.read(Buffer.from(buffer), { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) throw new Error("No worksheet found in the uploaded bank file.");

    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false, defval: "" });
    const headers = ["Customer Ref. No.", "Credit Account", "IFSC Code", "Debit Amount", "Status", "UTR/CIN", "System Processing Remarks"];
    const headerIndex = rows.findIndex((row) => headers.every((header) => row.map(cleanCell).includes(header)));
    if (headerIndex < 0) throw new Error("Bank file headers were not found. Upload the Transaction Enquiry file downloaded from the bank.");

    const headerRow = rows[headerIndex].map(cleanCell);
    return rows.slice(headerIndex + 1).map((row) => {
      const record = headerRow.reduce<Record<string, unknown>>((acc, header, index) => {
        if (header) acc[header] = row[index] ?? "";
        return acc;
      }, {});
      return {
        requestNo: requiredHeader(record, "Customer Ref. No."),
        creditAccount: requiredHeader(record, "Credit Account"),
        ifsc: requiredHeader(record, "IFSC Code"),
        debitAmount: numberValue(record["Debit Amount"]),
        status: requiredHeader(record, "Status"),
        utrCin: requiredHeader(record, "UTR/CIN"),
        remarks: requiredHeader(record, "System Processing Remarks")
      };
    }).filter((row) => row.requestNo);
  });
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const payload = error as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    return [payload.message, payload.details, payload.hint, payload.code]
      .map((part) => String(part ?? "").trim())
      .filter(Boolean)
      .join(" ") || "Unable to finalize payment requests.";
  }
  return String(error || "Unable to finalize payment requests.");
}

function isNextRedirect(error: unknown) {
  return String((error as { digest?: unknown })?.digest ?? error).includes("NEXT_REDIRECT");
}

function processRedirect(params: Record<string, string>): never {
  redirect(`/payments/process?${new URLSearchParams(params).toString()}`);
}

function isMissingColumn(error: unknown, column: string) {
  return String((error as { message?: unknown })?.message ?? "").toLowerCase().includes(`column "${column.toLowerCase()}"`);
}

async function updatePaymentRequest(companyId: string, requestId: string, payload: Record<string, unknown>) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
  let update = await supabaseAdmin
    .from("payment_requests")
    .update(payload)
    .eq("company_id", companyId)
    .eq("id", requestId);
  if (!update.error) return;

  const fallbackPayload = { ...payload };
  for (const column of ["utr_cin", "bank_status", "bank_processing_remarks", "processed_at"]) {
    if (isMissingColumn(update.error, column)) delete fallbackPayload[column];
  }
  update = await supabaseAdmin
    .from("payment_requests")
    .update(fallbackPayload)
    .eq("company_id", companyId)
    .eq("id", requestId);
  if (update.error) throw new Error(update.error.message);
}

async function nextApprovalSequence(companyId: string, requestId: string) {
  if (!supabaseAdmin) return 1;
  const { data } = await supabaseAdmin
    .from("payment_request_approvals")
    .select("sequence_no")
    .eq("company_id", companyId)
    .or(`payment_request_id.eq.${requestId},request_id.eq.${requestId}`);
  return Math.max(0, ...(data ?? []).map((row) => Number((row as { sequence_no?: unknown }).sequence_no) || 0)) + 1;
}

async function insertBankDecisionLog(
  companyId: string,
  request: Pick<PaymentRequestFinalizeRow, "id" | "current_approver_role_id" | "approval_cycle">,
  comments: string,
  actorUserId: string | null,
  actorRoleId: string | null,
  action: "returned" | "rejected" = "returned"
) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
  const payload: Record<string, unknown> = {
    company_id: companyId,
    payment_request_id: request.id,
    request_id: request.id,
    approver_user_id: actorUserId,
    approver_role_id: actorRoleId ?? request.current_approver_role_id,
    role_code: "BANK",
    action,
    comments,
    approval_cycle: request.approval_cycle ?? 1,
    sequence_no: await nextApprovalSequence(companyId, request.id)
  };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { error } = await supabaseAdmin.from("payment_request_approvals").insert(payload);
    if (!error) return;
    const message = errorMessage(error).toLowerCase();
    if (message.includes("column \"request_id\"")) delete payload.request_id;
    else if (message.includes("column \"role_code\"")) delete payload.role_code;
    else if (message.includes("column \"sequence_no\"")) delete payload.sequence_no;
    else if (message.includes("duplicate") && message.includes("sequence_no")) payload.sequence_no = await nextApprovalSequence(companyId, request.id);
    else throw new Error(`Payment approval log was not saved: ${errorMessage(error)}`);
  }
}

function expectedAccount(request: PaymentRequestFinalizeRow) {
  return request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no || "";
}

function expectedIfsc(request: PaymentRequestFinalizeRow) {
  return request.beneficiary_ifsc || request.ifsc || "";
}

function expectedAmount(request: PaymentRequestFinalizeRow) {
  return Number(request.amount ?? request.amount_requested ?? 0);
}

function cleanFormText(value: FormDataEntryValue | null) {
  return String(value ?? "").trim();
}

export async function updatePaymentProcessStatus(
  _previousState: PaymentProcessActionState,
  formData: FormData
): Promise<PaymentProcessActionState> {
  const requestId = cleanFormText(formData.get("request_id"));
  try {
    const authorization = await requirePagePermission("payment_process", "edit");
    const companyId = requireCompanyId(authorization);
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");

    const action = cleanFormText(formData.get("process_action")).toLowerCase() as PaymentProcessAction;
    const remarks = cleanFormText(formData.get("process_remarks"));
    if (!requestId) throw new Error("Payment request is missing.");
    if (!["finance_approve", "processing", "processed", "returned", "rejected"].includes(action)) throw new Error("Select a valid process action.");
    if (action === "processed" && !remarks) throw new Error("Enter UTR No to mark this request as processed.");
    if (action === "returned" && !remarks) throw new Error("Enter error remarks to return this request.");
    if (action === "rejected" && !remarks) throw new Error("Enter rejection remarks to reject this payment request.");

    const { data: request, error } = await supabaseAdmin
      .from("payment_requests")
      .select("location_id, payment_process_role_ids, status, id, request_no, approval_status, current_approver_user_id, current_approver_role_id, current_approver_role_ids, approval_cycle, processing_started_at")
      .eq("company_id", companyId)
      .eq("id", requestId)
      .single();
    if (error || !request) throw new Error("Payment request was not found.");
    if (!canProcessPayment(authorization,request,isCompanyOwner(authorization))) throw new Error("This approved payment is not available for your processing role and station scope.");
    if (!isCompanyOwner(authorization) && String(request.approval_status ?? "").toUpperCase() === "RE_APPROVED" && request.current_approver_user_id !== authorization.userId && !(request.current_approver_role_ids ?? []).some((roleId: string) => authorization.effectiveRoleIds.includes(roleId))) {
      throw new Error("This returned request is assigned to another processor.");
    }
    if (action === "finance_approve") {
      if (authorization.readOnly || authorization.isPreview) throw new Error("Preview is read-only.");
      const result = await supabaseAdmin.rpc("fin_approve", {
        co: companyId, actor: authorization.userId, req: requestId,
        token: cleanFormText(formData.get("review_token")), note: cleanFormText(formData.get("review_note"))
      });
      if (result.error) throw new Error(result.error.message);
      revalidatePath("/payments/process");
      return {ok:true, error:"", notice: request.request_no + " approved by Finance. No funds sent.", requestId, resultKey: crypto.randomUUID()};
    }
    if (action === "rejected" && (
      ["PROCESSED", "REJECTED"].includes(String(request.status ?? "").toUpperCase()) ||
      ["PROCESSED", "REJECTED"].includes(String(request.approval_status ?? "").toUpperCase())
    )) {
      throw new Error("A processed or already rejected payment request cannot be rejected.");
    }

    const now = new Date().toISOString();
    if (action === "processing") {
      await updatePaymentRequest(companyId, requestId, {
        status: "processing",
        approval_status: "PROCESSING",
        processing_started_at: request.processing_started_at ?? now,
        updated_at: now,
        updated_by: authorization.userId
      });
      await insertPaymentApprovalLog({
        company_id: companyId,
        payment_request_id: request.id,
        request_id: request.id,
        approver_user_id: authorization.userId,
        approver_role_id: request.current_approver_role_id,
        approval_cycle: request.approval_cycle ?? 1,
        action: "processing",
        comments: remarks || "Payment processing started."
      }, companyId);
      await notifyReimbursementPayment({ companyId, paymentRequestId: requestId, status: "processing", remarks: remarks || null, actorUserId: authorization.userId });
      revalidatePath("/payments/process");
      revalidatePath("/payments/report");
      return {
        ok: true,
        error: "",
        notice: `${request.request_no} marked as processing.`,
        requestId,
        resultKey: crypto.randomUUID()
      };
    }

    if (action === "processed") {
      await updatePaymentRequest(companyId, requestId, {
        status: "processed",
        approval_status: "PROCESSED",
        utr_cin: remarks,
        bank_status: "Paid",
        bank_processing_remarks: remarks,
        processing_started_at: request.processing_started_at ?? now,
        processed_at: now,
        updated_at: now,
        updated_by: authorization.userId
      });
      await insertPaymentApprovalLog({
        company_id: companyId,
        payment_request_id: request.id,
        request_id: request.id,
        approver_user_id: authorization.userId,
        approver_role_id: request.current_approver_role_id,
        approval_cycle: request.approval_cycle ?? 1,
        action: "processed",
        comments: `Processed. UTR/CIN: ${remarks}`
      }, companyId);
      await notifyReimbursementPayment({ companyId, paymentRequestId: requestId, status: "paid", remarks, actorUserId: authorization.userId });
      await sendPaymentLocationNotification({ companyId, eventType: "payment_processed", requestId });
      revalidatePath("/payments/process");
      revalidatePath("/payments/report");
      return {
        ok: true,
        error: "",
        notice: `${request.request_no} marked as processed.`,
        requestId,
        resultKey: crypto.randomUUID()
      };
    }

    if (action === "rejected") {
      await updatePaymentRequest(companyId, requestId, {
        status: "rejected",
        approval_status: "REJECTED",
        bank_status: "Rejected",
        bank_processing_remarks: remarks,
        current_approver_user_id: null,
        current_approver_role_id: null,
        updated_at: now,
        updated_by: authorization.userId
      });
      await insertBankDecisionLog(
        companyId,
        request,
        `Rejected: ${remarks}`,
        authorization.userId,
        authorization.roleId,
        "rejected"
      );
      await sendPaymentNotification({
        actorUserId: authorization.userId,
        companyId,
        eventType: "payment_reject",
        remarks,
        requestId
      });
      await notifyReimbursementPayment({ companyId, paymentRequestId: requestId, status: "rejected", remarks, actorUserId: authorization.userId });
      revalidatePath("/payments/process");
      revalidatePath("/payments/requests");
      revalidatePath("/payments/report");
      return {
        ok: true,
        error: "",
        notice: `${request.request_no} rejected.`,
        requestId,
        resultKey: crypto.randomUUID()
      };
    }

    await updatePaymentRequest(companyId, requestId, {
      status: "returned",
      approval_status: "RETURNED",
      bank_status: "Returned",
      bank_processing_remarks: remarks,
      current_approver_user_id: null,
      current_approver_role_id: null,
      updated_at: now,
        updated_by: authorization.userId
    });
    await insertBankDecisionLog(companyId, request, `Returned: ${remarks}`, authorization.userId, authorization.roleId);
    await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_return",
      remarks,
      requestId
    });
    await notifyReimbursementPayment({ companyId, paymentRequestId: requestId, status: "returned", remarks, actorUserId: authorization.userId });
    revalidatePath("/payments/process");
    revalidatePath("/payments/requests");
    revalidatePath("/payments/report");
    return {
      ok: true,
      error: "",
      notice: `${request.request_no} returned to requester.`,
      requestId,
      resultKey: crypto.randomUUID()
    };
  } catch (error) {
    return {
      ok: false,
      error: errorMessage(error),
      notice: "",
      requestId,
      resultKey: crypto.randomUUID()
    };
  }
}

export async function finalizePaymentProcess(formData: FormData) {
  try {
    const authorization = await requirePagePermission("payment_process", "edit");
    const companyId = requireCompanyId(authorization);
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");

    const file = formData.get("bank_response_file");
    if (!(file instanceof File) || file.size === 0) throw new Error("Upload the bank response Excel file.");

    const bankRows = await parseBankFinalizeRows(file);
    if (!bankRows.length) throw new Error("No payment rows found in the uploaded bank file.");

    const requestNos = Array.from(new Set(bankRows.map((row) => row.requestNo).filter(Boolean)));
    const { data, error } = await supabaseAdmin
      .from("payment_requests")
      .select("location_id, payment_process_role_ids, status, id, request_no, amount, amount_requested, payment_mode, bank_account_no, beneficiary_account_no, beneficiary_account_number, ifsc, beneficiary_ifsc, approval_status, current_approver_user_id, current_approver_role_id, current_approver_role_ids, approval_cycle")
      .eq("company_id", companyId)
      .in("request_no", requestNos);
    if (error) throw new Error(error.message);

    const requestByNo = new Map(((data ?? []) as PaymentRequestFinalizeRow[])
      .filter((request) => (request.payment_mode ?? "account_transfer") === "account_transfer")
      .map((request) => [normalizeMatch(request.request_no), request]));
    let paidCount = 0;
    let returnedCount = 0;
    let skippedCount = 0;
    const now = new Date().toISOString();

    for (const row of bankRows) {
      const request = requestByNo.get(normalizeMatch(row.requestNo));
      if (!request) {
        skippedCount += 1;
        continue;
      }
      if (!isCompanyOwner(authorization) && String(request.approval_status ?? "").toUpperCase() === "RE_APPROVED" && request.current_approver_user_id !== authorization.userId && !(request.current_approver_role_ids ?? []).some((roleId: string) => authorization.effectiveRoleIds.includes(roleId))) {
        skippedCount += 1;
        continue;
      }
      if (!canProcessPayment(authorization,request,isCompanyOwner(authorization))) { skippedCount += 1; continue; }
      if (normalizeMatch(row.status) === "PAID" && !row.utrCin) { skippedCount += 1; continue; }
      const isMatch = normalizeMatch(row.creditAccount) === normalizeMatch(expectedAccount(request)) &&
        normalizeMatch(row.ifsc) === normalizeMatch(expectedIfsc(request)) &&
        amountMatches(row.debitAmount, expectedAmount(request));
      if (!isMatch) {
        skippedCount += 1;
        continue;
      }

      const status = normalizeMatch(row.status);
      if (status === "PAID") {
        await updatePaymentRequest(companyId, request.id, {
          status: "processed",
          approval_status: "PROCESSED",
          utr_cin: row.utrCin || null,
          bank_status: "Paid",
          bank_processing_remarks: row.remarks || null,
          processed_at: now,
          updated_at: now,
        updated_by: authorization.userId
        });
        await insertPaymentApprovalLog({
          company_id: companyId,
          payment_request_id: request.id,
          request_id: request.id,
          approver_user_id: authorization.userId,
          approver_role_id: request.current_approver_role_id,
          approval_cycle: request.approval_cycle ?? 1,
          action: "processed",
          comments: row.utrCin ? `Processed by bank. UTR/CIN: ${row.utrCin}` : "Processed by bank."
        }, companyId);
        await notifyReimbursementPayment({ companyId, paymentRequestId: request.id, status: "paid", remarks: row.utrCin || row.remarks || null, actorUserId: authorization.userId });
        await sendPaymentLocationNotification({ companyId, eventType: "payment_processed", requestId: request.id });
        paidCount += 1;
      } else if (status === "CANCELLED" || status === "CANCELED") {
        const remarks = `Payment Failed - ${row.remarks || "Cancelled by bank"}`;
        await updatePaymentRequest(companyId, request.id, {
          status: "returned",
          approval_status: "RETURNED",
          bank_status: "Cancelled",
          bank_processing_remarks: row.remarks || null,
          current_approver_user_id: null,
          current_approver_role_id: null,
          updated_at: now,
        updated_by: authorization.userId
        });
        await insertBankDecisionLog(companyId, request, remarks, authorization.userId, authorization.roleId);
        await sendPaymentNotification({
          actorUserId: authorization.userId,
          companyId,
          eventType: "payment_return",
          remarks,
          requestId: request.id
        });
        await notifyReimbursementPayment({ companyId, paymentRequestId: request.id, status: "returned", remarks, actorUserId: authorization.userId });
        returnedCount += 1;
      } else {
        skippedCount += 1;
      }
    }

    revalidatePath("/payments/process");
    revalidatePath("/payments/requests");
    revalidatePath("/payments/approvals");
    revalidatePath("/payments/report");
    processRedirect({
      processNotice: `Finalized ${paidCount} paid and ${returnedCount} cancelled payments.${skippedCount ? ` ${skippedCount} rows skipped.` : ""}`
    });
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    processRedirect({ processError: errorMessage(error) });
  }
}

export async function approveSelectedPayments(items: {id:string; token:string; note:string}[]) {
  const auth = await requirePagePermission("payment_process","edit");
  const co = requireCompanyId(auth);
  if (!supabaseAdmin || auth.readOnly || auth.isPreview) return "Finance edit access is required.";
  if (!Array.isArray(items) || !items.length || items.length > 100 ||
      items.some(i => !i || typeof i.id !== "string" || !/^[a-f0-9-]{36}$/i.test(i.id) ||
        typeof i.token !== "string" || !/^[a-f0-9]{64}$/.test(i.token) ||
        typeof i.note !== "string" || i.note.length > 500)) return "Select up to 100 valid requests.";
  const ids = items.map(i=>i.id);
  const {data, error} = await supabaseAdmin.from("payment_requests")
    .select("id,location_id,payment_process_role_ids,status,approval_status,current_approver_user_id,current_approver_role_ids")
    .eq("company_id",co).in("id",ids);
  if (error || !data || data.length !== ids.length || data.some(row => !canProcessPayment(auth,row,isCompanyOwner(auth))))
    return "A payment changed or is outside your scope. Refresh and review the selection.";
  const result = await supabaseAdmin.rpc("fin_approve_selected",{
    co, actor:auth.userId, items:items.map(({id,token,note})=>({id,token,note:note.trim()}))
  });
  if (result.error) return result.error.code === "P0001" ? result.error.message : "Could not verify approval. Refresh before retrying.";
  revalidatePath("/payments/process");
  return "";
}

// The client supplies a request only. Resolve the person and all payment data within its station.
export async function getAbsenceDetail(requestId:string) {
  const auth=await requirePagePermission("payment_process","access");
  const co=requireCompanyId(auth);
  if(!auth.permissions.payment_process.canView || !supabaseAdmin || auth.isPreview || auth.readOnly) return null;
  const {data:row,error}=await supabaseAdmin.from("payment_requests")
    .select("id,location_id,payment_process_role_ids,status,approval_status,current_approver_user_id,current_approver_role_ids")
    .eq("company_id",co).eq("id",requestId).single();
  if(error || !row || !auth.permissions.payment_process.canEdit) return null;
  const isHistory=row.status==="processed" || row.approval_status==="PROCESSED";
  if(!isHistory && !canProcessPayment(auth,row,isCompanyOwner(auth))) return null;
  if(isHistory && (!auth.hasAllLocationAccess && !auth.locationScopeIds.includes(row.location_id) ||
    !isCompanyOwner(auth) && !row.payment_process_role_ids?.some((id:string)=>auth.effectiveRoleIds.includes(id)))) return null;
  const result=await supabaseAdmin.rpc("fin_absence_detail",{co,req:requestId});
  return result.error ? null : result.data;
}
