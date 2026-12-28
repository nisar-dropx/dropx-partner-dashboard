import {
  type DesignationLabel,
  isBusinessOrNationalHeadDesignation,
  isFinanceHeadDesignation,
  isFloorResignationDesignation,
  isHrPeopleDesignation,
  isManagingPartnerDesignation,
  isOperationsHeadDesignation,
  isStoreInchargeDesignation,
  isTeamLeadDesignation
} from "./approval-designation-labels";

export type ResignationTier = "floor" | "mid" | "business_head" | "hr" | "managing_partner";

export type ResignationSeatKind = "reporting_manager" | "second_manager" | "hr" | "managing_partner";

export type PlannedResignationSeat = {
  kind: ResignationSeatKind;
  label: string;
  skippable: boolean;
};

export type ChainManagerSeat = {
  userId: string;
  name: string;
  stationApprovalManager?: boolean;
  positionTitle?: string | null;
  designation: DesignationLabel | null;
};

export type ResolvedResignationSeat =
  | {
      kind: ResignationSeatKind;
      label: string;
      status: "resolved";
      assignedUserId: string | null;
      approverSource: "reporting_manager" | "role";
      approverRole: "REPORTING_MANAGER" | "HR_MANAGER" | "OWNER";
      detail: string;
    }
  | {
      kind: ResignationSeatKind;
      label: string;
      status: "skipped";
      reason: string;
    };

export function classifyResignationTier(designation: DesignationLabel | null | undefined): ResignationTier {
  if (isManagingPartnerDesignation(designation)) return "managing_partner";
  if (isHrPeopleDesignation(designation)) return "hr";
  if (isBusinessOrNationalHeadDesignation(designation) || isFinanceHeadDesignation(designation)) return "business_head";
  if (isFloorResignationDesignation(designation)) return "floor";
  return "mid";
}

export function planResignationSeats(tier: ResignationTier): PlannedResignationSeat[] {
  switch (tier) {
    case "floor":
      return [
        { kind: "reporting_manager", label: "Reporting manager", skippable: true },
        { kind: "second_manager", label: "Second reporting manager", skippable: true },
        { kind: "hr", label: "Workforce approval", skippable: false }
      ];
    case "mid":
      return [
        { kind: "reporting_manager", label: "Reporting manager", skippable: true },
        { kind: "hr", label: "Workforce approval", skippable: false }
      ];
    case "business_head":
      return [{ kind: "hr", label: "Workforce approval", skippable: false }];
    case "hr":
      return [{ kind: "managing_partner", label: "Managing Partner", skippable: false }];
    case "managing_partner":
      return [{ kind: "managing_partner", label: "Owner / Managing Partner", skippable: false }];
  }
}

/**
 * Manager seats follow the People reporting line, not job titles: matching titles
 * sent Store/City Manager teams straight to the National Head. Team Leads and
 * Shift/Store Incharges are floor supervisors, so their manager reviews instead.
 */
function managerForSeat(kind: ResignationSeatKind, chain: ChainManagerSeat[], first: ChainManagerSeat | null) {
  const managers = chain.filter((row) => row.stationApprovalManager === true
    || (!isTeamLeadDesignation(row.designation) && !isStoreInchargeDesignation(row.designation)));
  if (kind === "reporting_manager") return managers[0] ?? null;
  if (!first) return null;
  const above = managers.slice(managers.indexOf(first) + 1)
    .filter((row) => row.userId !== first.userId && !isManagingPartnerDesignation(row.designation));
  // Station staff keep their station manager, then the operations head above.
  if (first.stationApprovalManager) return above.find((row) => isOperationsHeadDesignation(row.designation)) ?? null;
  // An operations head as direct manager is already the final manager review.
  if (isOperationsHeadDesignation(first.designation)) return null;
  return above[0] ?? null;
}

export function resolveResignationSeats(input: {
  seats: PlannedResignationSeat[];
  chain: ChainManagerSeat[];
}): { resolved: ResolvedResignationSeat[]; skipped: Array<{ kind: ResignationSeatKind; label: string; reason: string }> } {
  const resolved: ResolvedResignationSeat[] = [];
  const skipped: Array<{ kind: ResignationSeatKind; label: string; reason: string }> = [];
  let first: ChainManagerSeat | null = null;

  for (const seat of input.seats) {
    if (seat.kind === "reporting_manager" || seat.kind === "second_manager") {
      const match = managerForSeat(seat.kind, input.chain, first);
      // One manager review is complete when the first is already an operations head.
      if (!match && seat.kind === "second_manager" && first && isOperationsHeadDesignation(first.designation)) continue;
      if (!match) {
        const reason = `${seat.label} was not found in the reporting line`;
        skipped.push({ kind: seat.kind, label: seat.label, reason });
        resolved.push({ kind: seat.kind, label: seat.label, status: "skipped", reason });
        continue;
      }
      if (seat.kind === "reporting_manager") first = match;
      resolved.push({
        kind: seat.kind,
        label: match.stationApprovalManager ? match.positionTitle || seat.label : seat.label,
        status: "resolved",
        assignedUserId: match.userId,
        approverSource: "reporting_manager",
        approverRole: "REPORTING_MANAGER",
        detail: match.positionTitle || match.designation?.name || seat.label
      });
      continue;
    }

    resolved.push({
      kind: seat.kind,
      label: seat.label,
      status: "resolved",
      assignedUserId: null,
      approverSource: "role",
      approverRole: seat.kind === "managing_partner" ? "OWNER" : "HR_MANAGER",
      detail: seat.kind === "managing_partner" ? "Managing Partner / Owner queue" : "Shared Workforce approval queue"
    });
  }

  const active = resolved.filter((row) => row.status === "resolved");
  if (!active.length) {
    resolved.push({
      kind: "hr",
      label: "Workforce approval",
      status: "resolved",
      assignedUserId: null,
      approverSource: "role",
      approverRole: "HR_MANAGER",
      detail: "Shared Workforce approval queue (fallback)"
    });
  }

  return { resolved, skipped };
}

export function resignationRouteSummary(resolved: ResolvedResignationSeat[]) {
  return resolved
    .filter((row) => row.status === "resolved")
    .map((row) => row.label)
    .join(" → ");
}
