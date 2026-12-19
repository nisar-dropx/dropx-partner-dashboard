"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { waitUntil } from "@vercel/functions";
import { requirePagePermission } from "@/lib/authorization";
import { requireCompanyId, withCompany } from "@/lib/company-scope";
import { canActOnPaymentRequest, hasPaymentFinalApprovalAuthority } from "@/lib/payment-approval-scope";
import { sendPaymentLocationNotification, sendPaymentNotification } from "@/lib/payment-email-notifications";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { findPositionApprover } from "@/lib/position-access";
import { advanceApproval, loadApprovalSteps, paymentApprovalCoverage } from "@/lib/payment-approval-steps";
import { paymentRequestUpdateAttempts } from "@/lib/payment-request-status-policy";
import { effectiveApprovalStepOrder, isPendingPaymentApproval } from "@/lib/payment-stage-policy";

/**
 * Notification emails are sent after the decision is saved, without making the
 * approver wait for the mail server. A failure is logged, never shown as a failed decision.
 */
function notifyInBackground(label: string, task: () => Promise<unknown>) {
  waitUntil(
    task().catch((error) => {
      console.error(`Payment approval email failed (${label}):`, error);
    })
  );
}

function clean(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  return text.length ? text : null;
}

function required(value: FormDataEntryValue | null, field: string) {
  const text = clean(value);
  if (!text) throw new Error(`${field} is required`);
  return text;
}

async function nextApprover(companyId: string, finalRoleIds: string[], locationId?: string | null) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
  const positionApprover = await findPositionApprover(companyId, finalRoleIds, locationId);
  if (positionApprover) return positionApprover;

  const memberships = await supabaseAdmin
    .from("company_product_memberships")
    .select("user_id, role_id, has_all_location_access, location_scope_ids")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .in("role_id", finalRoleIds);
  if (memberships.error) throw new Error(memberships.error.message);
  const scopedMemberships = (memberships.data ?? []).filter((membership) => (
    !locationId ||
    membership.has_all_location_access ||
    (membership.location_scope_ids ?? []).includes(locationId)
  ));
  if (scopedMemberships.length) {
    const membershipByUser = new Map(scopedMemberships.map((membership) => [membership.user_id, membership]));
    const profiles = await supabaseAdmin
      .from("profiles")
      .select("id, full_name")
      .eq("company_id", companyId)
      .eq("is_active", true)
      .in("id", [...membershipByUser.keys()]);
    if (profiles.error) throw new Error(profiles.error.message);
    const selected = [...(profiles.data ?? [])].sort((left, right) => {
      const leftRole = membershipByUser.get(left.id)?.role_id ?? "";
      const rightRole = membershipByUser.get(right.id)?.role_id ?? "";
      return finalRoleIds.indexOf(leftRole) - finalRoleIds.indexOf(rightRole)
        || String(left.full_name ?? "").localeCompare(String(right.full_name ?? ""));
    })[0];
    const roleId = selected ? membershipByUser.get(selected.id)?.role_id : null;
    if (selected && roleId) return { userId: selected.id, roleId };
  }

  const { data: finalUser, error } = await supabaseAdmin
    .from("profiles")
    .select("id, role_id")
    .eq("company_id", companyId)
    .in("role_id", finalRoleIds)
    .eq("is_active", true)
    .order("full_name")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!finalUser) throw new Error("No active user is assigned to a configured final approval role.");
  return { userId: finalUser.id, roleId: finalUser.role_id ?? finalRoleIds[0] ?? null };
}

