export type DraftReleaseFields = {
  current_approver_user_id?: string | null;
  current_approver_role_id?: string | null;
  current_approver_role_ids?: string[] | null;
  current_step_order?: number | null;
  total_steps?: number | null;
};

export function releasedDraftApprovalStatus(request: DraftReleaseFields) {
  const hasApprover = Boolean(
    request.current_approver_user_id ||
    request.current_approver_role_id ||
    request.current_approver_role_ids?.length
  );
  if (request.total_steps) return hasApprover ? "PENDING" : "NO_APPROVER_CONFIGURED";
  if ((Number(request.current_step_order) || 0) >= 2) return "APPROVED";
  return hasApprover ? "PENDING" : "NO_APPROVER_CONFIGURED";
}

export function isRetryablePaymentWriteError(error: unknown) {
  const message = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
  return message.includes("statement timeout") ||
    message.includes("lock timeout") ||
    message.includes("canceling statement") ||
    message.includes("database is not reachable") ||
    message.includes("fetch failed");
}

export function paymentWriteErrorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  if (isRetryablePaymentWriteError(error) || isRetryablePaymentWriteError(message)) {
    return "The payment database timed out before this save finished. Wait a moment, then try again.";
  }
  return message || fallback;
}
