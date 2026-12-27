import { supabaseAdminLong } from "@/lib/supabase-admin";
import { hasSubmittedPaymentDetails } from "@/lib/payment-details";
import {
  isRetryablePaymentWriteError,
  paymentWriteErrorMessage,
  releasedDraftApprovalStatus
} from "@/lib/payment-request-write-policy";

export {
  isRetryablePaymentWriteError,
  paymentWriteErrorMessage,
  releasedDraftApprovalStatus
};

function requireAdmin() {
  if (!supabaseAdminLong) throw new Error("Supabase service role key is not configured");
  return supabaseAdminLong;
}

export async function promotePaymentRequestDraft(
  companyId: string,
  requestId: string,
  approvalStatus: string
) {
  const admin = requireAdmin();
  const promoted = await admin.rpc("promote_payment_request_draft", {
    p_company: companyId,
    p_request: requestId,
    p_approval_status: approvalStatus
  });
  if (!promoted.error && promoted.data) return String(promoted.data);

  const current = await admin
    .from("payment_requests")
    .select("id, status")
    .eq("company_id", companyId)
    .eq("id", requestId)
    .maybeSingle();
  if (current.data && String(current.data.status ?? "").toLowerCase() !== "draft") {
    return current.data.id;
  }
  throw new Error(promoted.error?.message || "Draft payment request could not be released.");
}

export async function savePaymentRequestDetails(
  companyId: string,
  requestId: string,
  patch: Record<string, unknown>
) {
  const admin = requireAdmin();
  const cleanPatch = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
  const saved = await admin.rpc("save_payment_request_details", {
    p_company: companyId,
    p_request: requestId,
    p_patch: cleanPatch
  });
  if (!saved.error && saved.data) return String(saved.data);

  const current = await admin
    .from("payment_requests")
    .select("id, amount, payment_mode, payment_portal, payment_reference, bank_account_no, ifsc, account_holder_name")
    .eq("company_id", companyId)
    .eq("id", requestId)
    .maybeSingle();
  if (current.data && hasSubmittedPaymentDetails(current.data) && patch.amount != null) {
    return current.data.id;
  }
  throw new Error(saved.error?.message || "Payment details could not be saved.");
}
