import * as XLSX from "xlsx";
import {canProcessPayment} from "@/lib/payment-processing-policy";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { paymentBankBalance } from "@/lib/payment-bank-balance";

type PaymentBankRow = {
  id: string;
  bank_code: string;
  display_name: string;
  account_no: string;
  is_active: boolean;
};

type RequestRow = {
  location_id: string | null;
  id: string;
  request_no: string;
  location_code: string;
  amount: number | null;
  amount_requested: number | null;
  bank_paid_amount?: number | null;
  payment_mode: string | null;
  bank_account_no: string | null;
  beneficiary_account_no: string | null;
  beneficiary_account_number: string | null;
  ifsc: string | null;
  beneficiary_ifsc: string | null;
  account_holder_name: string | null;
  beneficiary_account_holder: string | null;
  email: string | null;
  status: string | null;
  approval_status: string | null;
  current_approver_user_id: string | null;
  current_approver_role_id: string | null;
  current_approver_role_ids: string[] | null;
  payment_process_role_ids: string[] | null;
  payment_heads?: { name: string; code: string; external_id: string | null } | null;
};

function firstRelation<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function formatValueDate(value: string | null) {
  const raw = String(value ?? "").trim();
  const parts = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) throw new Error("Select a valid value date.");
  return `${parts[3]}/${parts[2]}/${parts[1]}`;
}

function safe(value: unknown) {
  return value == null ? "" : String(value);
}


function fedOneRows(requests: RequestRow[], debitAccountNumber: string, valueDate: string) {
  return requests.map((request) => {
    const beneficiaryIfsc = safe(request.beneficiary_ifsc || request.ifsc).trim().toUpperCase();
    const paymentHeadExternalId = request.payment_heads?.external_id ?? "";
    return {
      "Transaction Type": beneficiaryIfsc.startsWith("FDRL") ? "IFT" : "NEFT",
      "Debit Account Number": debitAccountNumber,
      "Transaction Amount": paymentBankBalance(request).remaining,
      "Value Date": valueDate,
      "Beneficiary Account Number": safe(request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no),
      "Beneficiary Name": safe(request.beneficiary_account_holder || request.account_holder_name),
      "IFSC Code": beneficiaryIfsc,
      "Beneficiary Email ID": safe(request.email),
      "Beneficiary ID": "",
      "Credit Remarks": request.location_code,
      "Debit Remarks": paymentHeadExternalId,
      "Unique Customer Reference Number": request.request_no
    };
  });
}

function parseRequestIds(value: string | null) {
  return Array.from(new Set(String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)));
}

async function markRequestsProcessing(companyId: string, requests: RequestRow[], actorUserId: string) {
  if (!requests.length || !supabaseAdmin) return;
  const { data, error } = await supabaseAdmin.rpc("prepare_payment_request_bank_export", {
    p_company_id: companyId,
    p_actor_user_id: actorUserId,
    p_rows: requests.map((request) => {
      const balance = paymentBankBalance(request);
      return {
        id: request.id,
        reference_no: request.request_no,
        approved_amount: balance.approved,
        paid_amount: balance.paid,
        credit_account: request.beneficiary_account_number || request.beneficiary_account_no || request.bank_account_no,
        ifsc: request.beneficiary_ifsc || request.ifsc
      };
    })
  });
  if (error) throw new Error(error.message);
  if (Number(data?.prepared) !== requests.length) throw new Error("Bank export could not verify every selected payment balance. Refresh and try again.");
}

export async function GET(request: Request) {
  return download(request, new URL(request.url).searchParams);
}

export async function POST(request: Request) {
  const form = await request.formData();
  const params = new URLSearchParams();
  for (const key of ["request_ids", "bank_id", "file_type", "value_date"]) params.set(key, String(form.get(key) ?? ""));
  return download(request, params);
}

