export type AccountId = "A" | "B";
export type Provider = AccountId | "external";
export type FailoverMode = "off" | "dry-run" | "live";
export type Phase = "idle" | "stopping_source" | "starting_target" | "verifying" | "rolling_back";

export type SwitchReason = "hard_limit" | "projected_hard" | "month_reset" | "manual" | "source_unavailable";
export type BlockedWhy = "cooldown" | "target_not_ready" | "target_constrained" | "pin_hold";

/** Worker roles. The bot is mandatory; the other two degrade gracefully (OCR falls back to Tesseract). */
export type ServiceRole = "bot" | "ocr" | "challan";

export type UsageSnapshot = {
  usedMb: number;
  includedMb: number;
  /** Expected bandwidth until the next night check, already multiplied by the safety factor. */
  projectedNextDayMb: number;
};

export type SwitchTransition = {
  from: Provider;
  to: AccountId;
  reason: SwitchReason;
  startedAt: string;
  phaseStartedAt: string;
  attempts: number;
  /** Set once the target bot was told to start, so verification only accepts newer heartbeats. */
  targetStartedAt?: string;
  botDeployTriggered?: boolean;
  /** Why a rollback began, kept for the event log. */
  rollbackReason?: string;
  usage?: Record<string, unknown>;
};

export type FailoverState = {
  activeProvider: Provider;
  modeOverride: FailoverMode | null;
  activeSince: string | null;
  switchedUtcMonth: string | null;
  phase: Phase;
  transition: SwitchTransition | null;
  lastEvalNight: string | null;
  cooldownUntil: string | null;
  endpoints: Record<string, string>;
  lastError: string | null;
  lastEvalAt: string | null;
  /** While pinUntil is in the future, month-reset will not leave this account. */
  pinProvider: AccountId | null;
  pinUntil: string | null;
};

export type EventLevel = "info" | "warn" | "error";

export type RenderServiceInfo = {
  id: string;
  name: string;
  type: string;
  /** Render reports "suspended" / "not_suspended". */
  suspended: boolean;
  /** Why it is suspended: "user" can be resumed by API; anything else (billing...) cannot. */
  suspenders: string[];
  url: string | null;
  region: string | null;
  plan: string | null;
  ownerId: string | null;
};