async function isFinalRoleOrAbove(companyId: string, actorRoleId: string | null, finalRoleIds: string[]) {
  if (!supabaseAdmin || !actorRoleId || !finalRoleIds.length) return false;
  if (finalRoleIds.includes(actorRoleId)) return true;

  let pendingRoleIds = [...new Set(finalRoleIds)];
  const visitedRoleIds = new Set<string>();
  while (pendingRoleIds.length) {
    const roleIds = pendingRoleIds.filter((roleId) => !visitedRoleIds.has(roleId));
    if (!roleIds.length) break;
    roleIds.forEach((roleId) => visitedRoleIds.add(roleId));

    const { data, error } = await supabaseAdmin
      .from("user_roles")
      .select("id, parent_role_id")
      .eq("company_id", companyId)
      .in("id", roleIds);
    if (error) throw new Error(error.message);

    const parentRoleIds = (data ?? [])
      .map((role) => role.parent_role_id as string | null)
      .filter((roleId): roleId is string => Boolean(roleId));
    if (parentRoleIds.includes(actorRoleId)) return true;
    pendingRoleIds = [...new Set(parentRoleIds)];
  }

  return false;
}

async function priorUserAction(
  companyId: string,
  requestId: string,
  userId: string | null,
  approvalCycle: number
) {
  if (!supabaseAdmin || !userId) return null;

  const baseQuery = await supabaseAdmin
    .from("payment_request_approvals")
    .select("action,approver_user_id,created_at")
    .eq("company_id", companyId)
    .eq("approval_cycle", approvalCycle)
    .or(`payment_request_id.eq.${requestId},request_id.eq.${requestId}`)
    .order("created_at", { ascending: true });
  let history = baseQuery.data;
  if (baseQuery.error) {
    const legacyQuery = await supabaseAdmin
      .from("payment_request_approvals")
      .select("action,approver_user_id,created_at")
      .eq("company_id", companyId)
      .eq("approval_cycle", approvalCycle)
      .eq("request_id", requestId)
      .order("created_at", { ascending: true });
    if (legacyQuery.error) return null;
    history = legacyQuery.data;
  }
  const rows = history ?? [];
  const lastResetAt = rows.filter((row) => String(row.action).toLowerCase() !== "approved").at(-1)?.created_at ?? null;
  const latest = rows
    .filter((row) => row.approver_user_id === userId && (!lastResetAt || row.created_at > lastResetAt))
    .at(-1);
  return String(latest?.action ?? "").toLowerCase() || null;
}

async function ensureUserHasNotAlreadyActed(companyId: string, requestId: string, userId: string | null, approvalCycle: number) {
  if (await priorUserAction(companyId, requestId, userId, approvalCycle)) {
    throw new Error("You have already acted on this payment request.");
  }
}

function isConstraintError(error: unknown, constraintName: string) {
  return String((error as { message?: unknown })?.message ?? "").toLowerCase().includes(constraintName.toLowerCase());
}

function errorText(error: unknown) {
  return String((error as { message?: unknown })?.message ?? "").toLowerCase();
}

function needsLegacyRequestId(error: unknown) {
  const message = errorText(error);
  return message.includes("column \"request_id\"") || message.includes("'request_id'");
}

function needsSequenceNo(error: unknown) {
  const message = errorText(error);
  return message.includes("column \"sequence_no\"") || message.includes("'sequence_no'");
}

function isDuplicateApprovalSequence(error: unknown) {
  const message = errorText(error);
  return (
    message.includes("payment_request_approvals_request_id_sequence_no_key") ||
    (message.includes("23505") && message.includes("sequence_no"))
  );
}

function missingNotNullColumn(error: unknown) {
  return String((error as { message?: unknown })?.message ?? "").match(/null value in column "([^"]+)"/i)?.[1] ?? null;
}

function isNextRedirect(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "digest" in error &&
      String((error as { digest?: unknown }).digest ?? "").startsWith("NEXT_REDIRECT")
  );
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const payload = error as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    const parts = [payload.message, payload.details, payload.hint, payload.code]
      .map((part) => String(part ?? "").trim())
      .filter(Boolean);
    if (parts.length) return parts.join(" ");
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error || "Unable to update payment request.");
}

function approvalRedirect(params: Record<string, string>): never {
  redirect(`/payments/approvals?${new URLSearchParams(params).toString()}`);
}