async function download(request: Request, params: URLSearchParams) {
  try {
    const authorization = await getAuthorization();
    if (!authorization) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (!hasPermission(authorization, "payment_process", "edit") || authorization.readOnly) {
      return Response.json({ error: "Permission required" }, { status: 403 });
    }
    const companyId = requireCompanyId(authorization);
    if (!supabaseAdmin) return Response.json({ error: "Supabase service role key is not configured" }, { status: 500 });
    const canSeeAllFinalApproved = isCompanyOwner(authorization);
    const effectiveRoleIds = authorization.effectiveRoleIds.length
      ? authorization.effectiveRoleIds
      : authorization.roleId
        ? [authorization.roleId]
        : [];
    if (!effectiveRoleIds.length && !canSeeAllFinalApproved) return Response.json({ error: "Payment process role not available." }, { status: 403 });

    const bankId = params.get("bank_id");
    const fileType = String(params.get("file_type") ?? "").trim();
    const valueDate = formatValueDate(params.get("value_date"));
    const requestIds = parseRequestIds(params.get("request_ids"));
    if (!bankId) return Response.json({ error: "Select bank." }, { status: 400 });
    if (!fileType) return Response.json({ error: "Select file type." }, { status: 400 });
    if (fileType !== "fedone") return Response.json({ error: "Unsupported bank file type." }, { status: 400 });
    if (requestIds.length > 5000) return Response.json({ error: "Select at most 5,000 payments." }, { status: 400 });
    if (!requestIds.length) return Response.json({ error: "Select at least one approved payment request." }, { status: 400 });

    const { data: bank, error: bankError } = await supabaseAdmin
      .from("payment_banks")
      .select("id, bank_code, display_name, account_no, is_active")
      .eq("company_id", companyId)
      .eq("id", bankId)
      .maybeSingle();
    if (bankError) throw new Error(bankError.message);
    const paymentBank = bank as PaymentBankRow | null;
    if (!paymentBank?.is_active) return Response.json({ error: "Selected bank is not active." }, { status: 400 });
    if (fileType === "fedone" && paymentBank.bank_code !== "FEDERAL_BANK") {
      return Response.json({ error: "Selected file type is not available for this bank." }, { status: 400 });
    }

    const allRows: RequestRow[] = [];
    for (let offset = 0; offset < requestIds.length; offset += 100) {
    const requestsQuery = supabaseAdmin
      .from("payment_requests")
      .select(`
        id,
        request_no,
        location_id,
        location_code,
        amount,
        amount_requested,
        bank_paid_amount,
        payment_mode,
        bank_account_no,
        beneficiary_account_no,
        beneficiary_account_number,
        ifsc,
        beneficiary_ifsc,
        account_holder_name,
        beneficiary_account_holder,
        email,
        status,
        approval_status,
        current_approver_user_id,
        current_approver_role_id,
        current_approver_role_ids,
        payment_process_role_ids,
        payment_heads ( name, code, external_id )
      `)
      .eq("company_id", companyId)
      .in("id", requestIds.slice(offset, offset + 100))
      .order("created_at", { ascending: true });

    const { data, error } = await requestsQuery;
    if (error) throw new Error(error.message);
    allRows.push(...((data ?? []) as unknown as RequestRow[]));
    }

    const requests = allRows
      .filter((item) => paymentBankBalance(item).remaining > 0)
      .filter(item=>canProcessPayment(authorization,item,canSeeAllFinalApproved))
      .filter((item) => {
        if (canSeeAllFinalApproved) return true;
        const isReturnedToThisUser = String(item.approval_status ?? "").toUpperCase() === "RE_APPROVED" && item.current_approver_user_id === authorization.userId;
        return isReturnedToThisUser || (item.payment_process_role_ids ?? []).some((roleId) => effectiveRoleIds.includes(roleId));
      })
      .filter((item) => canSeeAllFinalApproved || String(item.approval_status ?? "").toUpperCase() !== "RE_APPROVED" || item.current_approver_user_id === authorization.userId || (item.current_approver_role_ids ?? []).some((roleId) => effectiveRoleIds.includes(roleId)))
      .map((row) => ({
        ...row,
        payment_heads: firstRelation(row.payment_heads)
      }));
    if (requests.length !== requestIds.length) return Response.json({ error: "Some selected payments changed or are not eligible for bank processing. No bank file was generated. Refresh the list and select the ready payments again." }, { status: 409 });
    const incompatibleRequests = requests.filter((item) => (item.payment_mode ?? "account_transfer") !== "account_transfer");
    if (incompatibleRequests.length) {
      return Response.json({ error: "Only account transfer requests can be included in a bank transfer file." }, { status: 409 });
    }

    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet(fedOneRows(requests, paymentBank.account_no, valueDate), {
      header: [
        "Transaction Type",
        "Debit Account Number",
        "Transaction Amount",
        "Value Date",
        "Beneficiary Account Number",
        "Beneficiary Name",
        "IFSC Code",
        "Beneficiary Email ID",
        "Beneficiary ID",
        "Credit Remarks",
        "Debit Remarks",
        "Unique Customer Reference Number"
      ]
    });
    XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const fileDate = valueDate.replace(/\//g, "");
    await markRequestsProcessing(companyId, requests, authorization.userId);

    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Disposition": `attachment; filename="fedone-payment-upload-${fileDate}.xlsx"`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to download bank file." }, { status: 500 });
  }
}
