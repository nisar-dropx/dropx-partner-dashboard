export type PersistedPaymentApprover = {
  approval_status?: string | null;
  current_approver_role_id: string | null;
  current_approver_user_id: string | null;
  current_step_order: number | null;
};

export type ResolvedPaymentApprover = {
  roleId: string;
  userId: string | null;
};

export function paymentApproverNeedsReconciliation(
  request: PersistedPaymentApprover,
  resolved: ResolvedPaymentApprover | null,
  resolvedStepOrder: number
) {
  // Always retry NO_APPROVER_CONFIGURED requests: a new eligible approver may
  // have been assigned since the status was set, and the reconciler is the only
  // mechanism that can clear it back to PENDING.
  if (request.approval_status === "NO_APPROVER_CONFIGURED") return true;
  if (!resolved) return Boolean(request.current_approver_user_id || request.current_approver_role_id);
  return request.current_approver_user_id !== resolved.userId ||
    request.current_approver_role_id !== resolved.roleId ||
    request.current_step_order !== resolvedStepOrder;
}