function redirectParams(formData: FormData, key: "approvalError" | "approvalNotice", message: string) {
  const params: Record<string, string> = { [key]: message };
  const status = clean(formData.get("status"));
  const requestId = clean(formData.get("request_id"));
  if (status) params.status = status;
  if (key === "approvalError" && requestId) params.manage = requestId;
  return params;
}

function appendEmailNotice(message: string, emailReason?: string) {
  return emailReason ? `${message} Email not sent: ${emailReason}` : message;
}

async function runApprovalAction(formData: FormData, action: (payload: FormData) => Promise<string | void>, successMessage: string) {
  try {
    const emailReason = await action(formData);
    approvalRedirect(redirectParams(formData, "approvalNotice", appendEmailNotice(successMessage, emailReason || undefined)));
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    approvalRedirect(redirectParams(formData, "approvalError", errorMessage(error)));
  }
}

export async function insertPaymentApprovalLog(payload: Record<string, unknown>, companyId: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
  const admin = supabaseAdmin;
  const approvalRequestId = (approvalPayload: Record<string, unknown>) =>
    String(approvalPayload.request_id ?? approvalPayload.payment_request_id ?? "").trim();
  const nextApprovalSequence = async (approvalPayload: Record<string, unknown>, minimum = 1) => {
    const requestId = approvalRequestId(approvalPayload);
    if (!requestId) return minimum;

    const baseQuery = admin
      .from("payment_request_approvals")
      .select("sequence_no")
      .eq("company_id", companyId)
      .or(`payment_request_id.eq.${requestId},request_id.eq.${requestId}`);
    const { data, error } = await baseQuery;
    if (error) {
      const legacyQuery = await admin
        .from("payment_request_approvals")
        .select("sequence_no")
        .eq("company_id", companyId)
        .eq("request_id", requestId);
      if (legacyQuery.error) return minimum;
      const maxLegacySequence = Math.max(
        0,
        ...(legacyQuery.data ?? []).map((row) => Number((row as { sequence_no?: unknown }).sequence_no) || 0)
      );
      return Math.max(minimum, maxLegacySequence + 1);
    }

    const maxSequence = Math.max(
      0,
      ...(data ?? []).map((row) => Number((row as { sequence_no?: unknown }).sequence_no) || 0)
    );
    return Math.max(minimum, maxSequence + 1);
  };
  const legacyValueForColumn = async (column: string, approvalPayload: Record<string, unknown>) => {
    const name = column.toLowerCase();
    if (name === "role_code" || name === "approver_role_code") {
      const roleId = String(approvalPayload.approver_role_id ?? "");
      if (roleId) {
        const { data: role } = await admin
          .from("user_roles")
          .select("code")
          .eq("id", roleId)
          .eq("company_id", companyId)
          .maybeSingle();
        if (role?.code) return String(role.code).trim().toUpperCase();
      }
      return "USER";
    }
    if (name === "sequence_no" || name === "step_order") return nextApprovalSequence(approvalPayload);
    if (name === "approval_cycle") return Number(approvalPayload.approval_cycle) || 1;
    if (name === "status") return approvalPayload.action ?? "approved";
    if (name === "request_id") return approvalPayload.payment_request_id;
    if (name === "payment_request_id") return approvalPayload.request_id;
    if (name === "comments" || name === "remarks" || name === "approval_remarks") return approvalPayload.comments ?? "-";
    if (name === "company_id") return companyId;
    if (name === "approver_user_id" || name === "user_id") return approvalPayload.approver_user_id;
    if (name === "approver_role_id" || name === "role_id") return approvalPayload.approver_role_id;
    if (name === "action") return approvalPayload.action ?? "approved";
    return "-";
  };

  const writePayload = async (approvalPayload: Record<string, unknown>) => {
    const attempts = [approvalPayload];
    if (approvalPayload.payment_request_id) {
      const { payment_request_id, ...rest } = approvalPayload;
      attempts.push({ ...rest, request_id: payment_request_id });
    }

    let lastError: unknown = null;
    for (const originalAttempt of attempts) {
      const attempt = { ...originalAttempt };
      const filledColumns = new Set<string>();
      for (let retry = 0; retry < 10; retry += 1) {
        const { error } = await admin.from("payment_request_approvals").insert(withCompany(attempt, companyId));
        if (!error) return null;
        lastError = error;

        const missingColumn = missingNotNullColumn(error);
        if (missingColumn && !filledColumns.has(missingColumn)) {
          filledColumns.add(missingColumn);
          attempt[missingColumn] = await legacyValueForColumn(missingColumn, attempt);
          continue;
        }

        if (needsSequenceNo(error) && !filledColumns.has("sequence_no")) {
          filledColumns.add("sequence_no");
          attempt.sequence_no = await nextApprovalSequence(attempt);
          continue;
        }

        if (isDuplicateApprovalSequence(error)) {
          const currentSequence = Number(attempt.sequence_no) || 0;
          attempt.sequence_no = await nextApprovalSequence(attempt, currentSequence + 1);
          continue;
        }

        break;
      }

      if (!needsLegacyRequestId(lastError)) break;
    }

    return lastError;
  };

  const error = await writePayload(payload);
  if (!error) return;
  if (payload.action === "returned" && isConstraintError(error, "payment_request_approvals_action_check")) {
    const fallbackError = await writePayload({
      ...payload,
      action: "rejected",
      comments: `Returned: ${payload.comments ?? ""}`.trim()
    });
    if (!fallbackError) return;
    throw new Error(`Payment approval log was not saved: ${errorMessage(fallbackError)}`);
  }
  throw new Error(`Payment approval log was not saved: ${errorMessage(error)}`);
}

