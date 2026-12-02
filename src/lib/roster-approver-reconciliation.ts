import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { loadRosterApprovalChainForLocation } from "@/lib/ops-pulse/roster-approval-route";

export type RosterApproverReconciliationResult = {
  checked: number;
  reassigned: number;
  errors: Array<{ planId: string; error: string }>;
};

type ResolvedChainEntry = { userId: string };

/** Full resolved chain per company+location, cached within one reconciliation run. */
type ChainCacheEntry = ResolvedChainEntry[];

/**
 * Returns the set of user ids who already hold an "approved" step on this plan
 * (in the current round). Used to skip a resolved approver who already signed off
 * at an earlier stage after an offboarding remap collapsed two stages onto one person.
 */
async function approvedUserIdsForPlan(companyId: string, planId: string): Promise<Set<string>> {
  if (!supabaseAdmin) return new Set();
  const result = await supabaseAdmin
    .from("hr_roster_approval_steps")
    .select("approver_user_id")
    .eq("company_id", companyId)
    .eq("plan_id", planId)
    .eq("status", "approved")
    .not("approver_user_id", "is", null);
  if (result.error) return new Set();
  return new Set(
    (result.data ?? []).map((s) => s.approver_user_id).filter((id): id is string => Boolean(id))
  );
}

/**
 * Re-resolves the approver for every pending roster plan from the current
 * People reporting chain. Prevents a plan from remaining with a manager who
 * left, changed role, or lost the station (e.g. after an offboarding remap).
 *
 * Also skips a resolved approver who has already approved an earlier stage of
 * the same plan — this handles the case where an offboarding remap (or a short
 * single-manager chain) puts the same person at two stages.
 *
 * Mirrors the payment-approver reconciler's contract:
 * - Only touches plans in `pending_approval` status.
 * - Writes are optimistic-locked on `updated_at` so a concurrent action wins.
 * - Errors per plan are collected and returned; they never abort the whole run.
 */
export async function reconcilePendingRosterApprovers(
  options: { companyId?: string; limit?: number } = {}
): Promise<RosterApproverReconciliationResult> {
  const result: RosterApproverReconciliationResult = { checked: 0, reassigned: 0, errors: [] };
  if (!supabaseAdmin) return result;

  let query = supabaseAdmin
    .from("hr_roster_plans")
    .select("id,company_id,location_id,approver_user_id,updated_at")
    .eq("status", "pending_approval")
    .not("location_id", "is", null)
    .order("submitted_at", { ascending: true });
  if (options.companyId) query = query.eq("company_id", options.companyId);
  if (options.limit) query = query.limit(options.limit);

  const plansResult = await query;
  if (plansResult.error) throw new Error(plansResult.error.message);

  // Cache full resolved chains per company+location: expensive graph load, shared
  // across all plans at the same station in one reconciliation run.
  const chainCache = new Map<string, ChainCacheEntry>();

  for (const plan of plansResult.data ?? []) {
    result.checked += 1;
    if (!plan.location_id || !plan.company_id) continue;
    try {
      const cacheKey = `${plan.company_id}:${plan.location_id}`;
      let chain = chainCache.get(cacheKey);
      if (chain === undefined) {
        const loaded = await loadRosterApprovalChainForLocation(
          supabaseAdmin,
          plan.company_id,
          plan.location_id,
          2  // manager levels before HR stage
        );
        chain = loaded.chain.filter((step) => Boolean(step.userId)).map((step) => ({ userId: step.userId as string }));
        chainCache.set(cacheKey, chain);
      }

      // Find the first chain entry whose userId hasn't already approved this plan.
      const alreadyApproved = await approvedUserIdsForPlan(plan.company_id, plan.id);
      const resolvedEntry = chain.find((entry) => !alreadyApproved.has(entry.userId)) ?? null;
      const resolvedApproverId = resolvedEntry?.userId ?? null;

      if (!resolvedApproverId || resolvedApproverId === plan.approver_user_id) continue;

      // Also update the matching pending step row so the approval box and
      // notifications point at the same person.
      const now = new Date().toISOString();
      let planUpdateQuery = supabaseAdmin
        .from("hr_roster_plans")
        .update({ approver_user_id: resolvedApproverId, updated_at: now })
        .eq("company_id", plan.company_id)
        .eq("id", plan.id)
        .eq("status", "pending_approval");
      planUpdateQuery = plan.updated_at
        ? planUpdateQuery.eq("updated_at", plan.updated_at)
        : planUpdateQuery.is("updated_at", null);
      const saved = await planUpdateQuery.select("id").maybeSingle();
      if (saved.error) throw new Error(saved.error.message);
      if (!saved.data) continue; // Concurrent action advanced the plan.

      // Keep the first pending approval step in sync with the plan header.
      await supabaseAdmin
        .from("hr_roster_approval_steps")
        .update({ approver_user_id: resolvedApproverId, updated_at: now })
        .eq("company_id", plan.company_id)
        .eq("plan_id", plan.id)
        .eq("status", "pending");

      result.reassigned += 1;
    } catch (error) {
      result.errors.push({
        planId: plan.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return result;
}
