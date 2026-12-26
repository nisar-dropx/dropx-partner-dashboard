import { utcMonthKey } from "./clock.ts";
import type { AccountId, BlockedWhy, SwitchReason, UsageSnapshot } from "./types.ts";

/** Account A is the primary: the automation always returns to it when the billing month changes. */
export const PRIMARY: AccountId = "A";

export type DecisionInput = {
  now: Date;
  warnPct: number;
  hardPct: number;
  active: AccountId;
  switchedUtcMonth: string | null;
  cooldownUntil: string | null;
  activeUsage: UsageSnapshot;
  /** Null when the other account's usage could not be read. */
  otherUsage: UsageSnapshot | null;
  otherReady: { ok: boolean; reason?: string };
  pinProvider?: AccountId | null;
  pinUntil?: string | null;
};

export type Decision =
  | { kind: "stay"; why: "below_warn" | "projection_ok" | "pin_hold"; headroomMb: number }
  | { kind: "switch"; to: AccountId; reason: SwitchReason; headroomMb: number }
  | { kind: "blocked"; to: AccountId; reason: SwitchReason; why: BlockedWhy; detail: string; headroomMb: number };

/**
 * Decides what the 01:00-03:00 check should do. Pure and total: every input maps to exactly one
 * outcome, so it can be tested as a table.
 *
 * Switch when (1) we are on the spare account and the UTC month changed (the primary's counter
 * has reset), (2) usage already reached the hard limit, or (3) usage reached the warning level
 * and the projected next day would cross the hard limit. A switch needs the other account to be
 * startable and itself under its warning level; otherwise we stay and report why.
 */
export function decide(input: DecisionInput): Decision {
  const { now, active, activeUsage } = input;
  const warnMb = activeUsage.includedMb * input.warnPct;
  const hardMb = activeUsage.includedMb * input.hardPct;
  const headroomMb = hardMb - activeUsage.usedMb;
  const to: AccountId = active === "A" ? "B" : "A";

  let reason: SwitchReason | null = null;
  if (active !== PRIMARY && input.switchedUtcMonth && input.switchedUtcMonth !== utcMonthKey(now)) {
    reason = "month_reset";
  } else if (activeUsage.usedMb >= hardMb) {
    reason = "hard_limit";
  } else if (activeUsage.usedMb >= warnMb && activeUsage.usedMb + activeUsage.projectedNextDayMb >= hardMb) {
    reason = "projected_hard";
  }
  if (!reason) {
    return { kind: "stay", why: activeUsage.usedMb < warnMb ? "below_warn" : "projection_ok", headroomMb };
  }
  if (
    reason === "month_reset"
    && input.pinProvider === active
    && input.pinUntil
    && Date.parse(input.pinUntil) > now.getTime()
  ) {
    return { kind: "stay", why: "pin_hold", headroomMb };
  }

  const blocked = (why: BlockedWhy, detail: string): Decision => ({ kind: "blocked", to, reason: reason as SwitchReason, why, detail, headroomMb });
  if (input.cooldownUntil && Date.parse(input.cooldownUntil) > now.getTime()) {
    return blocked("cooldown", `A previous switch was rolled back; no new attempt before ${input.cooldownUntil}.`);
  }
  if (!input.otherReady.ok) return blocked("target_not_ready", input.otherReady.reason || `Account ${to} cannot start the workers.`);
  if (!input.otherUsage) return blocked("target_not_ready", `Account ${to} bandwidth could not be read.`);
  if (input.otherUsage.usedMb >= input.otherUsage.includedMb * input.warnPct) {
    return blocked("target_constrained", `Account ${to} is already at ${Math.round(input.otherUsage.usedMb)} MB of ${Math.round(input.otherUsage.includedMb)} MB.`);
  }
  return { kind: "switch", to, reason, headroomMb };
}