async function updatePaymentRequest(
  requestId: string,
  companyId: string,
  updatePayload: Record<string, unknown>,
  fallbackPayload?: Record<string, unknown>
) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");
  const attempts = paymentRequestUpdateAttempts(updatePayload, fallbackPayload);

  let firstError: unknown = null;
  let lastError: unknown = null;
  for (const payload of attempts) {
    const update = await supabaseAdmin
      .from("payment_requests")
      .update(payload)
      .eq("id", requestId)
      .eq("company_id", companyId);
    if (!update.error) return;
    firstError ??= update.error;
    lastError = update.error;
  }

  // The first error describes the intended state transition. A compatibility
  // fallback must never hide it with a secondary, less useful failure.
  throw new Error(errorMessage(firstError ?? lastError));
}

export async function approvePaymentRequest(formData: FormData) {
  const authorization = await requirePagePermission("payment_approvals", "edit");
  const companyId = requireCompanyId(authorization);
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");

  const requestId = required(formData.get("request_id"), "Payment request");
  const comments = clean(formData.get("comments"));
  const { data: request, error } = await supabaseAdmin
    .from("payment_requests")
    .select("id, location_id, payment_head_id, requested_by, status, approval_status, approval_cycle, current_step_order, total_steps, current_approver_user_id, current_approver_role_id, current_approver_role_ids, final_approval_role_id, final_approval_role_ids, stations ( location_model_id )")
    .eq("id", requestId)
    .eq("company_id", companyId)
    .single();
  if (error || !request) throw new Error("Payment request not found.");
  const requestStation = Array.isArray(request.stations) ? request.stations[0] : request.stations;
  if (!(await canActOnPaymentRequest(companyId, authorization, { ...request, location_model_id: requestStation?.location_model_id ?? null }))) throw new Error("This request is not pending with you.");
  if (!isPendingPaymentApproval(request.status, request.approval_status)) throw new Error("This request is no longer pending approval. Refresh to see its current status.");
  const approvalCycle = Number(request.approval_cycle) || 1;
  const previousUserAction = await priorUserAction(companyId, request.id, authorization.userId, approvalCycle);
  if (previousUserAction && previousUserAction !== "approved") {
    throw new Error("You have already acted on this payment request.");
  }

  const { data: role } = await supabaseAdmin
    .from("user_roles")
    .select("code")
    .eq("id", authorization.roleId ?? request.current_approver_role_id)
    .eq("company_id", companyId)
    .maybeSingle();
  const roleCode = String(role?.code ?? authorization.roleCode ?? "USER").trim().toUpperCase();
  const ownerCanFinalize = authorization.isMasterOwner || roleCode === "OWNER" || hasPaymentFinalApprovalAuthority(authorization);

  const steps = request.payment_head_id ? await loadApprovalSteps(companyId, request.payment_head_id, request.id) : [];
  const storedStepOrder = Number(request.current_step_order) || 1;
  const approvalStepOrder = steps.length
    ? effectiveApprovalStepOrder(steps, storedStepOrder, request.current_approver_role_id)
    : storedStepOrder;

  // The existing Approve action completes final approval for explicitly authorized
  // roles. Record bypass information without introducing another processing gate.
  let initialApprovalBypassed = false;
  if (ownerCanFinalize && (Number(request.total_steps) || steps.length || 2) > 1) {
    const history = await supabaseAdmin.from("payment_request_approvals")
      .select("action,comments,approver_user_id,created_at")
      .eq("company_id", companyId).eq("payment_request_id", request.id)
      .in("action", ["approved", "returned", "resubmitted", "rejected"])
      .order("created_at", { ascending: true });
    if (history.error) throw new Error("Could not verify approval history. Please retry.");
    const lastReset = (history.data ?? []).filter(row => row.action !== "approved").at(-1)?.created_at;
    const activeApprovals = (history.data ?? []).filter(row => row.action === "approved" && (!lastReset || row.created_at > lastReset));
    initialApprovalBypassed = !activeApprovals.length || activeApprovals.every(row =>
      row.approver_user_id === authorization.userId && String(row.comments ?? "").includes("Initial approval bypassed; final approval completed")
    );
  }
  const finalApprovalReason = initialApprovalBypassed ? "Initial approval bypassed" : "Final approval completed";

  // Resolve before recording approval: a People outage must leave this action retryable.
  let preparedAdvance: Awaited<ReturnType<typeof advanceApproval>> | null = null;
  let coveredThroughStepOrder = approvalStepOrder;
  if (steps.length && !ownerCanFinalize) {
    // Everyone who has approved this request since it was last sent back to
    // the station (including this approval), so a person who already approved
    // is not routed the same request again. Counted across approval cycles: a
    // cycle can restart without the request changing (e.g. its payment head's
    // flow was reconfigured), and those earlier approvals still stand. A
    // return / resubmit / rejection means the request changed, so approvals
    // before it do not count.
    const history = await supabaseAdmin.from("payment_request_approvals")
      .select("action, approver_user_id, created_at")
      .eq("payment_request_id", request.id)
      .in("action", ["approved", "returned", "resubmitted", "rejected"])
      .order("created_at", { ascending: true });
    if (history.error) throw new Error("Could not verify approval history. Please retry.");
    const lastSentBack = (history.data ?? []).filter((row) => row.action !== "approved").at(-1)?.created_at ?? null;
    const priorApprovals = (history.data ?? []).filter((row) => row.action === "approved" && (!lastSentBack || row.created_at > lastSentBack));
    const approvedUserIds = new Set<string>([authorization.userId, ...priorApprovals.map((row) => row.approver_user_id).filter((id): id is string => Boolean(id))]);
    const coverage = await paymentApprovalCoverage(
      companyId,
      steps,
      approvalStepOrder,
      request.location_id,
      authorization.userId
    );
    coveredThroughStepOrder = coverage.throughStepOrder;
    preparedAdvance = await advanceApproval(companyId, steps, coveredThroughStepOrder, request.location_id, approvedUserIds);
  }

  if (!previousUserAction) {
    await insertPaymentApprovalLog({
      payment_request_id: request.id,
      approver_user_id: authorization.userId,
      approver_role_id: authorization.roleId ?? request.current_approver_role_id,
      approval_cycle: approvalCycle,
      action: "approved",
      comments: initialApprovalBypassed ? [comments, "Initial approval bypassed; final approval completed"].filter(Boolean).join(" · ") : comments
    }, companyId);
  }

  const coverageReason = coveredThroughStepOrder > approvalStepOrder
    ? `Higher-manager approval covered configured steps ${approvalStepOrder}-${coveredThroughStepOrder} in the active People reporting chain`
    : previousUserAction
      ? `Existing approval reapplied to the current route at configured step ${approvalStepOrder}`
      : null;

  if (steps.length) {
    if (ownerCanFinalize) {
      await updatePaymentRequest(request.id, companyId, {
        status: "approved",
        approval_status: "FINAL_APPROVED",
        approval_routing_reason: finalApprovalReason,
        current_step_order: steps.at(-1)?.step_order ?? approvalStepOrder,
        current_approver_user_id: null,
        current_approver_role_id: null,
        current_approver_role_ids: [],
        updated_at: new Date().toISOString(),
        updated_by: authorization.userId
      });
    } else {
      const advance = preparedAdvance!;
      if (advance.done) {
        await updatePaymentRequest(request.id, companyId, {
          status: "approved",
          approval_status: "FINAL_APPROVED",
          current_step_order: coveredThroughStepOrder,
          approval_routing_reason: coverageReason ?? "Final configured approval stage completed",
          current_approver_user_id: null,
          current_approver_role_id: null,
          current_approver_role_ids: [],
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        });
      } else if (advance.noApproverConfigured) {
        await updatePaymentRequest(request.id, companyId, {
          status: `${roleCode}_APPROVED`,
          approval_status: "NO_APPROVER_CONFIGURED",
          current_step_order: advance.nextStepOrder,
          approval_routing_reason: coverageReason
            ? `${coverageReason}; the next required stage has no configured approver`
            : "The next required stage has no configured approver",
          current_approver_user_id: null,
          current_approver_role_id: null,
          current_approver_role_ids: [],
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        });
      } else {
        const target = advance.approver!;
        const nextRoleIds = (advance.roleIds?.length ? advance.roleIds : [target.roleId]);
        await updatePaymentRequest(request.id, companyId, {
          status: `${roleCode}_APPROVED`,
          approval_status: `${roleCode}_APPROVED`,
          current_step_order: advance.nextStepOrder,
          current_approver_user_id: target.userId,
          current_approver_role_id: target.roleId,
          current_approver_role_ids: nextRoleIds,
          approval_routing_reason: coverageReason
            ? `${coverageReason}; advanced to the next configured approval stage`
            : target.routingReason || "Advanced to the next configured approval stage",
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        }, {
          status: "pending",
          approval_status: `${roleCode}_APPROVED`,
          current_step_order: advance.nextStepOrder,
          current_approver_user_id: target.userId,
          current_approver_role_id: target.roleId,
          current_approver_role_ids: nextRoleIds,
          approval_routing_reason: coverageReason
            ? `${coverageReason}; advanced to the next configured approval stage`
            : target.routingReason || "Advanced to the next configured approval stage",
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        });
      }
    }
  } else {
    // No steps configured yet for this payment head (pre-backfill or a brand
    // new head) - fall back to the legacy flat-array two-phase behavior.
    const finalRoleIds = (request.final_approval_role_ids?.length ? request.final_approval_role_ids : request.final_approval_role_id ? [request.final_approval_role_id] : []) as string[];
    if (!ownerCanFinalize && !finalRoleIds.length) throw new Error("Final approval role is not configured for this payment request.");

    const actorRoleId = authorization.roleId ?? request.current_approver_role_id ?? null;
    const actorCanFinalize = await isFinalRoleOrAbove(companyId, actorRoleId, finalRoleIds);
    const legacyStatus = String(request.approval_status || request.status || "").trim().toUpperCase();
    const currentStepOrder = storedStepOrder > 0
      ? storedStepOrder
      : legacyStatus.endsWith("_APPROVED") ? 2 : 1;
    const isFinalApproval = ownerCanFinalize || currentStepOrder >= 2 || actorCanFinalize;

    if (isFinalApproval) {
      await updatePaymentRequest(request.id, companyId, {
          status: "approved",
          approval_status: "FINAL_APPROVED",
          current_step_order: 2,
          approval_routing_reason: ownerCanFinalize ? finalApprovalReason : "Final approval completed",
          current_approver_user_id: null,
          current_approver_role_id: null,
          current_approver_role_ids: [],
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        });
    } else {
      const target = await nextApprover(companyId, finalRoleIds, request.location_id);
      await updatePaymentRequest(request.id, companyId, {
          status: `${roleCode}_APPROVED`,
          approval_status: `${roleCode}_APPROVED`,
          current_step_order: 2,
          current_approver_user_id: target.userId,
          current_approver_role_id: target.roleId,
          current_approver_role_ids: finalRoleIds,
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        }, {
          status: "pending",
          approval_status: `${roleCode}_APPROVED`,
          current_step_order: 2,
          current_approver_user_id: target.userId,
          current_approver_role_id: target.roleId,
          current_approver_role_ids: finalRoleIds,
          updated_at: new Date().toISOString(),
          updated_by: authorization.userId
        });
    }
  }

  revalidatePath("/payments/approvals");
  revalidatePath("/payments/requests");
  revalidatePath("/payments/process");
  revalidatePath("/payments/report");
  const admin = supabaseAdmin;
  notifyInBackground("payment_approve", async () => {
    const emailResult = await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_approve",
      remarks: comments,
      requestId: request.id
    });
    if (!emailResult.sent && emailResult.reason !== "Station receives its own final approval notice.") console.error("Payment approval email not sent:", emailResult.reason);
    const finalState = await admin
      .from("payment_requests")
      .select("approval_status,current_approver_user_id")
      .eq("company_id", companyId)
      .eq("id", request.id)
      .single();
    if (!finalState.error && ["FINAL_APPROVED", "APPROVED"].includes(String(finalState.data?.approval_status ?? "").toUpperCase()) && !finalState.data?.current_approver_user_id) {
      await sendPaymentLocationNotification({
        companyId,
        eventType: "payment_details_required",
        requestId: request.id
      });
    }
  });
}

export async function rejectPaymentRequest(formData: FormData) {
  const authorization = await requirePagePermission("payment_approvals", "edit");
  const companyId = requireCompanyId(authorization);
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");

  const requestId = required(formData.get("request_id"), "Payment request");
  const comments = required(formData.get("comments"), "Reject remarks");
  const { data: request, error } = await supabaseAdmin
    .from("payment_requests")
    .select("id, location_id, requested_by, approval_cycle, current_approver_user_id, current_approver_role_id, current_approver_role_ids, stations ( location_model_id )")
    .eq("id", requestId)
    .eq("company_id", companyId)
    .single();
  if (error || !request) throw new Error("Payment request not found.");
  const rejectStation = Array.isArray(request.stations) ? request.stations[0] : request.stations;
  if (!(await canActOnPaymentRequest(companyId, authorization, { ...request, location_model_id: rejectStation?.location_model_id ?? null }))) throw new Error("This request is not pending with you.");
  const approvalCycle = Number(request.approval_cycle) || 1;
  await ensureUserHasNotAlreadyActed(companyId, request.id, authorization.userId, approvalCycle);

  await insertPaymentApprovalLog({
    payment_request_id: request.id,
    approver_user_id: authorization.userId,
    approver_role_id: authorization.roleId ?? request.current_approver_role_id,
    approval_cycle: approvalCycle,
    action: "rejected",
    comments
  }, companyId);

  await updatePaymentRequest(request.id, companyId, {
      status: "rejected",
      approval_status: "REJECTED",
      current_approver_user_id: null,
      current_approver_role_id: null,
      current_approver_role_ids: [],
      updated_at: new Date().toISOString(),
      updated_by: authorization.userId
    });

  revalidatePath("/payments/approvals");
  revalidatePath("/payments/requests");
  revalidatePath("/payments/report");
  notifyInBackground("payment_reject", async () => {
    const emailResult = await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_reject",
      remarks: comments,
      requestId: request.id
    });
    if (!emailResult.sent) console.error("Payment approval email not sent:", emailResult.reason);
  });
}

export async function returnPaymentRequest(formData: FormData) {
  const authorization = await requirePagePermission("payment_approvals", "edit");
  const companyId = requireCompanyId(authorization);
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured");

  const requestId = required(formData.get("request_id"), "Payment request");
  const comments = required(formData.get("comments"), "Return remarks");
  const { data: request, error } = await supabaseAdmin
    .from("payment_requests")
    .select("id, location_id, requested_by, approval_cycle, current_approver_user_id, current_approver_role_id, current_approver_role_ids, stations ( location_model_id )")
    .eq("id", requestId)
    .eq("company_id", companyId)
    .single();
  if (error || !request) throw new Error("Payment request not found.");
  const returnStation = Array.isArray(request.stations) ? request.stations[0] : request.stations;
  if (!(await canActOnPaymentRequest(companyId, authorization, { ...request, location_model_id: returnStation?.location_model_id ?? null }))) throw new Error("This request is not pending with you.");
  const approvalCycle = Number(request.approval_cycle) || 1;
  await ensureUserHasNotAlreadyActed(companyId, request.id, authorization.userId, approvalCycle);

  await insertPaymentApprovalLog({
    payment_request_id: request.id,
    approver_user_id: authorization.userId,
    approver_role_id: authorization.roleId ?? request.current_approver_role_id,
    approval_cycle: approvalCycle,
    action: "returned",
    comments
  }, companyId);

  await updatePaymentRequest(request.id, companyId, {
      status: "returned",
      approval_status: "RETURNED",
      current_approver_user_id: null,
      current_approver_role_id: null,
      current_approver_role_ids: [],
      updated_at: new Date().toISOString(),
      updated_by: authorization.userId
    }, {
        status: "pending",
        approval_status: "RETURNED",
        current_approver_user_id: null,
        current_approver_role_id: null,
        current_approver_role_ids: [],
        updated_at: new Date().toISOString(),
        updated_by: authorization.userId
      });

  revalidatePath("/payments/approvals");
  revalidatePath("/payments/requests");
  revalidatePath("/payments/report");
  notifyInBackground("payment_return", async () => {
    const emailResult = await sendPaymentNotification({
      actorUserId: authorization.userId,
      companyId,
      eventType: "payment_return",
      remarks: comments,
      requestId: request.id
    });
    if (!emailResult.sent) console.error("Payment approval email not sent:", emailResult.reason);
  });
}

export async function handlePaymentApprovalAction(formData: FormData) {
  const action = clean(formData.get("approval_action")) ?? "";
  try {
    if (action === "approve") {
      await approvePaymentRequest(formData);
      approvalRedirect({ approvalNotice: "Payment request approved." });
    }
    if (action === "return") {
      await returnPaymentRequest(formData);
      approvalRedirect({ approvalNotice: "Payment request returned." });
    }
    if (action === "reject") {
      await rejectPaymentRequest(formData);
      approvalRedirect({ approvalNotice: "Payment request rejected." });
    }
    throw new Error("Unsupported approval action.");
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    approvalRedirect({ approvalError: errorMessage(error) });
  }
}

export async function handleApprovePaymentApproval(formData: FormData) {
  await runApprovalAction(formData, approvePaymentRequest, "Payment request approved.");
}

export async function handleReturnPaymentApproval(formData: FormData) {
  await runApprovalAction(formData, returnPaymentRequest, "Payment request returned.");
}

export async function handleRejectPaymentApproval(formData: FormData) {
  await runApprovalAction(formData, rejectPaymentRequest, "Payment request rejected.");
}
